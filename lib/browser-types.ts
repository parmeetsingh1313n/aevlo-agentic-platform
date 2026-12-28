import { z } from "zod";

export const BROWSER_PROVIDERS = ["playwright", "steel"] as const;
export const browserProviderSchema = z.enum(BROWSER_PROVIDERS);
export type BrowserProvider = z.infer<typeof browserProviderSchema>;
/** Commands from the live view belong to one specific browser, even on retry. */
export const browserTargetSchema = z.object({
  provider: browserProviderSchema,
  sessionId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9._:-]+$/),
}).strict();
export type BrowserTarget = z.infer<typeof browserTargetSchema>;
export const BROWSER_IDLE_SECONDS = 600;
export const BROWSER_WIDTH = 1280;
export const BROWSER_HEIGHT = 800;

export const browserActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("open_url"), url: z.string().url().max(2048) }).strict(),
  z.object({ type: z.literal("screenshot") }).strict(),
  z.object({ type: z.literal("read_page") }).strict(),
  z.object({ type: z.literal("click"), x: z.number().int().min(0).max(BROWSER_WIDTH - 1), y: z.number().int().min(0).max(BROWSER_HEIGHT - 1) }).strict(),
  z.object({ type: z.literal("type_text"), text: z.string().min(1).max(4000) }).strict(),
  z.object({ type: z.literal("press_key"), key: z.enum(["Return", "Tab", "Escape", "BackSpace", "Delete", "Up", "Down", "Left", "Right", "Home", "End", "Page_Up", "Page_Down", "ctrl+a", "ctrl+c", "ctrl+v", "ctrl+l", "ctrl+t", "ctrl+w", "F5"]) }).strict(),
  z.object({ type: z.literal("scroll"), direction: z.enum(["up", "down"]), amount: z.number().int().min(1).max(10) }).strict(),
  z.object({ type: z.literal("heartbeat") }).strict(),
]);
export type BrowserAction = z.infer<typeof browserActionSchema>;
export type BrowserStatus = "not_configured" | "stopped" | "starting" | "running" | "expired" | "error";
export type BrowserCloseReason = "inactivity" | "timeout" | "closed" | "unknown";
export type BrowserSession = {
  provider: BrowserProvider;
  status: BrowserStatus;
  sessionId: string | null;
  viewerUrl: string | null;
  startedAt: string | null;
  lastActivityAt: string | null;
  /** The terminal occurrence; kept separate from the current active session. */
  closedSessionId?: string;
  closeReason?: BrowserCloseReason;
  idleTimeoutSeconds: number;
  message: string;
  capabilities: string[];
};
export type BrowserActionResult = {
  type: BrowserAction["type"];
  message: string;
  session: BrowserSession;
  url?: string;
  title?: string;
  text?: string;
  links?: { url: string; label: string }[];
  image?: { mimeType: "image/jpeg"; data: string; width: number; height: number };
};
export class BrowserRuntimeError extends Error {
  constructor(message: string, public readonly status = 503, public readonly code = "BROWSER_UNAVAILABLE") {
    super(message);
    this.name = "BrowserRuntimeError";
  }
}
