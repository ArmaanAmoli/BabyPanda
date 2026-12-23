import { afterEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInFreshProcess, temporaryHome } from './isolatedDatabase';

const temporaryHomes: { home: string; dispose: () => void }[] = [];

afterEach(() => {
  for (const created of temporaryHomes.splice(0)) {
    created.dispose();
  }
});

const repoRoot = path.resolve(import.meta.dir, '../../../..');
const moduleUrl = (relative: string) => pathToFileURL(path.join(repoRoot, relative)).href;

const MIGRATION_NAME = '20261129133300_session_last_active';
// The cascade migration rebuilds the `session` table and selects every current
// column, including `last_active_at`. It assumes a fully migrated database, so
// it cannot run in this test's setup (which deliberately omits
// `session_last_active` and therefore has no `last_active_at` column yet).
const CASCADE_MIGRATION_NAME = '20261222011317_cascade_for_child_sessions_if_parent_deletes';

interface SessionRow {
  id: string;
  createdAt: number;
  lastActiveAt: number | null;
  messagesCount: number;
  name: string;
}

/** Every session of the temporary database, as the database returns them. */
function readSessions(home: string): SessionRow[] {
  return runInFreshProcess<SessionRow[]>(
    home,
    `
      await database.runMigrations();
      console.log(JSON.stringify(await database.getSessions()));
      database.closeDatabase();
    `,
  );
}

describe('last_active_at', () => {
  test('a session is active from the moment it is created', () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    runInFreshProcess<undefined>(
      home,
      `
        await database.runMigrations();
        await database.createSession();
        database.closeDatabase();
      `,
    );

    const sessions = readSessions(home);
    expect(sessions).toHaveLength(1);
    // The two timestamps are read a millisecond apart, so they are equal to
    // within clock jitter rather than exactly.
    expect(Math.abs(sessions[0]!.lastActiveAt! - sessions[0]!.createdAt)).toBeLessThan(1000);
  });

  test('a database from before the column is backfilled with its creation time', () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    const sessions = runInFreshProcess<SessionRow[]>(
      home,
      `
        const {db} = await import(${JSON.stringify(moduleUrl('packages/db/src/index.db.ts'))});
        const {migrations} = await import(${JSON.stringify(
          moduleUrl('packages/db/src/migrations.ts'),
        )});

        // Every migration except the one under test, so the database is exactly
        // what an older binary left behind: a session table with no
        // last_active_at column.
        for (const migration of migrations) {
          if (migration.name === ${JSON.stringify(MIGRATION_NAME)} || migration.name === ${JSON.stringify(CASCADE_MIGRATION_NAME)}) continue;
          for (const statement of migration.statements) {
            db.run(statement);
          }
        }

        const createdAt = 1700000000000;
        db.$client
          .query(
            'INSERT INTO session (session_id, created_at, project_directory, name) VALUES (?, ?, ?, ?)',
          )
          .run('01OLDSESSION0000000000000000', createdAt, process.cwd(), 'untitled-1');

        const migration = migrations.find(entry => entry.name === ${JSON.stringify(MIGRATION_NAME)});
        if (!migration) throw new Error('migration not found');
        for (const statement of migration.statements) {
          db.run(statement);
        }

        console.log(JSON.stringify(await database.getSessions()));
        database.closeDatabase();
      `,
    );

    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.lastActiveAt).toBe(1700000000000);
  });

  test('opening a session moves its last activity forward and changes nothing else', async () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    const id = runInFreshProcess<{ id: string }>(
      home,
      `
        await database.runMigrations();
        const id = await database.createSession();
        console.log(JSON.stringify({id}));
        database.closeDatabase();
      `,
    ).id;

    const before = readSessions(home)[0]!;
    await new Promise((resolve) => setTimeout(resolve, 5));

    runInFreshProcess<undefined>(
      home,
      `
        await database.runMigrations();
        await database.touchSession(${JSON.stringify(id)});
        database.closeDatabase();
      `,
    );

    const after = readSessions(home)[0]!;
    expect(after.lastActiveAt!).toBeGreaterThan(before.lastActiveAt!);
    expect(after.name).toBe(before.name);
    expect(after.messagesCount).toBe(before.messagesCount);
    expect(after.createdAt).toBe(before.createdAt);
  });

  test('a message moves the last activity of its session forward', async () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    const id = runInFreshProcess<{ id: string }>(
      home,
      `
        await database.runMigrations();
        const id = await database.createSession();
        console.log(JSON.stringify({id}));
        database.closeDatabase();
      `,
    ).id;

    const before = readSessions(home)[0]!;
    await new Promise((resolve) => setTimeout(resolve, 5));

    runInFreshProcess<undefined>(
      home,
      `
        await database.runMigrations();
        await database.createMessage(${JSON.stringify(id)}, 'hello', 'user');
        database.closeDatabase();
      `,
    );

    const after = readSessions(home)[0]!;
    expect(after.lastActiveAt!).toBeGreaterThan(before.lastActiveAt!);
    expect(after.messagesCount).toBe(1);
  });
});
