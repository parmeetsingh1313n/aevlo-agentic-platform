CREATE TABLE "agentKnowledgeWorkflows" (
  "runId" varchar(36) PRIMARY KEY NOT NULL,
  "agentId" varchar(36) NOT NULL,
  "userEmail" text NOT NULL,
  "version" varchar(48) NOT NULL,
  "status" varchar(24) NOT NULL,
  "revision" integer NOT NULL,
  "scope" varchar(64) NOT NULL,
  "binding" varchar(64) NOT NULL,
  "sources" jsonb NOT NULL,
  "expiresAt" timestamp with time zone NOT NULL,
  "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
  "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "knowledge_workflow_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE CASCADE ON UPDATE CASCADE
);
--> statement-breakpoint
CREATE INDEX "knowledge_workflow_expiry_idx" ON "agentKnowledgeWorkflows" USING btree ("userEmail","agentId","expiresAt");
