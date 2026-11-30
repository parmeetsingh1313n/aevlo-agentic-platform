CREATE TABLE "agentChatHistory" (
	"agentId" varchar(36) PRIMARY KEY NOT NULL,
	"userEmail" text NOT NULL,
	"revision" varchar(36) NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pendingRequestId" varchar(36),
	"pendingStartedAt" timestamp with time zone,
	"lastRequestId" varchar(36),
	"lastReply" jsonb,
	"lastReplyAt" timestamp with time zone,
	"editRoutineId" varchar(36),
	"waitingForTools" jsonb,
	"error" text DEFAULT '' NOT NULL,
	"retryable" boolean DEFAULT true NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agentChatHistory" ADD CONSTRAINT "agent_chat_history_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "agent_chat_history_updated_idx" ON "agentChatHistory" USING btree ("updatedAt");