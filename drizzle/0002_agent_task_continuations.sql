CREATE TABLE "agentContinuations" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"agentId" varchar(36) NOT NULL,
	"userEmail" text NOT NULL,
	"messages" jsonb NOT NULL,
	"requiredTools" jsonb NOT NULL,
	"timezone" varchar(80) NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agentContinuations" ADD CONSTRAINT "agentContinuations_agentId_agentConfig_agentId_fk" FOREIGN KEY ("agentId") REFERENCES "public"."agentConfig"("agentId") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agentContinuations" ADD CONSTRAINT "agentContinuations_userEmail_users_email_fk" FOREIGN KEY ("userEmail") REFERENCES "public"."users"("email") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_continuations_owner_agent_unique" ON "agentContinuations" USING btree ("userEmail","agentId");
