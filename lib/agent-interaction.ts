import { z } from "zod";

export const MAX_AGENT_QUESTIONS = 3;
export const MAX_AGENT_QUESTION_OPTIONS = 5;
export const MAX_AGENT_QUESTION_PROMPT_LENGTH = 300;
export const MAX_AGENT_OPTION_LABEL_LENGTH = 80;
export const MAX_AGENT_OPTION_DESCRIPTION_LENGTH = 200;
export const MAX_AGENT_ANSWER_CUSTOM_LENGTH = 2500;
export const MAX_AGENT_INTERACTION_ANSWER_LENGTH = 4000;
export const MAX_AGENT_INPUT_PLACEHOLDER_LENGTH = 200;
export const AGENT_QUESTION_INPUT_TYPES = ["text", "textarea", "email", "url", "date", "time", "datetime-local"] as const;
export type AgentQuestionInputType = typeof AGENT_QUESTION_INPUT_TYPES[number];

export type AgentQuestion = {
  id: string;
  prompt: string;
  mode: "single" | "multiple";
  options: { id: string; label: string; description?: string; requiresText?: boolean }[];
  inputPlaceholder?: string;
  inputType?: AgentQuestionInputType;
};
export type AgentInteraction = { id: string; questions: AgentQuestion[] };
export type AgentInteractionAnswer = {
  questionId: string;
  optionIds: string[];
  customText: string;
};

const identifierSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
const optionSchema = z.object({
  id: identifierSchema,
  label: z.string().min(1).max(MAX_AGENT_OPTION_LABEL_LENGTH),
  description: z.string().max(MAX_AGENT_OPTION_DESCRIPTION_LENGTH).optional(),
  requiresText: z.boolean().optional(),
}).strict();
const questionSchema = z.object({
  id: identifierSchema,
  prompt: z.string().min(1).max(MAX_AGENT_QUESTION_PROMPT_LENGTH),
  mode: z.enum(["single", "multiple"]),
  options: z.array(optionSchema).max(MAX_AGENT_QUESTION_OPTIONS),
  inputPlaceholder: z.string().max(MAX_AGENT_INPUT_PLACEHOLDER_LENGTH).optional(),
  inputType: z.enum(AGENT_QUESTION_INPUT_TYPES).optional(),
}).strict();

/** Model-authored questions contain no trusted interaction identifier. */
export const questionToolInputSchema = z.object({
  questions: z.array(questionSchema).min(1).max(MAX_AGENT_QUESTIONS),
}).strict();

function normalizeQuestions(questions: z.infer<typeof questionToolInputSchema>["questions"]): AgentQuestion[] | null {
  const questionIds = new Set<string>();
  const normalized: AgentQuestion[] = [];
  for (const question of questions) {
    if (questionIds.has(question.id) || !question.prompt.trim() || question.options.length === 1 || (!question.options.length && question.mode !== "single")) return null;
    questionIds.add(question.id);
    const optionIds = new Set<string>();
    const labels = new Set<string>();
    const options: AgentQuestion["options"] = [];
    for (const option of question.options) {
      const label = option.label.trim();
      if (optionIds.has(option.id) || !label || labels.has(label.toLowerCase())) return null;
      optionIds.add(option.id);
      labels.add(label.toLowerCase());
      const description = option.description?.trim();
      options.push({ id: option.id, label, ...(description ? { description } : {}), ...(option.requiresText ? { requiresText: true } : {}) });
    }
    const inputPlaceholder = question.inputPlaceholder?.trim();
    normalized.push({ id: question.id, prompt: question.prompt.trim(), mode: question.mode, options,
      ...(inputPlaceholder ? { inputPlaceholder } : {}), ...(question.inputType ? { inputType: question.inputType } : {}) });
  }
  return normalized;
}

export function parseQuestionRequest(value: unknown): { questions: AgentQuestion[] } | null {
  const parsed = questionToolInputSchema.safeParse(value);
  if (!parsed.success) return null;
  const questions = normalizeQuestions(parsed.data.questions);
  return questions ? { questions } : null;
}

export function parseAgentInteraction(value: unknown): AgentInteraction | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "id" && key !== "questions")) return null;
  const id = identifierSchema.safeParse(input.id);
  const request = parseQuestionRequest({ questions: input.questions });
  return id.success && request ? { id: id.data, questions: request.questions } : null;
}

/** Include question context in ordinary assistant history, independently of UI metadata. */
export function formatInteractionPrompt(questions: AgentQuestion[]): string {
  const parsed = parseQuestionRequest({ questions });
  if (!parsed) throw new Error("Invalid agent questions.");
  return parsed.questions.map((question, index) => {
    const inputHint = getAgentQuestionInputHint(question);
    if (!question.options.length) return `${index + 1}. ${question.prompt}\n${inputHint || "Write your answer."}`;
    const instruction = question.mode === "multiple" ? "Choose any that apply, or write your own answer." : "Choose one, or write your own answer.";
    const options = question.options.map((option) => `- ${option.label}${option.description ? `: ${option.description}` : ""}${option.requiresText ? " (Add details in your answer.)" : ""}`).join("\n");
    return `${index + 1}. ${question.prompt}\n${instruction}\n${options}${inputHint ? `\n${inputHint}` : ""}`;
  }).join("\n\n");
}

/** Native fields and ordinary history use the same format guidance. */
export function getAgentQuestionInputHint(question: AgentQuestion): string {
  switch (question.inputType) {
    case "email": return "Enter one complete email address.";
    case "url": return "Use a full https:// or http:// link.";
    case "date": return "Use YYYY-MM-DD.";
    case "time": return "Use HH:mm in 24-hour time.";
    case "datetime-local": return "Use local date and time: YYYY-MM-DDTHH:mm.";
    default: return "";
  }
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "0001-01-01") return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Validate format in the shared protocol as well as the browser form. */
export function getAgentQuestionInputError(question: AgentQuestion, text: string): string | null {
  const value = text.trim();
  if (!value) return null;
  switch (question.inputType) {
    case "email":
      return /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value) ? null : "Enter one complete email address, such as name@example.com.";
    case "url":
      try {
        const url = new URL(value);
        if (["http:", "https:"].includes(url.protocol) && url.hostname && !/\s/.test(value)) return null;
      } catch { /* Display the same format error for malformed links. */ }
      return "Enter a full link beginning with https:// or http://.";
    case "date": return isRealDate(value) ? null : "Enter a real date in YYYY-MM-DD format.";
    case "time": return /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? null : "Enter a time in HH:mm format, such as 16:30.";
    case "datetime-local": {
      const [date, time, ...extra] = value.split("T");
      return !extra.length && isRealDate(date) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time ?? "")
        ? null : "Enter a real local date and time, such as 2026-12-01T16:30.";
    }
    default: return null;
  }
}

export function isAgentQuestionAnswered(question: AgentQuestion, answer: AgentInteractionAnswer | undefined): boolean {
  if (!answer || answer.questionId !== question.id || (question.mode === "single" && answer.optionIds.length > 1) ||
    answer.customText.length > MAX_AGENT_ANSWER_CUSTOM_LENGTH || (!answer.optionIds.length && !answer.customText.trim())) return false;
  if (answer.optionIds.some((id) => !question.options.some((option) => option.id === id))) return false;
  if (getAgentQuestionInputError(question, answer.customText)) return false;
  return !question.options.some((option) => option.requiresText && answer.optionIds.includes(option.id)) || Boolean(answer.customText.trim());
}

function formatAnswerDraft(questions: AgentQuestion[], answers: Map<string, AgentInteractionAnswer>): string {
  const sections = questions.map((question, index) => {
    const answer = answers.get(question.id);
    const labels = question.options.filter((option) => answer?.optionIds.includes(option.id)).map((option) => option.label);
    const customText = answer?.customText.trim() ?? "";
    const content = [labels.length ? `Selected: ${labels.join("; ")}` : "", customText ? `My answer: ${customText}` : ""].filter(Boolean).join("\n");
    return `${index + 1}. ${question.prompt}\n${content}`;
  });
  return `Answers to your questions:\n\n${sections.join("\n\n")}`;
}

/** All answer fields share one bounded chat turn, with room for long individual briefs. */
export function getInteractionAnswerTextLimit(interaction: AgentInteraction, answers: AgentInteractionAnswer[], questionId: string): number {
  const parsed = parseAgentInteraction(interaction);
  if (!parsed || !parsed.questions.some((question) => question.id === questionId)) return 0;
  const byQuestion = new Map(answers.map((answer) => [answer.questionId, answer]));
  const current = byQuestion.get(questionId) ?? { questionId, optionIds: [], customText: "" };
  byQuestion.set(questionId, { ...current, customText: "x" });
  const overhead = formatAnswerDraft(parsed.questions, byQuestion).length - 1;
  return Math.max(0, Math.min(MAX_AGENT_ANSWER_CUSTOM_LENGTH, MAX_AGENT_INTERACTION_ANSWER_LENGTH - overhead));
}

/** UI selections become a bounded user turn; opaque IDs never substitute for answer text. */
export function formatInteractionAnswers(interaction: AgentInteraction, answers: unknown): string | null {
  const parsed = parseAgentInteraction(interaction);
  if (!parsed || !Array.isArray(answers) || answers.length !== parsed.questions.length) return null;
  const byQuestion = new Map<string, AgentInteractionAnswer>();
  for (const value of answers) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const answer = value as Record<string, unknown>;
    if (Object.keys(answer).some((key) => !["questionId", "optionIds", "customText"].includes(key)) ||
      typeof answer.questionId !== "string" || byQuestion.has(answer.questionId) ||
      !Array.isArray(answer.optionIds) || answer.optionIds.length > MAX_AGENT_QUESTION_OPTIONS ||
      answer.optionIds.some((id) => typeof id !== "string") ||
      new Set(answer.optionIds).size !== answer.optionIds.length ||
      typeof answer.customText !== "string" || answer.customText.length > MAX_AGENT_ANSWER_CUSTOM_LENGTH) return null;
    byQuestion.set(answer.questionId, {
      questionId: answer.questionId,
      optionIds: answer.optionIds as string[],
      customText: answer.customText.trim(),
    });
  }
  for (const question of parsed.questions) {
    const answer = byQuestion.get(question.id);
    if (!answer || (question.mode === "single" && answer.optionIds.length > 1) ||
      (!answer.optionIds.length && !answer.customText)) return null;
    const options = new Map(question.options.map((option) => [option.id, option.label]));
    if (answer.optionIds.some((id) => !options.has(id))) return null;
    if (!isAgentQuestionAnswered(question, answer)) return null;
  }
  const text = formatAnswerDraft(parsed.questions, byQuestion);
  return text.length <= MAX_AGENT_INTERACTION_ANSWER_LENGTH ? text : null;
}
