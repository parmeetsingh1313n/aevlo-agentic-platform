import { AgentChatError, type ChatMessage } from "./agent-chat-validation";

const addressPattern = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi;
const sendEmail = /(?:gmail.*(?:send|forward).*?(?:email|mail)|(?:send|forward).*gmail.*(?:email|mail)|(?:send|forward)_email)/i;
const recipientFields = ["recipient_email", "recipient", "recipients", "to", "to_email", "to_emails", "to_address", "email_to"];
const copyFields = ["cc", "bcc", "cc_emails", "bcc_emails"];
const bodyFields = ["body", "body_text", "message_body", "body_content", "message", "content", "text", "html"];
const invalid = (message: string) => new AgentChatError(message, 400);
const routingAliasPattern = /\bAEVLO_EMAIL_\d+\b/g;

/** Keep private routing addresses out of model text, then restore only known aliases. */
export function createEmailRouting(messages: ChatMessage[], trustedContext: string[] = []) {
  const originalAddresses = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "user") continue;
    for (const address of message.content.match(addressPattern) ?? []) {
      if (!originalAddresses.has(address.toLowerCase())) originalAddresses.set(address.toLowerCase(), address);
    }
  }
  // Owner-verified saved routine fields are also supplied task facts. They
  // must retain their routing values when editing starts a fresh history.
  for (const content of trustedContext) {
    for (const address of content.match(addressPattern) ?? []) {
      if (!originalAddresses.has(address.toLowerCase())) originalAddresses.set(address.toLowerCase(), address);
    }
  }
  const source = [...messages.map(({ content }) => content), ...trustedContext].join("\n");
  const literalAliases = new Set(source.match(routingAliasPattern) ?? []);
  const aliases = new Map<string, string>();
  const tokens = new Map<string, string>();
  let index = 0;
  for (const [normalized, address] of originalAddresses) {
    let alias: string;
    do { alias = `AEVLO_EMAIL_${++index}`; } while (source.includes(alias));
    aliases.set(alias, address);
    tokens.set(normalized, alias);
  }
  function restore(value: unknown): unknown {
    if (typeof value === "string") return value.replace(routingAliasPattern, (alias) => {
      const address = aliases.get(alias);
      if (!address && literalAliases.has(alias)) return alias;
      if (!address) throw invalid("The agent used an unknown email routing alias. No external action was dispatched.");
      return address;
    });
    if (Array.isArray(value)) return value.map(restore);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, restore(entry)]));
    return value;
  }
  const routeText = (content: string) => content.replace(addressPattern, (address) => tokens.get(address.toLowerCase()) ?? address);
  return {
    messages: messages.map((message) => ({ ...message, content: routeText(message.content) })),
    routeText,
    restoreText: (content: string) => restore(content) as string,
    instructions: aliases.size ? `Server-issued email routing aliases in this conversation: ${[...aliases.keys()].join(", ")}. Each alias represents an exact email address the user already supplied. A known alias satisfies the recipient requirement. Copy the alias verbatim into the recipient, CC, BCC, body, or other tool string where that address is needed; the server restores the original address before provider dispatch. Preserve these aliases without masking, replacing them with [REDACTED], inventing new aliases, or asking the user to repeat their address. The user's complete subject/body and send request remain authorized when their recipient is represented by a known alias.` : "",
    restoreArguments(raw: string): string {
      let input: unknown;
      try { input = JSON.parse(raw); }
      catch { throw invalid("The tool arguments were invalid. No external action was dispatched."); }
      return JSON.stringify(restore(input));
    },
  };
}

export class DuplicateEmailSendError extends AgentChatError {
  constructor(previousAttempt: boolean) {
    super(previousAttempt
      ? "The duplicate email send was stopped. Check the earlier email attempt before trying again."
      : "The agent requested duplicate emails in one tool call. No emails from that call were sent.", 409, !previousAttempt);
    this.name = "DuplicateEmailSendError";
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function canonicalSend(input: unknown): string {
  const data = input as Record<string, unknown>;
  return canonical(Object.fromEntries(Object.entries(data).map(([key, value]) => [key,
    [...recipientFields, ...copyFields].includes(key) ? [...new Set(addresses(value))].sort() : value,
  ])));
}

function addresses(value: unknown): string[] {
  if (Array.isArray(value)) {
    const entries = value.map(addresses);
    // One valid address must not hide an invalid destination in the same list.
    return entries.some((entry) => !entry.length) ? [] : entries.flat();
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return addresses(record.email ?? record.address);
  }
  if (typeof value !== "string" || !value.trim()) return [];
  const result = value.match(addressPattern) ?? [];
  // Reject an unrecognized name or malformed destination alongside valid ones.
  const remainder = value.replace(addressPattern, "").replace(/[^<>]*<\s*>/g, "").replace(/[\s,;<>]/g, "");
  return remainder ? [] : result.map((email) => email.toLowerCase());
}

function checkSend(input: unknown, suppliedAddresses: Set<string>) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("The email draft has invalid arguments. Provide the recipient and message details before sending.");
  const data = input as Record<string, unknown>;
  const recipients = recipientFields.flatMap((key) => addresses(data[key]));
  const copies = copyFields.flatMap((key) => addresses(data[key]));
  if (!recipients.length || recipients.some((address) => !suppliedAddresses.has(address)) || copies.some((address) => !suppliedAddresses.has(address))) {
    throw invalid("Provide the actual recipient address or addresses before sending this email. No email was sent.");
  }
  for (const field of [...recipientFields, ...copyFields]) {
    if (data[field] !== undefined && data[field] !== null && data[field] !== "" &&
      !(Array.isArray(data[field]) && !(data[field] as unknown[]).length) && !addresses(data[field]).length) {
      throw invalid("The email recipient arguments are invalid. Check the recipient address before sending. No email was sent.");
    }
  }
  if (!bodyFields.some((key) => typeof data[key] === "string" && (data[key] as string).trim())) {
    throw invalid("Provide the actual message content or strategy details before sending this email. No email was sent.");
  }
}

/** Check direct and batched send arguments before invoking any provider code. */
export function validateEmailToolArguments(name: string, raw: string, messages: ChatMessage[], previousSends = new Set<string>()): void {
  let input: unknown;
  try { input = JSON.parse(raw); }
  catch { throw invalid("The tool arguments were invalid. No external action was dispatched."); }
  const supplied = new Set(messages.filter(({ role }) => role === "user")
    .flatMap(({ content }) => (content.match(addressPattern) ?? []).map((address) => address.toLowerCase())));
  const sends: { name: string; arguments: unknown }[] = [];
  if (sendEmail.test(name)) sends.push({ name, arguments: input });
  // Both the single-call and multi-call provider wrappers carry the same
  // tool_slug/arguments pair. Validate every send before dispatching a batch.
  if (/composio.*(?:multi_execute|execute_tool)/i.test(name) && input && typeof input === "object" && !Array.isArray(input)) {
    const tools = (input as { tools?: unknown }).tools;
    for (const entry of Array.isArray(tools) ? tools : [input]) {
      if (!entry || typeof entry !== "object") continue;
      const call = entry as Record<string, unknown>;
      const nestedName = call.tool_slug ?? call.tool_name ?? call.name;
      if (typeof nestedName === "string" && sendEmail.test(nestedName)) sends.push({ name: nestedName, arguments: call.arguments ?? call.args });
    }
  }
  for (const send of sends) checkSend(send.arguments, supplied);
  const pending = new Set<string>();
  for (const send of sends) {
    const signature = `${send.name.toLowerCase()}:${canonicalSend(send.arguments)}`;
    if (previousSends.has(signature)) throw new DuplicateEmailSendError(true);
    if (pending.has(signature)) throw new DuplicateEmailSendError(false);
    pending.add(signature);
  }
  // Reserve the whole validated batch synchronously before any provider call.
  for (const signature of pending) previousSends.add(signature);
}
