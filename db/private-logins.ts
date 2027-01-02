import "server-only";
import { and, eq } from "drizzle-orm";
import { db, routines, steelLogins } from "@/db";
import { openLogin, sealLogin, type LoginOwner } from "@/lib/private-login-vault";
import type { PrivateLogin } from "@/lib/private-login";

const scope = (email: string, agentId: string) => and(eq(steelLogins.userEmail, email.trim().toLowerCase()), eq(steelLogins.agentId, agentId));

export async function rememberSteelLogin(email: string, agentId: string, login: PrivateLogin, database: Pick<typeof db, "insert"> = db) {
  const ciphertext = sealLogin({ email, agentId, provider: "steel" }, login);
  await database.insert(steelLogins).values({ agentId, userEmail: email.trim().toLowerCase(), origin: login.origin, ciphertext })
    .onConflictDoUpdate({ target: [steelLogins.agentId, steelLogins.userEmail, steelLogins.origin], set: { ciphertext } });
}

export async function readPrivateLogin(owner: LoginOwner, origin: string): Promise<PrivateLogin | null> {
  if (owner.routineId) {
    const [row] = await db.select({ ciphertext: routines.loginCiphertext }).from(routines).where(and(
      eq(routines.userEmail, owner.email.trim().toLowerCase()), eq(routines.agentId, owner.agentId),
      eq(routines.routineId, owner.routineId), eq(routines.mode, "routine"))).limit(1);
    if (!row) return null;
    if (row.ciphertext) return openLogin(owner, origin, row.ciphertext);
  }
  if (owner.provider !== "steel") return null;
  const [shared] = await db.select({ ciphertext: steelLogins.ciphertext }).from(steelLogins)
    .where(and(scope(owner.email, owner.agentId), eq(steelLogins.origin, origin))).limit(1);
  return shared && openLogin({ ...owner, routineId: undefined }, origin, shared.ciphertext) || null;
}

export async function steelLoginSites(email: string, agentId: string) {
  const rows = await db.select({ origin: steelLogins.origin }).from(steelLogins).where(scope(email, agentId)).orderBy(steelLogins.origin);
  return rows.map(row => row.origin);
}
export async function forgetSteelLogin(email: string, agentId: string, origin: string) {
  await db.delete(steelLogins).where(and(scope(email, agentId), eq(steelLogins.origin, origin)));
}
export async function forgetAgentSteelLogins(email: string, agentId: string) {
  await db.delete(steelLogins).where(scope(email, agentId));
}
