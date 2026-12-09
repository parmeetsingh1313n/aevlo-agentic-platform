import "server-only";
import { and, eq, lt, lte, or, sql } from "drizzle-orm";
import { db, browserSessionCookies } from "@/db";
import { createSessionCookieSnapshotStore, type SessionCookieSnapshotStore } from "@/lib/browser-session-cookies";

type CookieDatabase = Pick<typeof db, "select" | "insert" | "delete">;
const scope = (ownerKey: string, profileId: string) => and(eq(browserSessionCookies.ownerKey, ownerKey), eq(browserSessionCookies.profileId, profileId));

export function createDatabaseSessionCookieSnapshotStore(database: CookieDatabase = db): SessionCookieSnapshotStore {
  return createSessionCookieSnapshotStore({
    async read(ownerKey, profileId) {
      const [row] = await database.select({ ciphertext: browserSessionCookies.ciphertext, capturedAt: browserSessionCookies.capturedAt, expiresAt: browserSessionCookies.expiresAt })
        .from(browserSessionCookies).where(scope(ownerKey, profileId)).limit(1);
      return row ?? null;
    },
    async write(ownerKey, profileId, snapshot) {
      // Cleanup is additive and bounded to this small snapshot table. Expired
      // cookies are also rejected before replay, even before a cleanup runs.
      await database.delete(browserSessionCookies).where(lte(browserSessionCookies.expiresAt, new Date()));
      await database.insert(browserSessionCookies).values({ ownerKey, profileId, ...snapshot })
        .onConflictDoUpdate({
          target: [browserSessionCookies.ownerKey, browserSessionCookies.profileId], set: snapshot,
          setWhere: or(lt(browserSessionCookies.capturedAt, snapshot.capturedAt),
            and(eq(browserSessionCookies.capturedAt, snapshot.capturedAt), sql`${snapshot.ciphertext} = ${"deleted-v1"}`)),
        });
    },
    async delete(ownerKey, profileId, expectedExpiresAt) {
      await database.delete(browserSessionCookies).where(and(scope(ownerKey, profileId),
        expectedExpiresAt === undefined ? undefined : eq(browserSessionCookies.expiresAt, expectedExpiresAt)));
    },
  });
}

export const sessionCookieSnapshotStore = createDatabaseSessionCookieSnapshotStore();
