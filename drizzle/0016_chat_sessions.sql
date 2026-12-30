ALTER TABLE "agentChatHistory" ADD COLUMN "sessionId" varchar(36) DEFAULT gen_random_uuid()::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "agentChatHistory" ADD COLUMN "memoryHead" integer;
--> statement-breakpoint
ALTER TABLE "agentChatArchive" ADD COLUMN "sessionId" varchar(36);
--> statement-breakpoint
CREATE INDEX "agent_chat_archive_session_idx" ON "agentChatArchive" USING btree ("agentId","sessionId","id");
--> statement-breakpoint
CREATE TABLE "agentChatCheckpoints" (
	"id" serial PRIMARY KEY NOT NULL,
	"userEmail" text NOT NULL,
	"agentId" varchar(36) NOT NULL,
	"sessionId" varchar(36) NOT NULL,
	"requestId" varchar(36) NOT NULL,
	"throughMessageId" integer NOT NULL,
	"parentId" integer,
	"delta" jsonb,
	"summary" text,
	"title" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agentChatCheckpoints" ADD CONSTRAINT "agent_chat_checkpoints_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;
--> statement-breakpoint
CREATE INDEX "agent_chat_checkpoints_session_idx" ON "agentChatCheckpoints" USING btree ("agentId","sessionId","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_chat_checkpoints_request_idx" ON "agentChatCheckpoints" USING btree ("agentId","requestId");
