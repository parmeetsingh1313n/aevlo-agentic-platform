import "server-only";
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { encryptionKey } from "./browser-session-cookies";
import { parsePrivateLogin, type PrivateLogin } from "./private-login";
import type { BrowserProvider } from "./browser-types";

export type LoginOwner = { email: string; agentId: string; provider: BrowserProvider; routineId?: string };
type Environment = Parameters<typeof encryptionKey>[0];
function vaultKey(env: Environment) {
  const root = encryptionKey(env);
  if (!root) throw new Error("PRIVATE_LOGIN_UNAVAILABLE");
  return createHmac("sha256", root).update("aevlo/private-login/v1").digest();
}
function scope(owner: LoginOwner) {
  return Buffer.from(JSON.stringify(["v1", owner.email.trim().toLowerCase(), owner.agentId, owner.provider, owner.routineId ?? null]));
}

// The destination is inside the authenticated ciphertext. Never take it from
// an assistant reply, a redirect, or a form's display label.
export function sealLogin(owner: LoginOwner, login: PrivateLogin, env: Environment = process.env) {
  const checked = parsePrivateLogin(login);
  if (!checked) throw new Error("INVALID_PRIVATE_LOGIN");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", vaultKey(env), iv);
  cipher.setAAD(scope(owner));
  const { origin, username, password } = checked;
  const encrypted = Buffer.concat([cipher.update(JSON.stringify({ origin, username, password }), "utf8"), cipher.final()]);
  return "v1." + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

export function openLogin(owner: LoginOwner, origin: string, sealed: string, env: Environment = process.env): PrivateLogin | null {
  try {
    if (sealed.length > 32768 || !/^v1\.[A-Za-z0-9_-]+$/.test(sealed)) return null;
    const bytes = Buffer.from(sealed.slice(3), "base64url");
    if (bytes.toString("base64url") !== sealed.slice(3)) return null;
    const decipher = createDecipheriv("aes-256-gcm", vaultKey(env), bytes.subarray(0, 12));
    decipher.setAAD(scope(owner));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const login = parsePrivateLogin(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8")));
    return login?.origin === origin ? login : null;
  } catch { return null; }
}
