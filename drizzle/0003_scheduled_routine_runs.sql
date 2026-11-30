CREATE TABLE "routineRuns" (
	"runId" varchar(36) PRIMARY KEY NOT NULL,
	"routineId" varchar(36) NOT NULL,
	"agentId" varchar(36) NOT NULL,
	"userEmail" text NOT NULL,
	"scheduledFor" timestamp with time zone NOT NULL,
	"trigger" varchar(16) DEFAULT 'scheduled' NOT NULL,
	"schedule" jsonb NOT NULL,
	"status" varchar(16) DEFAULT 'queued' NOT NULL,
	"definition" jsonb,
	"response" text,
	"error" text,
	"code" varchar(64),
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"startedAt" timestamp with time zone,
	"actionStartedAt" timestamp with time zone,
	"cancelRequested" boolean DEFAULT false NOT NULL,
	"finishedAt" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_config_agent_owner_unique" ON "agentConfig" USING btree ("agentId","userEmail");--> statement-breakpoint
ALTER TABLE "routineRuns" ADD CONSTRAINT "routine_runs_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_runs_occurrence_unique" ON "routineRuns" USING btree ("routineId","scheduledFor") WHERE "routineRuns"."trigger" = 'scheduled';--> statement-breakpoint
CREATE INDEX "routine_runs_status_created_idx" ON "routineRuns" USING btree ("status","createdAt");--> statement-breakpoint
CREATE INDEX "routine_runs_owner_agent_idx" ON "routineRuns" USING btree ("userEmail","agentId","createdAt");--> statement-breakpoint
CREATE INDEX "routine_runs_routine_idx" ON "routineRuns" USING btree ("routineId");--> statement-breakpoint
CREATE INDEX "routines_active_next_run_idx" ON "routines" USING btree ("isActive","nextRunAt");
