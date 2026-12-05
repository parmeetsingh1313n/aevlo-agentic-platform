import { z } from "zod";

export const DESKTOP_IDLE_SECONDS = 120;
export const DESKTOP_WIDTH = 1280;
export const DESKTOP_HEIGHT = 800;
export const desktopActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("open_url"), url: z.string().trim().url().max(2048) }).strict(),
  z.object({ type: z.literal("screenshot") }).strict(),
  z.object({ type: z.literal("click"), x: z.number().int().min(0).max(DESKTOP_WIDTH - 1), y: z.number().int().min(0).max(DESKTOP_HEIGHT - 1) }).strict(),
  z.object({ type: z.literal("type_text"), text: z.string().min(1).max(4000) }).strict(),
  z.object({ type: z.literal("press_key"), key: z.enum(["Return", "Tab", "Escape", "BackSpace", "Delete", "Up", "Down", "Left", "Right", "Home", "End", "Page_Up", "Page_Down", "ctrl+a", "ctrl+c", "ctrl+v", "ctrl+l", "ctrl+t", "ctrl+w", "alt+Tab", "F5"]) }).strict(),
  z.object({ type: z.literal("scroll"), direction: z.enum(["up", "down"]), amount: z.number().int().min(1).max(10) }).strict(),
  z.object({ type: z.literal("heartbeat") }).strict(),
]);

export type DesktopAction = z.infer<typeof desktopActionSchema>;
export class DesktopRuntimeError extends Error {
  constructor(message: string, public readonly status = 503, public readonly code = "DESKTOP_UNAVAILABLE") {
    super(message);
    this.name = "DesktopRuntimeError";
  }
}
export type DesktopStatus = "not_configured" | "stopped" | "starting" | "running" | "paused" | "expired" | "error";
export type DesktopSession = {
  provider: "e2b";
  status: DesktopStatus;
  sessionId: string | null;
  viewerUrl: string | null;
  startedAt: string | null;
  lastActivityAt: string | null;
  idleTimeoutSeconds: number;
  message: string;
  capabilities: string[];
};
export type DesktopActionResult = {
  type: DesktopAction["type"];
  message: string;
  url?: string;
  title?: string;
  text?: string;
  image?: { mimeType: "image/jpeg"; data: string; width: number; height: number };
  session: DesktopSession;
};
