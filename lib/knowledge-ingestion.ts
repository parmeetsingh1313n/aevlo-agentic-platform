export type KnowledgeDocumentMetadata = { language?: string; pageCount?: number; sourceName?: string };
export type KnowledgeChunkMetadata = { startChar: number; endChar: number; page?: number };
export type KnowledgeSourceType = "text" | "markdown" | "pdf";

const MAX_KNOWLEDGE_TITLE = 200;

export function knowledgeTitle(value: unknown): string {
  if (typeof value !== "string") throw new Error("Document title is required.");
  const title = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!title || title.length > MAX_KNOWLEDGE_TITLE || /[\u0000-\u001f\u007f]/.test(title)) throw new Error("Document title is invalid.");
  return title;
}

export function knowledgeMetadata(value: unknown): KnowledgeDocumentMetadata {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Document metadata is invalid.");
  const input = value as Record<string, unknown>;
  const output: KnowledgeDocumentMetadata = {};
  if (input.language !== undefined) {
    if (typeof input.language !== "string" || !/^[a-z]{2,12}(?:-[A-Z][a-z]{1,7})?$/.test(input.language)) throw new Error("Document language is invalid.");
    output.language = input.language;
  }
  if (input.pageCount !== undefined) {
    if (!Number.isSafeInteger(input.pageCount) || (input.pageCount as number) < 1 || (input.pageCount as number) > 100_000) throw new Error("Document page count is invalid.");
    output.pageCount = input.pageCount as number;
  }
  if (input.sourceName !== undefined) {
    if (typeof input.sourceName !== "string" || !input.sourceName.trim() || input.sourceName.length > 240) throw new Error("Document source name is invalid.");
    output.sourceName = input.sourceName.normalize("NFKC").trim();
  }
  return output;
}
