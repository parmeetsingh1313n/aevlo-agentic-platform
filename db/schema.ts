import { sql } from "drizzle-orm";
import { boolean, foreignKey, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import type { RoutineBrowser, RoutineSchedule } from "@/lib/agent-routine";
import type { RoutineFields } from "@/lib/agent-routines-validation";
import type { ChatMessage } from "@/lib/agent-chat-validation";
import type { SavedChatMessage } from "@/lib/agent-chat-history";
import type { AgentReply } from "@/lib/agent-response";
import type { AgentContinuation } from "@/lib/agent-continuation-client";
import type { RoutineBrowserCheckpoint } from "@/lib/routine-browser-checkpoint";
import type { AgentMemoryData } from "@/lib/agent-memory-profile";
import type { RoutineRunDetails } from "@/lib/routine-run-details";
import type { MonitorConfig, MonitorSnapshot, MonitorCheckSummary } from "@/lib/website-monitor";
import type { BrowserCloseReason, BrowserProvider } from "@/lib/browser-types";
import type { KnowledgeDocumentMetadata, KnowledgeChunkMetadata } from "@/lib/knowledge-ingestion";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  name: text("name"),
  email: text("email").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  credits: integer("credits").default(5).notNull(),
});

export const agentConfig = pgTable("agentConfig", {
  id: serial("id").primaryKey(),
  agentId: varchar("agentId", { length: 36 }).notNull().unique(),
  name: varchar("name", { length: 80 }).notNull(),
  description: text("description"),
  agentImage: text("agentImage").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  userEmail: text("userEmail").notNull().references(() => users.email),
  tools: jsonb("tools").$type<string[]>().default([]).notNull(),
  composioSessionId: text("composioSessionId"),
}, (table) => [uniqueIndex("agent_config_agent_owner_unique").on(table.agentId, table.userEmail)]);

export const tools = pgTable("tools", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 80 }).notNull(),
  slug: varchar("slug", { length: 80 }).notNull().unique(),
  description: text("description").notNull(),
  category: varchar("category", { length: 80 }).notNull(),
  isActive: boolean("isActive").default(true).notNull(),
});

export const steelLogins = pgTable("steelLogins", {
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  origin: text("origin").notNull(),
  ciphertext: text("ciphertext").notNull(),
}, table => [
  primaryKey({ name: "steelLogins_pkey", columns: [table.agentId, table.userEmail, table.origin] }),
  foreignKey({ name: "steel_logins_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade"),
]);

// Routine CRUD stores reviewed proposals and next-run previews. Background
// execution is configured separately; saving never executes the routine.
export const routines = pgTable("routines", {
  id: serial("id").primaryKey(),
  routineId: varchar("routineId", { length: 36 }).notNull().unique(),
  mode: varchar("mode", { length: 16 }).$type<"routine" | "monitor">().default("routine").notNull(),
  agentId: varchar("agentId", { length: 36 }).notNull().references(() => agentConfig.agentId),
  userEmail: text("userEmail").notNull().references(() => users.email),
  name: varchar("name", { length: 120 }).notNull(),
  goal: text("goal").notNull(),
  instructions: text("instructions").notNull(),
  schedule: jsonb("schedule").$type<RoutineSchedule>().notNull(),
  tools: jsonb("tools").$type<string[]>().default([]).notNull(),
  isActive: boolean("isActive").default(false).notNull(),
  nextRunAt: timestamp("nextRunAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  browser: jsonb("browser").$type<RoutineBrowser>(),
  loginCiphertext: text("loginCiphertext"),
}, (table) => [
  index("routines_owner_agent_idx").on(table.userEmail, table.agentId),
  index("routines_agent_idx").on(table.agentId),
  index("routines_active_next_run_idx").on(table.isActive, table.nextRunAt),
]);

// Each reviewed scheduled occurrence is also a durable publication outbox.
// The routine ID intentionally has no FK so deleting a definition preserves
// its execution receipt. Deleting its owner/agent removes private receipts.
export const routineRuns = pgTable("routineRuns", {
  runId: varchar("runId", { length: 36 }).primaryKey(),
  routineId: varchar("routineId", { length: 36 }).notNull(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  scheduledFor: timestamp("scheduledFor", { withTimezone: true }).notNull(),
  trigger: varchar("trigger", { length: 16 }).$type<"scheduled" | "manual">().default("scheduled").notNull(),
  schedule: jsonb("schedule").$type<RoutineSchedule>().notNull(),
  status: varchar("status", { length: 16 }).$type<"queued" | "running" | "succeeded" | "blocked" | "failed" | "cancelled" | "uncertain">().default("queued").notNull(),
  definition: jsonb("definition").$type<RoutineFields>(),
  response: text("response"),
  error: text("error"),
  code: varchar("code", { length: 64 }),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  startedAt: timestamp("startedAt", { withTimezone: true }),
  actionStartedAt: timestamp("actionStartedAt", { withTimezone: true }),
  executionId: varchar("executionId", { length: 36 }),
  executionLeaseExpiresAt: timestamp("executionLeaseExpiresAt", { withTimezone: true }),
  browserCheckpoint: jsonb("browserCheckpoint").$type<RoutineBrowserCheckpoint>(),
  details: jsonb("details").$type<RoutineRunDetails>(),
  cancelRequested: boolean("cancelRequested").default(false).notNull(),
  finishedAt: timestamp("finishedAt", { withTimezone: true }),
}, (table) => [
  uniqueIndex("routine_runs_occurrence_unique").on(table.routineId, table.scheduledFor).where(sql`${table.trigger} = 'scheduled'`),
  index("routine_runs_status_created_idx").on(table.status, table.createdAt),
  index("routine_runs_owner_agent_idx").on(table.userEmail, table.agentId, table.createdAt),
  index("routine_runs_routine_idx").on(table.routineId),
  foreignKey({ name: "routine_runs_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

// Short-lived immediate tasks waiting for account access. Taking a receipt
// deletes its context atomically; this is not conversation or job storage.
export const agentContinuations = pgTable("agentContinuations", {
  id: varchar("id", { length: 36 }).primaryKey(),
  agentId: varchar("agentId", { length: 36 }).notNull().references(() => agentConfig.agentId),
  userEmail: text("userEmail").notNull().references(() => users.email),
  messages: jsonb("messages").$type<ChatMessage[]>().notNull(),
  requiredTools: jsonb("requiredTools").$type<string[]>().notNull(),
  timezone: varchar("timezone", { length: 80 }).notNull(),
  expiresAt: timestamp("expiresAt", { withTimezone: true }).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("agent_continuations_owner_agent_unique").on(table.userEmail, table.agentId),
]);

// The active conversation is bounded. Archive entries carry no execution authority.
export const agentChatHistory = pgTable("agentChatHistory", {
  agentId: varchar("agentId", { length: 36 }).primaryKey(),
  userEmail: text("userEmail").notNull(),
  revision: varchar("revision", { length: 36 }).notNull(),
  messages: jsonb("messages").$type<SavedChatMessage[]>().default([]).notNull(),
  pendingRequestId: varchar("pendingRequestId", { length: 36 }),
  pendingStartedAt: timestamp("pendingStartedAt", { withTimezone: true }),
  lastRequestId: varchar("lastRequestId", { length: 36 }),
  lastReply: jsonb("lastReply").$type<AgentReply>(),
  lastReplyAt: timestamp("lastReplyAt", { withTimezone: true }),
  editRoutineId: varchar("editRoutineId", { length: 36 }),
  waitingForTools: jsonb("waitingForTools").$type<AgentContinuation>(),
  error: text("error").default("").notNull(),
  retryable: boolean("retryable").default(true).notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull(),
  sessionId: varchar("sessionId", { length: 36 }).default(sql`gen_random_uuid()::text`).notNull(),
  memoryHead: integer("memoryHead"),
}, (table) => [
  index("agent_chat_history_updated_idx").on(table.updatedAt),
  foreignKey({ name: "agent_chat_history_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

export const agentChatArchive = pgTable("agentChatArchive", {
  id: serial("id").primaryKey(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  role: text("role").$type<"user" | "assistant">().notNull(),
  content: text("content").notNull(),
  contextEligible: boolean("contextEligible").default(false).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).notNull(),
  runId: varchar("runId", { length: 36 }),
  routineName: text("routineName"),
  sessionId: varchar("sessionId", { length: 36 }),
}, (table) => [
  index("agent_chat_archive_page_idx").on(table.agentId, table.id),
  uniqueIndex("agent_chat_archive_run_idx").on(table.agentId, table.runId),
  index("agent_chat_archive_session_idx").on(table.agentId, table.sessionId, table.id),
  foreignKey({ name: "agent_chat_archive_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

export const agentChatCheckpoints = pgTable("agentChatCheckpoints", {
  id: serial("id").primaryKey(),
  userEmail: text("userEmail").notNull(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  sessionId: varchar("sessionId", { length: 36 }).notNull(),
  requestId: varchar("requestId", { length: 36 }).notNull(),
  throughMessageId: integer("throughMessageId").notNull(),
  parentId: integer("parentId"),
  delta: jsonb("delta").$type<{ role: "user" | "assistant"; content: string }[]>(),
  summary: text("summary"),
  title: text("title"),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("agent_chat_checkpoints_session_idx").on(table.agentId, table.sessionId, table.id),
  uniqueIndex("agent_chat_checkpoints_request_idx").on(table.agentId, table.requestId),
  foreignKey({ name: "agent_chat_checkpoints_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

// A provider profile can outlive many sessions. Keep one bounded, redacted
// account of each occurrence, independent of the reusable browser profile.
export const browserSessionSummaries = pgTable("browserSessionSummaries", {
  id: varchar("id", { length: 36 }).primaryKey(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  provider: varchar("provider", { length: 24 }).$type<BrowserProvider>().notNull(),
  sessionId: varchar("sessionId", { length: 128 }).notNull(),
  startedAt: timestamp("startedAt", { withTimezone: true }),
  closedAt: timestamp("closedAt", { withTimezone: true }),
  closeReason: varchar("closeReason", { length: 24 }).$type<BrowserCloseReason>(),
  summary: text("summary").notNull(),
  archiveId: integer("archiveId"),
  archived: boolean("archived").default(false).notNull(),
}, (table) => [
  uniqueIndex("browser_summary_session_idx").on(table.agentId, table.provider, table.sessionId),
  index("browser_summary_conversation_idx").on(table.agentId, table.archived, table.archiveId),
  foreignKey({ name: "browser_summary_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

// Bounded per-agent collection. One revision covers settings, saved entries
// and the review inbox, so a stale client cannot undo a concurrent removal.
export const agentMemoryProfiles = pgTable("agentMemoryProfiles", {
  agentId: varchar("agentId", { length: 36 }).primaryKey(),
  userEmail: text("userEmail").notNull(),
  revision: integer("revision").default(0).notNull(),
  data: jsonb("data").$type<AgentMemoryData>().notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull(),
}, table => [
  foreignKey({ name: "agent_memory_profiles_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

export const agentChatMemory = pgTable("agentChatMemory", {
  agentId: varchar("agentId", { length: 36 }).primaryKey(),
  userEmail: text("userEmail").notNull(),
  throughId: integer("throughId").notNull(),
  summary: text("summary").notNull(),
}, (table) => [
  foreignKey({ name: "agent_chat_memory_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

// Knowledge is owned by the agent and owner together. Every child row carries
// that composite identity so a document can never be attached across users.
export const agentKnowledgeDocuments = pgTable("agentKnowledgeDocuments", {
  documentId: varchar("documentId", { length: 36 }).primaryKey(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  title: varchar("title", { length: 200 }).notNull(),
  sourceType: varchar("sourceType", { length: 24 }).$type<"text" | "markdown" | "pdf">().notNull(),
  contentHash: varchar("contentHash", { length: 64 }).notNull(),
  status: varchar("status", { length: 16 }).$type<"ready" | "failed" | "deleting">().default("ready").notNull(),
  error: varchar("error", { length: 240 }),
  metadata: jsonb("metadata").$type<KnowledgeDocumentMetadata>().default(sql`'{}'::jsonb`).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull(),
}, table => [
  uniqueIndex("agent_knowledge_documents_identity_idx").on(table.documentId, table.agentId, table.userEmail),
  uniqueIndex("agent_knowledge_documents_hash_idx").on(table.agentId, table.userEmail, table.contentHash),
  index("agent_knowledge_documents_owner_idx").on(table.userEmail, table.agentId, table.updatedAt),
  foreignKey({ name: "agent_knowledge_documents_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

export const agentKnowledgeChunks = pgTable("agentKnowledgeChunks", {
  chunkId: varchar("chunkId", { length: 36 }).primaryKey(),
  documentId: varchar("documentId", { length: 36 }).notNull(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  chunkIndex: integer("chunkIndex").notNull(),
  content: text("content").notNull(),
  contentHash: varchar("contentHash", { length: 64 }).notNull(),
  tokenEstimate: integer("tokenEstimate").notNull(),
  metadata: jsonb("metadata").$type<KnowledgeChunkMetadata>().default(sql`'{}'::jsonb`).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
}, table => [
  uniqueIndex("agent_knowledge_chunks_document_idx").on(table.documentId, table.chunkIndex),
  index("agent_knowledge_chunks_owner_idx").on(table.userEmail, table.agentId, table.createdAt),
  foreignKey({ name: "agent_knowledge_chunks_document_fk", columns: [table.documentId, table.agentId, table.userEmail], foreignColumns: [agentKnowledgeDocuments.documentId, agentKnowledgeDocuments.agentId, agentKnowledgeDocuments.userEmail] }).onDelete("cascade").onUpdate("cascade"),
  foreignKey({ name: "agent_knowledge_chunks_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

export const agentKnowledgeWorkflows = pgTable("agentKnowledgeWorkflows", {
  runId: varchar("runId", { length: 36 }).primaryKey(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  version: varchar("version", { length: 48 }).notNull(),
  status: varchar("status", { length: 24 }).notNull(),
  revision: integer("revision").notNull(),
  scope: varchar("scope", { length: 64 }).notNull(),
  binding: varchar("binding", { length: 64 }).notNull(),
  sources: jsonb("sources").$type<string[]>().notNull(),
  expiresAt: timestamp("expiresAt", { withTimezone: true }).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull(),
}, table => [
  index("knowledge_workflow_expiry_idx").on(table.userEmail, table.agentId, table.expiresAt),
  foreignKey({ name: "knowledge_workflow_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type AgentConfig = typeof agentConfig.$inferSelect;
export type RoutineRecord = typeof routines.$inferSelect;
export type NewRoutineRecord = typeof routines.$inferInsert;
export type RoutineRunRecord = typeof routineRuns.$inferSelect;

// Definitions retain their valid baseline independently of the 30-day log.
export const websiteMonitors = pgTable("websiteMonitors", {
  monitorId: varchar("monitorId", { length: 36 }).primaryKey(),
  routineId: varchar("routineId", { length: 36 }).unique(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  version: varchar("version", { length: 36 }).notNull(),
  config: jsonb("config").$type<MonitorConfig>().notNull(),
  isActive: boolean("isActive").default(false).notNull(),
  nextCheckAt: timestamp("nextCheckAt", { withTimezone: true }),
  baseline: jsonb("baseline").$type<MonitorSnapshot>(),
  previewSnapshot: jsonb("previewSnapshot").$type<MonitorSnapshot>(),
  previewVersion: varchar("previewVersion", { length: 36 }),
  previewedAt: timestamp("previewedAt", { withTimezone: true }),
  reconnectIncidentId: varchar("reconnectIncidentId", { length: 36 }),
  lastCheck: jsonb("lastCheck").$type<MonitorCheckSummary>(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("website_monitors_owner_agent_idx").on(table.userEmail, table.agentId),
  index("website_monitors_active_next_idx").on(table.isActive, table.nextCheckAt),
  foreignKey({ name: "website_monitors_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

export const websiteMonitorChecks = pgTable("websiteMonitorChecks", {
  checkId: varchar("checkId", { length: 36 }).primaryKey(),
  monitorId: varchar("monitorId", { length: 36 }).notNull(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  version: varchar("version", { length: 36 }).notNull(),
  scheduledFor: timestamp("scheduledFor", { withTimezone: true }).notNull(),
  trigger: varchar("trigger", { length: 16 }).$type<"scheduled" | "manual">().default("scheduled").notNull(),
  status: varchar("status", { length: 24 }).$type<"queued" | "running" | "cancelled" | "unchanged" | "changed" | "could-not-check" | "reconnection-required">().default("queued").notNull(),
  executionId: varchar("executionId", { length: 36 }),
  leaseExpiresAt: timestamp("leaseExpiresAt", { withTimezone: true }),
  snapshot: jsonb("snapshot").$type<MonitorSnapshot>(),
  message: text("message"),
  code: varchar("code", { length: 64 }),
  matched: boolean("matched").default(false).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  startedAt: timestamp("startedAt", { withTimezone: true }),
  finishedAt: timestamp("finishedAt", { withTimezone: true }),
}, (table) => [
  uniqueIndex("website_monitor_checks_occurrence_unique").on(table.monitorId, table.version, table.scheduledFor),
  index("website_monitor_checks_status_created_idx").on(table.status, table.createdAt),
  index("website_monitor_checks_owner_idx").on(table.userEmail, table.agentId, table.monitorId, table.createdAt),
  foreignKey({ name: "website_monitor_checks_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

export const websiteMonitorEvents = pgTable("websiteMonitorEvents", {
  eventId: varchar("eventId", { length: 36 }).primaryKey(),
  checkId: varchar("checkId", { length: 36 }).notNull().unique(),
  monitorId: varchar("monitorId", { length: 36 }).notNull(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  version: varchar("version", { length: 36 }).notNull(),
  kind: varchar("kind", { length: 16 }).$type<"matched" | "reconnect">().notNull(),
  message: text("message"),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("website_monitor_events_owner_idx").on(table.userEmail, table.agentId, table.createdAt),
  foreignKey({ name: "website_monitor_events_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

// A committed dispatch intent is never automatically replayed after interruption.
export const websiteMonitorDeliveries = pgTable("websiteMonitorDeliveries", {
  eventId: varchar("eventId", { length: 36 }).primaryKey(),
  monitorId: varchar("monitorId", { length: 36 }).notNull(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  userEmail: text("userEmail").notNull(),
  version: varchar("version", { length: 36 }).notNull(),
  tools: jsonb("tools").$type<string[]>(),
  message: text("message"),
  status: varchar("status", { length: 16 }).$type<"pending" | "dispatched" | "delivered" | "failed" | "uncertain" | "cancelled">().default("pending").notNull(),
  executionId: varchar("executionId", { length: 36 }),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  dispatchedAt: timestamp("dispatchedAt", { withTimezone: true }),
  finishedAt: timestamp("finishedAt", { withTimezone: true }),
  result: text("result"),
}, (table) => [
  index("website_monitor_deliveries_pending_idx").on(table.status, table.createdAt),
  foreignKey({ name: "website_monitor_deliveries_event_fk", columns: [table.eventId], foreignColumns: [websiteMonitorEvents.eventId] }),
  foreignKey({ name: "website_monitor_deliveries_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);
export type WebsiteMonitorRecord = typeof websiteMonitors.$inferSelect;
export type WebsiteMonitorCheckRecord = typeof websiteMonitorChecks.$inferSelect;
export type AgentChatHistoryRecord = typeof agentChatHistory.$inferSelect;

// The opaque cloud identity belongs to the same owner as its agent. Provider
// credentials and stream authentication keys are never persisted here.
export const agentDesktops = pgTable("agentDesktops", {
  agentId: varchar("agentId", { length: 36 }).primaryKey(),
  userEmail: text("userEmail").notNull(),
  sessionId: varchar("sessionId", { length: 128 }),
  status: varchar("status", { length: 24 }).$type<"stopped" | "starting" | "running" | "paused" | "expired" | "error">().default("stopped").notNull(),
  creationKey: varchar("creationKey", { length: 36 }),
  startedAt: timestamp("startedAt", { withTimezone: true }),
  lastActivityAt: timestamp("lastActivityAt", { withTimezone: true }),
  leaseId: varchar("leaseId", { length: 36 }),
  leaseExpiresAt: timestamp("leaseExpiresAt", { withTimezone: true }),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("agent_desktops_owner_idx").on(table.userEmail, table.agentId),
  foreignKey({ name: "agent_desktops_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);
export type AgentDesktopRecord = typeof agentDesktops.$inferSelect;

// Each provider retains a separate browser login profile for the same agent.
export const agentBrowsers = pgTable("agentBrowsers", {
  agentId: varchar("agentId", { length: 36 }).notNull(),
  // Retired provider rows retain provenance; active execution validates separately.
  provider: varchar("provider", { length: 24 }).$type<"playwright" | "steel" | "firecrawl" | "browserbase">().notNull(),
  userEmail: text("userEmail").notNull(),
  profileId: varchar("profileId", { length: 128 }),
  sessionId: varchar("sessionId", { length: 128 }),
  status: varchar("status", { length: 24 }).$type<"stopped" | "starting" | "running" | "expired" | "error">().default("stopped").notNull(),
  creationKey: varchar("creationKey", { length: 36 }),
  startedAt: timestamp("startedAt", { withTimezone: true }),
  lastActivityAt: timestamp("lastActivityAt", { withTimezone: true }),
  leaseId: varchar("leaseId", { length: 36 }),
  leaseExpiresAt: timestamp("leaseExpiresAt", { withTimezone: true }),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull(),
  taskLeaseId: varchar("taskLeaseId", { length: 36 }),
  taskLeaseExpiresAt: timestamp("taskLeaseExpiresAt", { withTimezone: true }),
  closedSessionId: varchar("closedSessionId", { length: 128 }),
  closeReason: varchar("closeReason", { length: 24 }).$type<"inactivity" | "timeout" | "closed" | "unknown">(),
}, (table) => [
  uniqueIndex("agent_browsers_agent_provider_unique").on(table.agentId, table.provider),
  index("agent_browsers_owner_idx").on(table.userEmail, table.agentId),
  foreignKey({ name: "agent_browsers_agent_owner_fk", columns: [table.agentId, table.userEmail], foreignColumns: [agentConfig.agentId, agentConfig.userEmail] }).onDelete("cascade").onUpdate("cascade"),
]);

// Archival Firecrawl storage is retained so future generated migrations cannot
// drop historical provider IDs. Active execution never queries this table.
export const firecrawlBrowserSessions = pgTable("firecrawlBrowserSessions", {
  creationKey: varchar("creationKey", { length: 36 }).primaryKey(),
  userEmail: text("userEmail").notNull(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  ownerKey: varchar("ownerKey", { length: 64 }).notNull(),
  profileId: varchar("profileId", { length: 128 }).notNull(),
  sessionId: varchar("sessionId", { length: 128 }).unique(),
  state: varchar("state", { length: 24 }).$type<"pending" | "running" | "closing" | "closed" | "rejected" | "uncertain">().default("pending").notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expiresAt", { withTimezone: true }),
  lastActivityAt: timestamp("lastActivityAt", { withTimezone: true }),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("firecrawl_browser_sessions_cleanup_idx").on(table.state, table.expiresAt),
  index("firecrawl_browser_sessions_owner_idx").on(table.userEmail, table.agentId),
]);

// Steel IDs have their own durable ownership registry and are never inferred
// from retired Firecrawl profiles. This table survives deleted agents for cleanup.
export const steelBrowserSessions = pgTable("steelBrowserSessions", {
  creationKey: varchar("creationKey", { length: 36 }).primaryKey(),
  userEmail: text("userEmail").notNull(),
  agentId: varchar("agentId", { length: 36 }).notNull(),
  ownerKey: varchar("ownerKey", { length: 64 }).notNull(),
  profileId: varchar("profileId", { length: 128 }),
  sessionId: varchar("sessionId", { length: 128 }).unique(),
  state: varchar("state", { length: 24 }).$type<"pending" | "running" | "closing" | "closed" | "rejected" | "uncertain">().default("pending").notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expiresAt", { withTimezone: true }),
  lastActivityAt: timestamp("lastActivityAt", { withTimezone: true }),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("steel_browser_sessions_cleanup_idx").on(table.state, table.expiresAt),
  index("steel_browser_sessions_owner_idx").on(table.userEmail, table.agentId),
  index("steel_browser_sessions_profile_idx").on(table.profileId, table.updatedAt),
]);

// AES-GCM encrypted transient cookies supplement the owned cloud profile.
// Raw cookie values never enter this schema, chat history or routine definitions.
export const browserSessionCookies = pgTable("browserSessionCookies", {
  ownerKey: varchar("ownerKey", { length: 64 }).notNull(),
  profileId: varchar("profileId", { length: 128 }).notNull(),
  ciphertext: text("ciphertext").notNull(),
  capturedAt: timestamp("capturedAt", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expiresAt", { withTimezone: true }).notNull(),
}, (table) => [
  primaryKey({ name: "browser_session_cookies_owner_profile_pk", columns: [table.ownerKey, table.profileId] }),
  index("browser_session_cookies_expiry_idx").on(table.expiresAt),
]);
