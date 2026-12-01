import { createDatabase } from '@/db/connection';

const databaseUrl = process.env.DATABASE_URL || 'postgresql://placeholder-url';

export const db = createDatabase(databaseUrl);
export { createDatabase } from '@/db/connection';
export * from '@/db/schema';
