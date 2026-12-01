import { defineConfig } from 'drizzle-kit';
import { loadEnvConfig } from '@next/env';

// Match the development app's .env.local / .env precedence.
loadEnvConfig(process.cwd(), true);

const databaseUrl = process.env.DATABASE_URL?.trim();
const needsDatabase = ['studio', 'push', 'pull', 'migrate'].some(command => process.argv.includes(command));
const placeholderUrls = new Set([
  'postgresql://postgres:your_password@localhost:5432/your_database',
  'postgresql://postgres:password@localhost:5432/mydb',
  'postgresql://placeholder-url',
]);
if (needsDatabase && (!databaseUrl || placeholderUrls.has(databaseUrl))) {
  throw new Error('Configure DATABASE_URL in .env.local or your shell, then restart the database command with npm run db:studio or npm run db:push.');
}

export default defineConfig({
  schema: './db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: databaseUrl ? { url: databaseUrl } : undefined,
  tablesFilter: ['!pg_stat_monitor*', '!pg_stat_statements*'],
});
