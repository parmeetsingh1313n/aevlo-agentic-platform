import { readFile } from 'node:fs/promises';
import postgres from 'postgres';
import nextEnv from '@next/env';

nextEnv.loadEnvConfig(process.cwd(), true);
const url = process.env.DATABASE_URL?.trim();
if (!url || /placeholder|your_password|your_database/.test(url)) throw new Error('Configure the project DATABASE_URL before applying browser storage.');
const client = postgres(url, { prepare: false, max: 1 });
const source = await readFile(new URL('../drizzle/0006_normal_mercury.sql', import.meta.url), 'utf8');
const statements = source.split('--> statement-breakpoint').map(statement => statement.trim()).filter(Boolean);
for (const statement of statements) {
  if (!/^(?:CREATE TABLE "agentBrowsers"|ALTER TABLE "agentBrowsers"|CREATE (?:UNIQUE )?INDEX "agent_browsers_)/.test(statement)) throw new Error('The browser migration contains an unexpected operation.');
}
try {
  await client.begin(async transaction => {
    const [exists] = await transaction`SELECT to_regclass('public."agentBrowsers"') AS name`;
    if (!exists.name) for (const statement of statements) await transaction.unsafe(statement);
    const columns = await transaction`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='agentBrowsers' ORDER BY ordinal_position`;
    const expected = ['agentId','provider','userEmail','profileId','sessionId','status','creationKey','startedAt','lastActivityAt','leaseId','leaseExpiresAt','updatedAt'];
    const names = columns.map(column => column.column_name);
    const appended = names.slice(expected.length);
    if (JSON.stringify(names.slice(0, expected.length)) !== JSON.stringify(expected) || appended.length > 4 ||
      appended.some(name => !['taskLeaseId','taskLeaseExpiresAt','closedSessionId','closeReason'].includes(name))) throw new Error('Existing browser storage differs from the migration. No schema changes were committed.');
    const constraints = await transaction`SELECT conname FROM pg_constraint WHERE conrelid='public."agentBrowsers"'::regclass`;
    if (!constraints.some(constraint => constraint.conname === 'agent_browsers_agent_owner_fk')) throw new Error('Browser storage is missing its agent-owner foreign key.');
    const indexes = await transaction`SELECT indexname FROM pg_indexes WHERE schemaname='public' AND tablename='agentBrowsers'`;
    if (!['agent_browsers_agent_provider_unique','agent_browsers_owner_idx'].every(name => indexes.some(index => index.indexname === name))) throw new Error('Browser storage is missing its required indexes.');
    console.log(exists.name ? 'Browser storage already exists and matches the required ownership/session structure.' : 'Applied browser storage with its ownership foreign key and provider indexes.');
  });
} finally { await client.end(); }
