import type { BrowserCloseReason, BrowserProvider, BrowserStatus } from "./browser-types";

export type BrowserRecord = {
  agentId: string;
  userEmail: string;
  provider: BrowserProvider;
  profileId: string | null;
  sessionId: string | null;
  status: Exclude<BrowserStatus, "not_configured">;
  creationKey: string | null;
  startedAt: Date | null;
  lastActivityAt: Date | null;
  closedSessionId?: string | null;
  closeReason?: BrowserCloseReason | null;
};
export type BrowserRecordPatch = Partial<Pick<BrowserRecord, "profileId" | "sessionId" | "status" | "creationKey" | "startedAt" | "lastActivityAt" | "closedSessionId" | "closeReason">>;
export type BrowserLease = { leaseId: string; record: BrowserRecord };
export type BrowserStore = {
  read(ownerEmail: string, agentId: string, provider: BrowserProvider): Promise<BrowserRecord | null>;
  /** False means an action or task still owns the occurrence. */
  observeClosed?(email: string, agentId: string, provider: BrowserProvider, sessionId: string): Promise<boolean>;
  acquire(ownerEmail: string, agentId: string, provider: BrowserProvider): Promise<BrowserLease | null>;
  save(ownerEmail: string, agentId: string, provider: BrowserProvider, leaseId: string, patch: BrowserRecordPatch): Promise<BrowserRecord>;
  renew(ownerEmail: string, agentId: string, provider: BrowserProvider, leaseId: string): Promise<void>;
  release(ownerEmail: string, agentId: string, provider: BrowserProvider, leaseId: string): Promise<void>;
};

export type SteelBrowserRecord = {
  creationKey: string;
  userEmail: string;
  agentId: string;
  ownerKey: string;
  profileId: string | null;
  sessionId: string | null;
  state: "pending" | "running" | "closing" | "closed" | "rejected" | "uncertain";
  createdAt: Date;
  expiresAt: Date | null;
  lastActivityAt: Date | null;
  updatedAt: Date;
};
export type SteelBrowserRegistry = {
  begin(record: SteelBrowserRecord): Promise<SteelBrowserRecord>;
  byCreation(creationKey: string): Promise<SteelBrowserRecord | null>;
  bySession(sessionId: string): Promise<SteelBrowserRecord | null>;
  /** Nonterminal writers take precedence, then newest durable ownership record. */
  byProfile(profileId: string): Promise<SteelBrowserRecord | null>;
  update(creationKey: string, patch: Partial<Pick<SteelBrowserRecord, "profileId" | "sessionId" | "state" | "expiresAt" | "lastActivityAt" | "updatedAt">>): Promise<SteelBrowserRecord>;
  pendingCleanup(now: Date, limit: number): Promise<SteelBrowserCleanupRecord[]>;
};
export type SteelBrowserCleanupRecord = SteelBrowserRecord & { orphaned?: boolean };
