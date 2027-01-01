import { Database } from 'bun:sqlite';

/**
 * Drops the orphan `is_async` column from `session` when it exists.
 *
 * The column was added to the user's real DB (~/.babypanda/db/db.db) by an
 * out-of-band migration and exists in no artifact: not `schema.ts`, not the
 * drizzle snapshot, not any tracked migration. SQLite has no
 * `ALTER TABLE ... DROP COLUMN IF EXISTS`, so this `run()` callback checks
 * `PRAGMA table_info(session)` first and only drops the column when present.
 * Fresh DBs (which never modeled `is_async`) take the no-op path and stay
 * clean; the real DB is healed at next CLI startup. It is recorded in
 * `babypanda_migrations` like any migration, so it runs exactly once.
 */
export function dropIsAsyncColumn(client: Database): void {
  const columns = client.query(`PRAGMA table_info(session);`).all() as Array<{
    name: string;
  }>;

  const hasIsAsync = columns.some((column) => column.name === 'is_async');
  if (hasIsAsync) {
    client.query(`ALTER TABLE session DROP COLUMN is_async;`).run();
  }
}
