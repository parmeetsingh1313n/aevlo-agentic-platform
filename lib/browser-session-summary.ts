import type { BrowserCloseReason, BrowserProvider } from "./browser-types";

export type BrowserSessionSummary = {
  id: string;
  sessionId: string;
  provider: BrowserProvider;
  browserName: "Local Playwright" | "Cloud Steel";
  summary: string;
  startedAt: string | null;
  closedAt: string;
  closeReason: BrowserCloseReason;
};

export const browserNames = { playwright: "Local Playwright", steel: "Cloud Steel" } as const;
