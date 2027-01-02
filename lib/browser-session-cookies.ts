import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export type SessionCookieSnapshotCookie = {
  name: string; value: string; domain: string; path: string; expires: number;
  httpOnly: boolean; secure: boolean; sameSite: "Strict" | "Lax" | "None";
};
export type SessionCookieSnapshotStore = {
  read(ownerKey: string, profileId: string): Promise<SessionCookieSnapshotCookie[] | null>;
  write(ownerKey: string, profileId: string, cookies: SessionCookieSnapshotCookie[], capturedAt?: Date): Promise<void>;
  delete(ownerKey: string, profileId: string): Promise<void>;
};
export type EncryptedSessionCookieSnapshot = { ciphertext: string; capturedAt: Date; expiresAt: Date };
export type SessionCookieSnapshotRepository = {
  read(ownerKey: string, profileId: string): Promise<EncryptedSessionCookieSnapshot | null>;
  write(ownerKey: string, profileId: string, snapshot: EncryptedSessionCookieSnapshot): Promise<void>;
  delete(ownerKey: string, profileId: string, expectedExpiresAt?: Date): Promise<void>;
};
type Environment = { BROWSER_SESSION_ENCRYPTION_KEY?: string; NEXTAUTH_SECRET?: string };
type Options = { now?: () => Date; environment?: () => Environment };

export const SESSION_COOKIE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE_MAX_COUNT = 256;
export const SESSION_COOKIE_MAX_BYTES = 512 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const validScope = (ownerKey: string, profileId: string) => /^[a-f0-9]{64}$/.test(ownerKey) && UUID.test(profileId);
const invalidSnapshot = () => new Error("SESSION_COOKIE_SNAPSHOT_INVALID");

export function encryptionKey(environment: Environment): Buffer | null {
  const dedicated = environment.BROWSER_SESSION_ENCRYPTION_KEY?.trim();
  if (dedicated) {
    if (/^[a-f0-9]{64}$/i.test(dedicated)) return Buffer.from(dedicated, "hex");
    if (/^[A-Za-z0-9+/]{43}=$/.test(dedicated)) {
      const key = Buffer.from(dedicated, "base64");
      if (key.length === 32 && key.toString("base64") === dedicated) return key;
    }
    // An explicitly invalid key must not silently switch encryption identities.
    return null;
  }
  const secret = environment.NEXTAUTH_SECRET?.trim();
  if (!secret || secret.length < 32 || /^(?:your[-_ ]|default[-_ ]|placeholder|change[-_ ]?me)/i.test(secret)) return null;
  return createHash("sha256").update("aevlo-session-cookie-snapshot\0").update(secret).digest();
}

function sessionCookies(input: unknown): SessionCookieSnapshotCookie[] {
  if (!Array.isArray(input)) throw invalidSnapshot();
  const cookies: SessionCookieSnapshotCookie[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") throw invalidSnapshot();
    if (item.expires !== -1) continue;
    const { name, value, domain, path, expires, httpOnly, secure, sameSite } = item;
    if (typeof name !== "string" || !name || name.length > 4096 || /[\s()<>@,;:\\"/[\]?={}\u0000-\u001f\u007f]/.test(name) ||
      typeof value !== "string" || CONTROL.test(value) ||
      typeof domain !== "string" || !/^\.?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(domain) || domain.length > 253 || domain.includes("..") ||
      typeof path !== "string" || !path.startsWith("/") || path.length > 4096 || CONTROL.test(path) ||
      typeof httpOnly !== "boolean" || typeof secure !== "boolean" || !["Strict", "Lax", "None"].includes(sameSite)) throw invalidSnapshot();
    cookies.push({ name, value, domain, path, expires, httpOnly, secure, sameSite });
    if (cookies.length > SESSION_COOKIE_MAX_COUNT) throw invalidSnapshot();
  }
  if (Buffer.byteLength(JSON.stringify(cookies), "utf8") > SESSION_COOKIE_MAX_BYTES) throw invalidSnapshot();
  return cookies;
}

function additionalData(ownerKey: string, profileId: string, capturedAt: Date, expiresAt: Date): Buffer {
  return Buffer.from(JSON.stringify(["aevlo-session-cookies-v1", ownerKey, profileId, capturedAt.toISOString(), expiresAt.toISOString()]), "utf8");
}
function decode(value: string): Buffer {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) throw invalidSnapshot();
  const decoded = Buffer.from(value, "base64url");
  if (decoded.toString("base64url") !== value) throw invalidSnapshot();
  return decoded;
}

function snapshotTimes(captureStart: Date, currentTime: Date): Pick<EncryptedSessionCookieSnapshot, "capturedAt" | "expiresAt"> {
  let capturedTime: number, current: number;
  try {
    capturedTime = Date.prototype.getTime.call(captureStart);
    current = Date.prototype.getTime.call(currentTime);
  } catch { throw invalidSnapshot(); }
  const expiresAt = new Date(capturedTime + SESSION_COOKIE_RETENTION_MS);
  if (!Number.isFinite(capturedTime) || !Number.isFinite(current) || !Number.isFinite(expiresAt.getTime()) ||
    capturedTime > current || expiresAt.getTime() <= current) throw invalidSnapshot();
  return { capturedAt: new Date(capturedTime), expiresAt };
}

/** Keep transient cookies across cloud browser restarts without extending website authentication. */
export function createSessionCookieSnapshotStore(repository: SessionCookieSnapshotRepository, options: Options = {}): SessionCookieSnapshotStore {
  const now = options.now ?? (() => new Date());
  const environment = options.environment ?? (() => process.env);
  return {
    async read(ownerKey, profileId) {
      if (!validScope(ownerKey, profileId)) return null;
      const key = encryptionKey(environment());
      if (!key) return null;
      const row = await repository.read(ownerKey, profileId);
      if (!row) return null;
      const currentTime = now().getTime();
      if (row.expiresAt.getTime() <= currentTime) { await repository.delete(ownerKey, profileId, row.expiresAt); return null; }
      try {
        if (!Number.isFinite(row.capturedAt.getTime()) || !Number.isFinite(row.expiresAt.getTime()) ||
          row.capturedAt.getTime() > currentTime + 60_000 || row.expiresAt.getTime() - row.capturedAt.getTime() !== SESSION_COOKIE_RETENTION_MS ||
          typeof row.ciphertext !== "string" || row.ciphertext.length > Math.ceil(SESSION_COOKIE_MAX_BYTES * 4 / 3) + 128) return null;
        const parts = row.ciphertext.split(".");
        if (parts.length !== 4 || parts[0] !== "v1") return null;
        const nonce = decode(parts[1]), tag = decode(parts[2]), ciphertext = decode(parts[3]);
        if (nonce.length !== 12 || tag.length !== 16 || ciphertext.length > SESSION_COOKIE_MAX_BYTES) return null;
        const decipher = createDecipheriv("aes-256-gcm", key, nonce);
        decipher.setAAD(additionalData(ownerKey, profileId, row.capturedAt, row.expiresAt));
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return sessionCookies(JSON.parse(plaintext.toString("utf8")));
      } catch { return null; }
    },
    async write(ownerKey, profileId, input, captureStart) {
      if (!validScope(ownerKey, profileId)) throw new Error("SESSION_COOKIE_SCOPE_INVALID");
      const currentTime = now();
      const { capturedAt, expiresAt } = snapshotTimes(captureStart === undefined ? currentTime : captureStart, currentTime);
      const cookies = sessionCookies(input);
      // Retain only a non-secret timestamp after logout so an older in-flight
      // capture cannot reinsert authentication, even if encryption is disabled.
      if (!cookies.length) { await repository.write(ownerKey, profileId, { ciphertext: "deleted-v1", capturedAt, expiresAt }); return; }
      const key = encryptionKey(environment());
      if (!key) return;
      const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(additionalData(ownerKey, profileId, capturedAt, expiresAt));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(cookies), "utf8"), cipher.final()]);
      await repository.write(ownerKey, profileId, {
        ciphertext: ["v1", nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join("."), capturedAt, expiresAt,
      });
    },
    async delete(ownerKey, profileId) {
      if (!validScope(ownerKey, profileId)) throw new Error("SESSION_COOKIE_SCOPE_INVALID");
      const currentTime = now();
      await repository.write(ownerKey, profileId, { ciphertext: "deleted-v1", ...snapshotTimes(currentTime, currentTime) });
    },
  };
}
