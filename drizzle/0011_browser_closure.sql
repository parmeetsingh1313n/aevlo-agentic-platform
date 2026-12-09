ALTER TABLE "agentBrowsers" ADD COLUMN "closedSessionId" varchar(128);
--> statement-breakpoint
ALTER TABLE "agentBrowsers" ADD COLUMN "closeReason" varchar(24);
