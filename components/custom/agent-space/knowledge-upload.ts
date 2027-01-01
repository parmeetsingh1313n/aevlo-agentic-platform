import { isAgentId } from "@/lib/agent-validation";
import { knowledgeMediaTypes, MAX_UPLOAD_BYTES } from "@/lib/knowledge-files";

export async function uploadKnowledgeFile(
  agentId: string,
  file: File,
  signal: AbortSignal,
  fetcher: typeof fetch = (...args) => fetch(...args),
) {
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  const type = extension && knowledgeMediaTypes.get(extension);
  if (!type) {
    throw new Error("Choose a PDF, Word, Excel, PowerPoint, image or supported text file.");
  }
  if (!file.size || file.size > MAX_UPLOAD_BYTES) throw new Error("Choose a non-empty file up to 25 MB.");

  const response = await fetcher(`/api/agent/knowledge?agentId=${encodeURIComponent(agentId)}`, {
    method: "POST",
    headers: { "content-type": type, "x-file-name": encodeURIComponent(file.name) },
    body: file,
    cache: "no-store",
    signal,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || typeof result?.created !== "boolean" || !isAgentId(result.documentId)) {
    throw new Error(typeof result?.error === "string" ? result.error : "Upload could not be confirmed. Check Knowledge and try again.");
  }
  return { documentId: result.documentId, created: result.created };
}
