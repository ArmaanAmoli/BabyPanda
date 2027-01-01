import { afterEach, describe, expect, test } from 'bun:test';
import { runInFreshProcess, temporaryHome } from './isolatedDatabase';

const temporaryHomes: { home: string; dispose: () => void }[] = [];

afterEach(() => {
  for (const created of temporaryHomes.splice(0)) {
    created.dispose();
  }
});

describe('subagent sessions', () => {
  test('createSession persists subagent metadata on the session row', () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    const sessionId = runInFreshProcess<unknown>(
      home,
      `
        await database.runMigrations();
        const parent = await database.createSession();
        const id = await database.createSession(parent, {
          name: 'auth-map',
          purpose: 'Explore',
          provider: 'Nvidia',
          model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
          reasoningEffort: 'low',
        });
        console.log(JSON.stringify({id, parent}));
        database.closeDatabase();
      `,
    ) as unknown as { id: string; parent: string };

    const rows = runInFreshProcess<
      {
        id: string;
        name: string;
        purpose: string | null;
        provider: string | null;
        model: string | null;
        reasoningEffort: string | null;
        parentSessionId: string | null;
      }[]
    >(
      home,
      `
        await database.runMigrations();
        console.log(JSON.stringify(await database.getSession(${JSON.stringify(sessionId.id)})));
        database.closeDatabase();
      `,
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]!).toMatchObject({
      id: sessionId.id,
      name: 'auth-map',
      purpose: 'Explore',
      provider: 'Nvidia',
      model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      reasoningEffort: 'low',
      parentSessionId: sessionId.parent,
    });
  });

  test("getSessionsByParentSessionId returns only that parent's children", () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    const ids = runInFreshProcess<{
      parent: string;
      children: string[];
      otherParent: string;
      main: string;
    }>(
      home,
      `
        await database.runMigrations();
        const parent = await database.createSession();
        process.chdir('/tmp');
        const otherParent = await database.createSession();
        process.chdir(${JSON.stringify(process.cwd())});
        const c1 = await database.createSession(parent, { name: 'one', purpose: 'Explore' });
        await new Promise((resolve) => setTimeout(resolve, 10));
        const c2 = await database.createSession(parent, { name: 'two', purpose: 'Plan' });
        process.chdir('/tmp');
        await database.createSession(otherParent, { name: 'one', purpose: 'General' });
        process.chdir(${JSON.stringify(process.cwd())});
        const main = await database.createSession();
        console.log(JSON.stringify({parent, children: [c1, c2], otherParent, main}));
        database.closeDatabase();
      `,
    );

    const children = runInFreshProcess<
      {
        id: string;
        name: string;
        parentSessionId: string | null;
      }[]
    >(
      home,
      `
        await database.runMigrations();
        console.log(JSON.stringify(await database.getSessionsByParentSessionId(${JSON.stringify(ids.parent)})));
        database.closeDatabase();
      `,
    );

    expect(children.map((row) => row.id)).toEqual(ids.children);
    expect(children.every((row) => row.parentSessionId === ids.parent)).toBe(true);
    expect(children.map((row) => row.name)).toEqual(['one', 'two']);

    // siblings under another parent may reuse the same name
    const others = runInFreshProcess<{ id: string; name: string }[]>(
      home,
      `
        await database.runMigrations();
        console.log(JSON.stringify(await database.getSessionsByParentSessionId(${JSON.stringify(ids.otherParent)})));
        database.closeDatabase();
      `,
    );
    expect(others).toHaveLength(1);
    expect(others[0]!.name).toBe('one');

    // mains have no parent and never show up as children
    const mains = runInFreshProcess<{ id: string }[]>(
      home,
      `
        await database.runMigrations();
        console.log(JSON.stringify(await database.getSessionsByParentSessionId(${JSON.stringify(ids.main)})));
        database.closeDatabase();
      `,
    );
    expect(mains).toHaveLength(0);
  });

  test('the partial unique index rejects duplicate child names under one parent', () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    const result = runInFreshProcess<{ clash: string | null; sibling: string | null }>(
      home,
      `
        await database.runMigrations();
        const parent = await database.createSession();
        await database.createSession(parent, { name: 'auth-map', purpose: 'Explore' });
        let clash: string | null = null;
        try {
          await database.createSession(parent, { name: 'auth-map', purpose: 'Plan' });
        } catch (err) {
          clash = err instanceof Error ? err.message : String(err);
        }
        const otherParent = await database.createSession();
        process.chdir('/tmp');
        const sibling = await database.createSession(otherParent, {
          name: 'auth-map',
          purpose: 'General',
        });
        process.chdir(${JSON.stringify(process.cwd())});
        console.log(JSON.stringify({clash, sibling}));
        database.closeDatabase();
      `,
    ) as { clash: string | null; sibling: string | null };

    expect(result.clash).not.toBeNull();
    expect(result.sibling).toBeDefined();
  });

  test('same-name children of different parents in one directory are allowed', () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    const result = runInFreshProcess<{ first: string; second: string }>(
      home,
      `
        await database.runMigrations();
        const parent = await database.createSession();
        const otherParent = await database.createSession();
        const first = await database.createSession(parent, { name: 'auth-map', purpose: 'Explore' });
        const second = await database.createSession(otherParent, { name: 'auth-map', purpose: 'Plan' });
        console.log(JSON.stringify({first, second}));
        database.closeDatabase();
      `,
    ) as { first: string; second: string };

    expect(result.first).toBeDefined();
    expect(result.second).toBeDefined();
    expect(result.second).not.toBe(result.first);
  });

  test('subAgentNameExists reports taken and free child names per parent', () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    const result = runInFreshProcess<{
      taken: boolean;
      free: boolean;
      main: boolean;
      otherParent: boolean;
    }>(
      home,
      `
        await database.runMigrations();
        const parent = await database.createSession();
        await database.createSession(parent, { name: 'auth-map', purpose: 'Explore' });
        const main = await database.createSession();
        const otherParent = await database.createSession();
        console.log(JSON.stringify({
          taken: await database.subAgentNameExists(parent, 'auth-map'),
          free: await database.subAgentNameExists(parent, 'fresh'),
          main: await database.subAgentNameExists(main, 'auth-map'),
          otherParent: await database.subAgentNameExists(otherParent, 'auth-map'),
        }));
        database.closeDatabase();
      `,
    ) as {
      taken: boolean;
      free: boolean;
      main: boolean;
      otherParent: boolean;
    };

    expect(result.taken).toBe(true);
    expect(result.free).toBe(false);
    expect(result.main).toBe(false);
    expect(result.otherParent).toBe(false);
  });

  test('migration applies to a legacy schema, adds purpose and the partial index', () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    // Seed the schema as it exists right before this migration (all columns
    // except `purpose`, no per-parent index). Earlier migrations replay on
    // top of it; the names migration renumbers the seeded labels, so no
    // duplicate names survive to the dedupe step — the dedupe is a guard for
    // data that predates the names index and can no longer occur naturally.
    runInFreshProcess<void>(
      home,
      `
        const { Database } = await import('bun:sqlite');
        const path = await import('node:path');
        const os = await import('node:os');
        const fs = await import('node:fs');
        const dbFile = path.join(os.homedir(), '.babypanda', 'db', 'db.db');
        fs.mkdirSync(path.dirname(dbFile), { recursive: true });
        const legacy = new Database(dbFile);
        legacy.run("CREATE TABLE session (" +
          "session_id text PRIMARY KEY," +
          "created_at integer NOT NULL," +
          "parent_session_id text," +
          "messages_count integer DEFAULT 0 NOT NULL," +
          "tokens_in_context_window integer DEFAULT 0 NOT NULL," +
          "project_directory text NOT NULL," +
          "last_active_at integer," +
          "name text DEFAULT 'untitled' NOT NULL," +
          "provider text," +
          "model text," +
          "reasoning_effort text," +
          "mcp_servers text" +
          ");");
        legacy.run("INSERT INTO session (session_id, created_at, parent_session_id, project_directory, name) " +
          "VALUES ('dup-1', 100, 'parent', '/tmp/x', 'auth-map')," +
          "('dup-2', 200, 'parent', '/tmp/x', 'auth-map')");
        legacy.close();
        console.log(JSON.stringify('seeded'));
        database.closeDatabase();
      `,
    );

    const result = runInFreshProcess<{
      names: string[];
      hasPurpose: boolean;
      firstCreate: string | null;
      secondCreate: string | null;
    }>(
      home,
      `
        await database.runMigrations();
        const rows = await database.getSessions();
        const children = rows.filter((row) => row.parentSessionId === 'parent');
        let firstCreate: string | null = null;
        try {
          const id = await database.createSession('parent', {
            name: 'auth-map',
            purpose: 'Explore',
          });
          firstCreate = id;
        } catch (err) {
          firstCreate = err instanceof Error ? err.message : String(err);
        }
        let secondCreate: string | null = null;
        try {
          await database.createSession('parent', { name: 'auth-map', purpose: 'Plan' });
        } catch (err) {
          secondCreate = err instanceof Error ? err.message : String(err);
        }
        console.log(JSON.stringify({
          names: children.map((row) => row.name).sort(),
          hasPurpose: rows.length > 0 && 'purpose' in rows[0],
          firstCreate: firstCreate == null ? null : 'ok',
          secondCreate,
        }));
        database.closeDatabase();
      `,
    ) as {
      names: string[];
      hasPurpose: boolean;
      firstCreate: string | null;
      secondCreate: string | null;
    };

    expect(new Set(result.names).size).toBe(result.names.length);
    expect(result.hasPurpose).toBe(true);
    expect(result.firstCreate).toBe('ok');
    // the partial index blocks a fresh duplicate under the same parent
    expect(result.secondCreate).not.toBeNull();
  });

  test('the dedupe SQL renames duplicate child names before the index exists', () => {
    const { home, dispose } = temporaryHome();
    temporaryHomes.push({ home, dispose });

    const result = runInFreshProcess<{
      names: { session_id: string; name: string }[];
      indexCreate: string | null;
    }>(
      home,
      `
        const { Database } = await import('bun:sqlite');
        const scratch = new Database(':memory:');
        scratch.run("CREATE TABLE session (" +
          "session_id text PRIMARY KEY," +
          "created_at integer NOT NULL," +
          "parent_session_id text," +
          "project_directory text NOT NULL," +
          "name text NOT NULL" +
          ");");
        scratch.run("INSERT INTO session (session_id, created_at, parent_session_id, project_directory, name) " +
          "VALUES ('a', 1, 'parent', '/tmp/x', 'auth-map')," +
          "('b', 2, 'parent', '/tmp/x', 'auth-map')," +
          "('c', 3, 'parent', '/tmp/x', 'auth-map')," +
          "('d', 4, NULL, '/tmp/x', 'auth-map')");
        // identical to the dedupe statement in migration 20261227000000
        scratch.run("UPDATE session SET name = name || '-' || rowid " +
          "WHERE rowid IN (" +
          "  SELECT rowid FROM (" +
          "    SELECT rowid," +
          "      ROW_NUMBER() OVER (" +
          "        PARTITION BY parent_session_id, name" +
          "        ORDER BY created_at, session_id" +
          "      ) AS rn" +
          "    FROM session" +
          "    WHERE parent_session_id IS NOT NULL" +
          "  )" +
          "  WHERE rn > 1" +
          ")");
        const names = scratch
          .prepare('SELECT session_id, name FROM session WHERE parent_session_id = ? ORDER BY session_id')
          .all('parent') as { session_id: string; name: string }[];
        scratch.run("CREATE UNIQUE INDEX session_parent_name_unique ON session(parent_session_id, name) WHERE parent_session_id IS NOT NULL");
        let indexCreate: string | null = null;
        try {
          scratch.run("INSERT INTO session (session_id, created_at, parent_session_id, project_directory, name) VALUES ('e', 5, 'parent', '/tmp/x', 'auth-map')");
        } catch (err) {
          indexCreate = err instanceof Error ? err.message : String(err);
        }
        scratch.close();
        console.log(JSON.stringify({ names, indexCreate }));
        database.closeDatabase();
      `,
    ) as { names: { session_id: string; name: string }[]; indexCreate: string | null };

    expect(result.names.map((row) => row.name)).toEqual(['auth-map', 'auth-map-2', 'auth-map-3']);
    expect(result.indexCreate).not.toBeNull();
  });
});
