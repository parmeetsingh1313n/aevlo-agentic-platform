CREATE TABLE "agentMemoryProfiles" (
  "agentId" varchar(36) PRIMARY KEY NOT NULL,
  "userEmail" text NOT NULL,
  "revision" integer DEFAULT 0 NOT NULL,
  "data" jsonb NOT NULL,
  "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "agent_memory_profiles_agent_owner_fk" FOREIGN KEY ("agentId","userEmail") REFERENCES "public"."agentConfig"("agentId","userEmail") ON DELETE CASCADE ON UPDATE CASCADE
);
