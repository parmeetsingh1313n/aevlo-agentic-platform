CREATE TABLE "browserSessionCookies" (
  "ownerKey" varchar(64) NOT NULL,
  "profileId" varchar(128) NOT NULL,
  "ciphertext" text NOT NULL,
  "capturedAt" timestamp with time zone NOT NULL,
  "expiresAt" timestamp with time zone NOT NULL,
  CONSTRAINT "browser_session_cookies_owner_profile_pk" PRIMARY KEY ("ownerKey", "profileId")
);
--> statement-breakpoint
CREATE INDEX "browser_session_cookies_expiry_idx" ON "browserSessionCookies" USING btree ("expiresAt");
