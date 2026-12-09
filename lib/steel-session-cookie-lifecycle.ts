import "server-only";
import type { BrowserContext } from "playwright";
import type { SessionCookieSnapshotStore } from "./browser-session-cookies";

type CookieContext = Pick<BrowserContext, "pages" | "cookies" | "addCookies">;
const ownerPattern = /^[a-f0-9]{64}$/;
const profilePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function pristine(context: CookieContext): boolean {
  return context.pages().filter(page => !page.isClosed()).every(page =>
    ["about:blank", "chrome://newtab/", "chrome://new-tab-page/"].includes(page.url()));
}

// Steel's disk profile may omit transient cookies. Restore only missing cookies
// in a new, untouched browser, preserving any state already restored by Steel.
export async function restoreSteelSessionCookies(context: CookieContext, store: SessionCookieSnapshotStore, ownerKey?: string, profileId?: string): Promise<void> {
  if (!ownerKey || !ownerPattern.test(ownerKey) || !profileId || !profilePattern.test(profileId)) return;
  try {
    if (!pristine(context)) return;
    const snapshot = await store.read(ownerKey, profileId);
    if (!snapshot?.length || !pristine(context)) return;
    const existing = await context.cookies();
    const identity = (cookie: { name: string; domain: string; path: string }) => JSON.stringify([cookie.name, cookie.domain, cookie.path]);
    const retained = new Set(existing.map(identity));
    const missing = snapshot.filter(cookie => !retained.has(identity(cookie)));
    if (missing.length && pristine(context)) await context.addCookies(missing);
  } catch { /* Optional cookie recovery must preserve normal profile/login fallback. */ }
}

export async function saveSteelSessionCookies(context: CookieContext, store: SessionCookieSnapshotStore, ownerKey?: string, profileId?: string, permitted: () => boolean = () => true): Promise<void> {
  if (!ownerKey || !ownerPattern.test(ownerKey) || !profileId || !profilePattern.test(profileId)) return;
  const capturedAt = new Date();
  try {
    if (!permitted()) return;
    const cookies = await context.cookies();
    if (permitted()) await store.write(ownerKey, profileId, cookies, capturedAt);
  }
  catch { /* A capture failure must never obstruct paid-session release. */ }
}
