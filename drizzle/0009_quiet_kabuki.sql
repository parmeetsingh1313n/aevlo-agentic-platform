ALTER TABLE "agentBrowsers" ADD COLUMN "taskLeaseId" varchar(36);--> statement-breakpoint
ALTER TABLE "agentBrowsers" ADD COLUMN "taskLeaseExpiresAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "browser" jsonb;