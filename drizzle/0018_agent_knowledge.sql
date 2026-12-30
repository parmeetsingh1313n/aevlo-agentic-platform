CREATE TABLE "agentKnowledgeDocuments" (
  "documentId" varchar(36) PRIMARY KEY NOT NULL,
  "agentId" varchar(36) NOT NULL,
  "userEmail" text NOT NULL,
  "title" varchar(200) NOT NULL,
  "sourceType" varchar(24) NOT NULL,
  "contentHash" varchar(64) NOT NULL,
  "status" varchar(16) DEFAULT 'ready' NOT NULL,
  "error" varchar(240),
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
  "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "agent_knowledge_documents_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_knowledge_documents_identity_idx" ON "agentKnowledgeDocuments" USING btree ("documentId","agentId","userEmail");
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_knowledge_documents_hash_idx" ON "agentKnowledgeDocuments" USING btree ("agentId","userEmail","contentHash");
--> statement-breakpoint
CREATE INDEX "agent_knowledge_documents_owner_idx" ON "agentKnowledgeDocuments" USING btree ("userEmail","agentId","updatedAt");
--> statement-breakpoint
CREATE TABLE "agentKnowledgeChunks" (
  "chunkId" varchar(36) PRIMARY KEY NOT NULL,
  "documentId" varchar(36) NOT NULL,
  "agentId" varchar(36) NOT NULL,
  "userEmail" text NOT NULL,
  "chunkIndex" integer NOT NULL,
  "content" text NOT NULL,
  "contentHash" varchar(64) NOT NULL,
  "tokenEstimate" integer NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "agent_knowledge_chunks_document_fk" FOREIGN KEY ("documentId","agentId","userEmail") REFERENCES "public"."agentKnowledgeDocuments"("documentId","agentId","userEmail") ON DELETE cascade ON UPDATE cascade,
  CONSTRAINT "agent_knowledge_chunks_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_knowledge_chunks_document_idx" ON "agentKnowledgeChunks" USING btree ("documentId","chunkIndex");
--> statement-breakpoint
CREATE INDEX "agent_knowledge_chunks_owner_idx" ON "agentKnowledgeChunks" USING btree ("userEmail","agentId","createdAt");
