ALTER TABLE "routines" ADD COLUMN "mode" varchar(16) DEFAULT 'routine' NOT NULL;
--> statement-breakpoint
CREATE TABLE "websiteMonitors" (
  "monitorId" varchar(36) PRIMARY KEY NOT NULL,
  "routineId" varchar(36) CONSTRAINT "websiteMonitors_routineId_unique" UNIQUE,
  "agentId" varchar(36) NOT NULL,
  "userEmail" text NOT NULL,
  "version" varchar(36) NOT NULL,
  "config" jsonb NOT NULL,
  "isActive" boolean DEFAULT false NOT NULL,
  "nextCheckAt" timestamp with time zone,
  "baseline" jsonb,
  "previewSnapshot" jsonb,
  "previewVersion" varchar(36),
  "previewedAt" timestamp with time zone,
  "reconnectIncidentId" varchar(36),
  "lastCheck" jsonb,
  "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
  "updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "websiteMonitorChecks" (
  "checkId" varchar(36) PRIMARY KEY NOT NULL,
  "monitorId" varchar(36) NOT NULL,
  "agentId" varchar(36) NOT NULL,
  "userEmail" text NOT NULL,
  "version" varchar(36) NOT NULL,
  "scheduledFor" timestamp with time zone NOT NULL,
  "trigger" varchar(16) DEFAULT 'scheduled' NOT NULL,
  "status" varchar(24) DEFAULT 'queued' NOT NULL,
  "executionId" varchar(36),
  "leaseExpiresAt" timestamp with time zone,
  "snapshot" jsonb,
  "message" text,
  "code" varchar(64),
  "matched" boolean DEFAULT false NOT NULL,
  "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
  "startedAt" timestamp with time zone,
  "finishedAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "websiteMonitorEvents" (
  "eventId" varchar(36) PRIMARY KEY NOT NULL,
  "checkId" varchar(36) NOT NULL CONSTRAINT "websiteMonitorEvents_checkId_unique" UNIQUE,
  "monitorId" varchar(36) NOT NULL,
  "agentId" varchar(36) NOT NULL,
  "userEmail" text NOT NULL,
  "version" varchar(36) NOT NULL,
  "kind" varchar(16) NOT NULL,
  "message" text,
  "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "websiteMonitorDeliveries" (
  "eventId" varchar(36) PRIMARY KEY NOT NULL,
  "monitorId" varchar(36) NOT NULL,
  "agentId" varchar(36) NOT NULL,
  "userEmail" text NOT NULL,
  "version" varchar(36) NOT NULL,
  "tools" jsonb,
  "message" text,
  "status" varchar(16) DEFAULT 'pending' NOT NULL,
  "executionId" varchar(36),
  "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
  "dispatchedAt" timestamp with time zone,
  "finishedAt" timestamp with time zone,
  "result" text
);
--> statement-breakpoint
ALTER TABLE "websiteMonitors" ADD CONSTRAINT "website_monitors_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;
--> statement-breakpoint
ALTER TABLE "websiteMonitorChecks" ADD CONSTRAINT "website_monitor_checks_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;
--> statement-breakpoint
ALTER TABLE "websiteMonitorEvents" ADD CONSTRAINT "website_monitor_events_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;
--> statement-breakpoint
ALTER TABLE "websiteMonitorDeliveries" ADD CONSTRAINT "website_monitor_deliveries_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE cascade ON UPDATE cascade;
--> statement-breakpoint
ALTER TABLE "websiteMonitorDeliveries" ADD CONSTRAINT "websiteMonitorDeliveries_eventId_websiteMonitorEvents_eventId_fk" FOREIGN KEY ("eventId") REFERENCES "public"."websiteMonitorEvents"("eventId") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "website_monitors_owner_agent_idx" ON "websiteMonitors" USING btree ("userEmail","agentId");
--> statement-breakpoint
CREATE INDEX "website_monitors_active_next_idx" ON "websiteMonitors" USING btree ("isActive","nextCheckAt");
--> statement-breakpoint
CREATE UNIQUE INDEX "website_monitor_checks_occurrence_unique" ON "websiteMonitorChecks" USING btree ("monitorId","version","scheduledFor");
--> statement-breakpoint
CREATE INDEX "website_monitor_checks_status_created_idx" ON "websiteMonitorChecks" USING btree ("status","createdAt");
--> statement-breakpoint
CREATE INDEX "website_monitor_checks_owner_idx" ON "websiteMonitorChecks" USING btree ("userEmail","agentId","monitorId","createdAt");
--> statement-breakpoint
CREATE INDEX "website_monitor_events_owner_idx" ON "websiteMonitorEvents" USING btree ("userEmail","agentId","createdAt");
--> statement-breakpoint
CREATE INDEX "website_monitor_deliveries_pending_idx" ON "websiteMonitorDeliveries" USING btree ("status","createdAt");
