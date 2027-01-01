import { isAgentId } from "./agent-validation";

export const MAX_CHAT_FILES = 8;
export const MAX_CHAT_UPLOAD_BYTES = 50 * 1024 * 1024;
export function isDocumentSelection(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_CHAT_FILES &&
    value.every(isAgentId) && new Set(value).size === value.length;
}

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_DOCUMENT_QUESTION = 500;
const textExtensions = [
  "txt", "csv", "tsv", "json", "jsonl", "xml", "yaml", "yml", "log", "html", "css",
  "js", "ts", "jsx", "tsx", "py", "sql", "java", "c", "cpp", "go", "rs", "rb", "sh",
];
const officeMediaTypes = new Map([
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
]);
const imageMediaTypes = new Map([
  ["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["webp", "image/webp"],
]);
export const knowledgeMediaTypes = new Map<string, string>([
  ["pdf", "application/pdf"], ["md", "text/markdown"], ["markdown", "text/markdown"],
  ...imageMediaTypes, ...officeMediaTypes, ...textExtensions.map(ext => [ext, "text/plain"] as const),
]);
export const knowledgeAccept = Array.from(knowledgeMediaTypes.keys(), ext => "." + ext).join(",");
