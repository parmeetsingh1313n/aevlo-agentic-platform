CREATE TABLE "firecrawlBrowserSessions" (
	"creationKey" varchar(36) PRIMARY KEY NOT NULL,
	"userEmail" text NOT NULL,
	"agentId" varchar(36) NOT NULL,
	"ownerKey" varchar(64) NOT NULL,
	"profileId" varchar(128) NOT NULL,
	"sessionId" varchar(128),
	"state" varchar(24) DEFAULT 'pending' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"expiresAt" timestamp with time zone,
	"lastActivityAt" timestamp with time zone,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "firecrawlBrowserSessions_sessionId_unique" UNIQUE("sessionId")
);
--> statement-breakpoint
CREATE INDEX "firecrawl_browser_sessions_cleanup_idx" ON "firecrawlBrowserSessions" USING btree ("state","expiresAt");--> statement-breakpoint
CREATE INDEX "firecrawl_browser_sessions_owner_idx" ON "firecrawlBrowserSessions" USING btree ("userEmail","agentId");