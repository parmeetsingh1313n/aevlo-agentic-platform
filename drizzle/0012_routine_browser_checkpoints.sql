ALTER TABLE "routineRuns" ADD COLUMN "executionId" varchar(36);--> statement-breakpoint
ALTER TABLE "routineRuns" ADD COLUMN "executionLeaseExpiresAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routineRuns" ADD COLUMN "browserCheckpoint" jsonb;--> statement-breakpoint
ALTER TABLE "routineRuns" ADD COLUMN "details" jsonb;
