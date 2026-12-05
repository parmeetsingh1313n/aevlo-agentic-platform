CREATE TABLE "agentBrowsers" (
	"agentId" varchar(36) NOT NULL,
	"provider" varchar(24) NOT NULL,
	"userEmail" text NOT NULL,
	"profileId" varchar(128),
	"sessionId" varchar(128),
	"status" varchar(24) DEFAULT 'stopped' NOT NULL,
	"creationKey" varchar(36),
	"startedAt" timestamp with time zone,
	"lastActivityAt" timestamp with time zone,
	"leaseId" varchar(36),
	"leaseExpiresAt" timestamp with time zone,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agentBrowsers" ADD CONSTRAINT "agent_browsers_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_browsers_agent_provider_unique" ON "agentBrowsers" USING btree ("agentId","provider");--> statement-breakpoint
CREATE INDEX "agent_browsers_owner_idx" ON "agentBrowsers" USING btree ("userEmail","agentId");