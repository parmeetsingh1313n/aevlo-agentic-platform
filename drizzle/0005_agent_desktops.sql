CREATE TABLE "agentDesktops" (
	"agentId" varchar(36) PRIMARY KEY NOT NULL,
	"userEmail" text NOT NULL,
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
ALTER TABLE "agentDesktops" ADD CONSTRAINT "agent_desktops_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "agent_desktops_owner_idx" ON "agentDesktops" USING btree ("userEmail","agentId");