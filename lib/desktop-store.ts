import type { DesktopStatus } from "./desktop-types";

export type DesktopRecord = {
  agentId: string;
  userEmail: string;
  sessionId: string | null;
  status: Exclude<DesktopStatus, "not_configured">;
  creationKey: string | null;
  startedAt: Date | null;
  lastActivityAt: Date | null;
};
export type DesktopRecordPatch = Partial<Pick<DesktopRecord, "sessionId" | "status" | "creationKey" | "startedAt" | "lastActivityAt">>;
export type DesktopLease = { leaseId: string; record: DesktopRecord };
export type DesktopStore = {
  read(ownerEmail: string, agentId: string): Promise<DesktopRecord | null>;
  acquire(ownerEmail: string, agentId: string): Promise<DesktopLease | null>;
  save(ownerEmail: string, agentId: string, leaseId: string, patch: DesktopRecordPatch): Promise<DesktopRecord>;
  release(ownerEmail: string, agentId: string, leaseId: string): Promise<void>;
};
