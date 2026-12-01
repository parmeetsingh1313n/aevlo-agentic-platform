CREATE TABLE "routines" (
	"id" serial PRIMARY KEY NOT NULL,
	"routineId" varchar(36) NOT NULL,
	"agentId" varchar(36) NOT NULL,
	"userEmail" text NOT NULL,
	"name" varchar(120) NOT NULL,
	"goal" text NOT NULL,
	"instructions" text NOT NULL,
	"schedule" jsonb NOT NULL,
	"tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"isActive" boolean DEFAULT false NOT NULL,
	"nextRunAt" timestamp,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "routines_routineId_unique" UNIQUE("routineId")
);
--> statement-breakpoint
CREATE TABLE "tools" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(80) NOT NULL,
	"slug" varchar(80) NOT NULL,
	"description" text NOT NULL,
	"category" varchar(80) NOT NULL,
	"isActive" boolean DEFAULT true NOT NULL,
	CONSTRAINT "tools_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "agentConfig" ADD COLUMN "tools" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agentConfig" ADD COLUMN "composioSessionId" text;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_agentId_agentConfig_agentId_fk" FOREIGN KEY ("agentId") REFERENCES "public"."agentConfig"("agentId") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_userEmail_users_email_fk" FOREIGN KEY ("userEmail") REFERENCES "public"."users"("email") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routines_owner_agent_idx" ON "routines" USING btree ("userEmail","agentId");--> statement-breakpoint
CREATE INDEX "routines_agent_idx" ON "routines" USING btree ("agentId");