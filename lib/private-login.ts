import { publicUrl } from "./routine-browser-binding";

export type PrivateLogin = { origin: string; username: string; password: string; rememberLogin?: boolean };

export function privateLoginOrigin(input: string): string | null {
  const url = publicUrl(input.trim());
  return url?.protocol === "https:" && !url.port && !url.hostname.endsWith(".") ? url.origin : null;
}

export function parsePrivateLogin(value: unknown): PrivateLogin | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { origin, username, password, rememberLogin } = value as Partial<PrivateLogin>;
  if (Object.keys(value).some(key => !["origin", "username", "password", "rememberLogin"].includes(key)) ||
    typeof origin !== "string" || privateLoginOrigin(origin) !== origin ||
    typeof username !== "string" || !username.trim() || username.length > 512 || /[\u0000-\u001f\u007f]/.test(username) ||
    typeof password !== "string" || !password || password.length > 1024 || /[\u0000\r\n]/.test(password) ||
    rememberLogin !== undefined && typeof rememberLogin !== "boolean") return null;
  return { origin, username: username.trim(), password, ...(rememberLogin === undefined ? {} : { rememberLogin }) };
}
