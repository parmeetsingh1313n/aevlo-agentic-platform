import type { ToolDispatch, ToolExecutionPolicy } from "./composio";

export const monitorNotificationActions: Record<string, string[]> = {
  gmail: ["GMAIL_SEND_EMAIL"],
  slack: ["SLACK_SEND_MESSAGE", "SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL", "SLACK_LOOKUP_USER_BY_EMAIL", "SLACK_RETRIEVE_A_USER_BY_EMAIL_ADDRESS"],
};
const lookupActions = new Set(monitorNotificationActions.slack.slice(2));
function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function action(call: ToolDispatch): ToolDispatch {
  if (call.name !== "COMPOSIO_EXECUTE_TOOL" && call.name !== "COMPOSIO_MULTI_EXECUTE_TOOL") return call;
  const allowed = call.name === "COMPOSIO_MULTI_EXECUTE_TOOL" ? new Set(["tools"]) : new Set(["tool_slug", "tool_name", "name", "arguments", "input"]);
  if (Object.keys(call.input).some(key => !allowed.has(key))) throw new Error("The notification wrapper has unreviewed arguments.");
  const entries = call.name === "COMPOSIO_MULTI_EXECUTE_TOOL" ? call.input.tools : [call.input];
  if (!Array.isArray(entries) || entries.length !== 1) throw new Error("Notification actions must run sequentially, one at a time.");
  const entry = object(entries[0]);
  if (!entry || Object.keys(entry).some(key => !["tool_slug", "tool_name", "name", "arguments", "input"].includes(key))) throw new Error("The notification action has unreviewed arguments.");
  const names = ["tool_slug", "tool_name", "name"].filter(key => Object.hasOwn(entry, key));
  const inputs = ["arguments", "input"].filter(key => Object.hasOwn(entry, key));
  if (names.length !== 1 || inputs.length !== 1) throw new Error("The notification action has ambiguous reviewed arguments.");
  // The shipped multi router reads these canonical fields only.
  if (call.name === "COMPOSIO_MULTI_EXECUTE_TOOL" && (names[0] !== "tool_slug" || inputs[0] !== "arguments")) throw new Error("Use the reviewed multi-tool action fields.");
  const name = entry[names[0]];
  const input = object(entry[inputs[0]]);
  if (typeof name !== "string" || !input) throw new Error("The notification action has no reviewed recipient arguments.");
  return { name, input };
}
function exactEmail(value: unknown, owner: string): boolean {
  return typeof value === "string" && value.trim().toLowerCase() === owner;
}
function empty(value: unknown): boolean {
  return value == null || value === "" || Array.isArray(value) && value.length === 0;
}
function checkEmail(input: Record<string, unknown>, owner: string) {
  const fields = new Set(["recipient_email", "to", "to_email", "to_emails", "recipients", "cc", "bcc", "cc_emails", "bcc_emails", "cc_email", "bcc_email", "subject", "body", "is_html", "user_id"]);
  if (Object.keys(input).some(key => !fields.has(key))) throw new Error("Use a plain notification message to its owner with reviewed recipient fields.");
  const recipients = Object.entries(input).filter(([key]) => /^(recipient_email|to|to_email|to_emails|recipients)$/i.test(key));
  if (!recipients.length || recipients.some(([, value]) => !exactEmail(value, owner))) throw new Error("Notification recipient must be the exact owner email.");
  for (const [key, value] of Object.entries(input)) {
    if (/^(cc|bcc|cc_emails|bcc_emails|cc_email|bcc_email)$/i.test(key) && !empty(value)) throw new Error("Only the owner may receive a notification.");
    if (/^(raw|raw_message|mime_message|attachments|attachment|from|sender|reply_to)$/i.test(key) && !empty(value)) throw new Error("Use a plain notification message to its owner.");
    if (/^user_id$/i.test(key) && value !== "me") throw new Error("The notification must use the owner's connected mailbox.");
  }
}
/** A server-side destination and once-per-integration boundary for model tools. */
export function createMonitorNotificationGuard(ownerEmail: string, selected: string[], authorize: () => Promise<void>) {
  const owner = ownerEmail.trim().toLowerCase();
  const attempted = new Set<string>(), confirmed = new Set<string>();
  let slackUser: string | null = null;
  const beforeDispatch: NonNullable<ToolExecutionPolicy["beforeDispatch"]> = async (discovery, original) => {
    if (discovery) { await authorize(); return; }
    const { name, input } = action(original);
    const toolkit = selected.find(slug => monitorNotificationActions[slug]?.includes(name));
    if (!toolkit) throw new Error("Only reviewed notification actions are allowed.");
    if (lookupActions.has(name)) {
      if (Object.keys(input).some(key => key !== "email" && key !== "email_address")) throw new Error("Slack lookup must use only the exact owner email.");
      const emails = Object.entries(input).filter(([key]) => /^(email|email_address)$/i.test(key));
      if (!emails.length || emails.some(([, value]) => !exactEmail(value, owner))) throw new Error("Slack lookup must use the exact owner email.");
      await authorize(); return;
    }
    if (toolkit === "gmail") checkEmail(input, owner);
    else {
      const fields = new Set(["channel", "channel_id", "text", "markdown", "mrkdwn", "parse", "link_names", "unfurl_links", "unfurl_media"]);
      if (Object.keys(input).some(key => !fields.has(key))) throw new Error("Send a plain notification directly to the verified owner identity.");
      const channels = Object.entries(input).filter(([key]) => /^(channel|channel_id)$/i.test(key));
      if (!slackUser || !channels.length || channels.some(([, value]) => value !== slackUser)) throw new Error("Slack notification requires the verified owner's lookup identity.");
      if (Object.entries(input).some(([key, value]) => /^(user|user_id|thread_ts|reply_broadcast|attachments|blocks)$/i.test(key) && !empty(value)))
        throw new Error("Send a plain notification directly to the verified owner identity.");
    }
    if (attempted.has(toolkit)) throw new Error("Send the notification only once through each integration.");
    // Reserve synchronously before yielding: concurrent SDK tool invocations
    // cannot both pass the same once-only guard. Never release after ambiguity.
    attempted.add(toolkit);
    await authorize();
  };
  const afterDispatch: NonNullable<ToolExecutionPolicy["afterDispatch"]> = async original => {
    if (original.name === "COMPOSIO_SEARCH_TOOLS" || original.name === "COMPOSIO_GET_TOOL_SCHEMAS") return;
    const { name } = action(original);
    const result = original.result;
    if (result.resultType !== "completed" || result.error) return;
    let data = object(result.data);
    // A completed meta request can still contain an unsuccessful app call.
    if (original.name === "COMPOSIO_EXECUTE_TOOL" || original.name === "COMPOSIO_MULTI_EXECUTE_TOOL") {
      let response = object(data?.response) ?? object(data?.result);
      if (original.name === "COMPOSIO_MULTI_EXECUTE_TOOL" && data && Object.hasOwn(data, "results")) {
        if (!Array.isArray(data.results) || data.results.length !== 1 || response || data.successful === false || data.error) return;
        const entry = object(data.results[0]);
        if (!entry || entry.tool_slug !== name || entry.index !== 0 || entry.error) return;
        response = object(entry.response);
        if (!response) return;
      }
      if (response) {
        if (response.successful !== true || response.error) return;
        data = object(response.data);
      } else if (data?.successful === true && !data.error) data = object(data.data);
      else return;
    }
    if (!data || data.successful === false || data.ok === false || data.error) return;
    if (lookupActions.has(name)) {
      const user = object(data.user), profile = object(user?.profile);
      if (data.ok === true && typeof user?.id === "string" && /^[UW][A-Z0-9]+$/.test(user.id) && user.deleted !== true && exactEmail(profile?.email, owner)) slackUser = user.id;
    } else if (name === "GMAIL_SEND_EMAIL") {
      if (attempted.has("gmail") && (typeof data.id === "string" && data.id || typeof data.message_id === "string" && data.message_id)) confirmed.add("gmail");
    } else if (monitorNotificationActions.slack.includes(name)) {
      if (attempted.has("slack") && data.ok === true && typeof data.ts === "string" && data.ts && typeof data.channel === "string" && /^[DUW][A-Z0-9]+$/.test(data.channel)) confirmed.add("slack");
    }
  };
  return { beforeDispatch, afterDispatch,
    get attempted() { return attempted.size > 0; },
    get delivered() { return selected.length > 0 && selected.every(slug => confirmed.has(slug)); },
  };
}
