ALTER TABLE "routines" ADD COLUMN IF NOT EXISTS "loginCiphertext" text;
CREATE TABLE IF NOT EXISTS "steelLogins" (
  "agentId" varchar(36) NOT NULL,
  "userEmail" text NOT NULL,
  "origin" text NOT NULL,
  "ciphertext" text NOT NULL,
  PRIMARY KEY ("agentId", "userEmail", "origin"),
  CONSTRAINT "steel_logins_owner_fk" FOREIGN KEY ("agentId", "userEmail")
    REFERENCES "agentConfig" ("agentId", "userEmail") ON DELETE CASCADE
);
