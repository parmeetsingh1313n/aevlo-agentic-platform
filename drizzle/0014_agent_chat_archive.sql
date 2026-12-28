CREATE TABLE "agentChatArchive" (
	"id" serial PRIMARY KEY NOT NULL,
	"agentId" varchar(36) NOT NULL,
	"userEmail" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"contextEligible" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"runId" varchar(36),
	"routineName" text
);
--> statement-breakpoint
ALTER TABLE "agentChatArchive" ADD CONSTRAINT "agent_chat_archive_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;
--> statement-breakpoint
CREATE INDEX "agent_chat_archive_page_idx" ON "agentChatArchive" USING btree ("agentId","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_chat_archive_run_idx" ON "agentChatArchive" USING btree ("agentId","runId");
--> statement-breakpoint
CREATE TABLE "agentChatMemory" (
	"agentId" varchar(36) PRIMARY KEY NOT NULL,
	"userEmail" text NOT NULL,
	"throughId" integer NOT NULL,
	"summary" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agentChatMemory" ADD CONSTRAINT "agent_chat_memory_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;
