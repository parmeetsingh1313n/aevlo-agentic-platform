import "server-only";
import { and, eq } from "drizzle-orm";
import { db, agentKnowledgeDocuments as docs } from "@/db";
import { knowledgeTerms, listKnowledgeDocuments, searchKnowledge } from "@/db/agent-knowledge";
import { AgentChatError } from "./agent-chat-validation";
import { createKnowledgeWorkflow } from "./agent-workflow";
import { answerKnowledge } from "./knowledge-answer";
import { configuredKnowledgeEmbedding } from "./knowledge-embeddings";
import { MAX_DOCUMENT_QUESTION } from "./knowledge-files";
import { documentOverview } from "./knowledge-query";
import { formatKnowledgeChatAnswer } from "./knowledge-chat-format";

type Evidence = Awaited<ReturnType<typeof answerKnowledge>>;
const missing = "I couldn't find supporting evidence in this agent's documents.";
function cited(result:Evidence) {
  if (!result.citations.length) return missing;
  return formatKnowledgeChatAnswer(result.answer,result.citations);
}

export function createChatKnowledge(store = {
  search:searchKnowledge, list:listKnowledgeDocuments, answer:answerKnowledge,
  embed:configuredKnowledgeEmbedding(),
  workflow:process.env.KNOWLEDGE_WORKFLOW_REVIEW === "1" ? createKnowledgeWorkflow() : undefined,
  async hasDocuments(email:string, agentId:string) {
    const [found] = await db.select({id:docs.documentId}).from(docs)
      .where(and(eq(docs.userEmail,email),eq(docs.agentId,agentId),eq(docs.status,"ready"))).limit(1);
    return Boolean(found);
  },
}) {
  return async (email:string, agentId:string, text:string, signal:AbortSignal, previous?:string, documentIds?:string[]) => {
    const explicit = /^\/docs(?:\s|$)/i.test(text);
    const strict = explicit || /\b(?:uploaded|pdf|knowledge base|my documents?|my files?)\b/i.test(text);
    let question = text.replace(/^\/docs(?:\s+|$)/i,"").trim();
    const decision = explicit && !documentIds && /^(approve|cancel) ([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}) ([\s\S]+)$/i.exec(question);
    if (decision) {
      if (!store.workflow) return "This review is no longer available.";
      const run = await store.workflow.transition(email,{agentId,runId:decision[2],revision:0,
        question:decision[3],action:decision[1].toLowerCase() === "approve" ? "approve" : "cancel"},signal);
      return "answer" in run ? cited(run) : "Review cancelled.";
    }
    if (!question) return "Which question should I look up in your documents?";
    if (question.length > MAX_DOCUMENT_QUESTION) return strict ? "Please shorten your document question to 500 characters." : null;
    if (!strict && /^(hi|hey|hello|thanks|ok|thank you|namaste)[!. ]*$/i.test(question)) return null;
    if (previous && /^(?:and |what about |aur |usme |isme |explain (?:it|that)|tell me more)/i.test(question)) {
      const combined = previous.replace(/^\/docs\s+/i,"") + "\n" + question;
      if (combined.length <= MAX_DOCUMENT_QUESTION) question = combined;
    }
    const overview = documentOverview(question);
    if (!strict && !overview && !knowledgeTerms(question).length) return null;
    signal.throwIfAborted();
    let rows:Awaited<ReturnType<typeof searchKnowledge>>;
    try {
      if (documentIds) {
        const available = await store.list(email, agentId);
        if (!documentIds.every(id => available.some(doc => doc.documentId === id && doc.status === "ready"))) {
          return "An attached file is no longer available. Attach the files again and retry.";
        }
      } else if (!await store.hasDocuments(email,agentId)) return strict ? "No documents are uploaded for this agent." : null;
      const vector = overview ? undefined : (await store.embed?.([question],signal))?.[0];
      rows = await store.search(email,agentId,question,8,undefined,vector,documentIds);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof AgentChatError && error.status === 422) throw error;
      if (!strict) return null;
      throw new AgentChatError("Document search is unavailable. Please retry.",503);
    }
    if (!rows.length && documentIds) return "I couldn't find supporting evidence in the attached files.";
    if (!rows.length) return overview === "pdf" ? "No ready PDF found for this agent." : strict ? missing : null;
    if (store.workflow) {
      const review = await store.workflow.prepare(email,{agentId,question},rows,signal);
      const titles = review.sources.map(s=>s.title+" ("+(s.page ? "page "+s.page : "passage "+(s.chunkIndex+1))+")");
      return "Review sending the question and these passages to the answer provider within 10 minutes.\n\n" +
        titles.join("\n\n") + "\n\nApprove with\n\n    /docs approve " + review.runId + " " + question.replaceAll("\n","\n    ") +
        "\n\nCancel with\n\n    /docs cancel " + review.runId + " " + question.replaceAll("\n","\n    ");
    }
    const answer = await store.answer(question,rows,signal);
    if (!answer.citations.length) return strict ? missing : null;
    const current = await store.list(email,agentId);
    if (answer.citations.some(c=>!current.some(d=>d.documentId === c.documentId && d.status==="ready"))) {
      throw new AgentChatError("Sources changed. Ask again.",409);
    }
    signal.throwIfAborted();
    return cited(answer);
  };
}
