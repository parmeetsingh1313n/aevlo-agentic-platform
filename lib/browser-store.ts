import type { BrowserProvider, BrowserStatus } from "./browser-types";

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
};
export type BrowserRecordPatch = Partial<Pick<BrowserRecord, "profileId" | "sessionId" | "status" | "creationKey" | "startedAt" | "lastActivityAt">>;
export type BrowserLease = { leaseId: string; record: BrowserRecord };
export type BrowserStore = {
  read(ownerEmail: string, agentId: string, provider: BrowserProvider): Promise<BrowserRecord | null>;
  acquire(ownerEmail: string, agentId: string, provider: BrowserProvider): Promise<BrowserLease | null>;
  save(ownerEmail: string, agentId: string, provider: BrowserProvider, leaseId: string, patch: BrowserRecordPatch): Promise<BrowserRecord>;
  release(ownerEmail: string, agentId: string, provider: BrowserProvider, leaseId: string): Promise<void>;
};
