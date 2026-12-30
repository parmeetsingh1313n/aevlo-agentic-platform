CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public."agentKnowledgeVectors" (
  "chunkId" varchar(36) PRIMARY KEY REFERENCES public."agentKnowledgeChunks"("chunkId") ON DELETE CASCADE ON UPDATE CASCADE,
  "embedding" public.vector(512) NOT NULL
);
