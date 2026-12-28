CREATE TABLE "browserSessionSummaries" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"agentId" varchar(36) NOT NULL,
	"userEmail" text NOT NULL,
	"provider" varchar(24) NOT NULL,
	"sessionId" varchar(128) NOT NULL,
	"startedAt" timestamp with time zone,
	"closedAt" timestamp with time zone,
	"closeReason" varchar(24),
	"summary" text NOT NULL,
	"archiveId" integer,
	"archived" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "browserSessionSummaries" ADD CONSTRAINT "browser_summary_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;
--> statement-breakpoint
CREATE UNIQUE INDEX "browser_summary_session_idx" ON "browserSessionSummaries" USING btree ("agentId","provider","sessionId");
--> statement-breakpoint
CREATE INDEX "browser_summary_conversation_idx" ON "browserSessionSummaries" USING btree ("agentId","archived","archiveId");
