import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { dropIsAsyncColumn } from '../isAsyncMigration';

type Column = { name: string };

function columnNames(scratch: Database): string[] {
  return (
    scratch.query(`PRAGMA table_info(session);`).all() as unknown as Column[]
  ).map((column) => column.name);
}

describe('dropIsAsyncColumn', () => {
  test('drops is_async when present and keeps existing rows', () => {
    const scratch = new Database(':memory:');
    scratch
      .query(
        `CREATE TABLE session (
          session_id text PRIMARY KEY,
          name text,
          is_async integer not null default 0
        );`,
      )
      .run();
    scratch
      .query(
        `INSERT INTO session (session_id, name, is_async) VALUES ('s1', 'untitled', 0);`,
      )
      .run();

    dropIsAsyncColumn(scratch);

    expect(columnNames(scratch).map((name) => name)).not.toContain(
      'is_async',
    );
    const row = scratch
      .query(`SELECT name FROM session WHERE session_id = 's1';`)
      .get() as { name: string } | null;
    expect(row?.name).toBe('untitled');
    scratch.close();
  });

  test('is a no-op when is_async is absent', () => {
    const scratch = new Database(':memory:');
    scratch
      .query(
        `CREATE TABLE session (session_id text PRIMARY KEY, name text);`,
      )
      .run();

    expect(() => dropIsAsyncColumn(scratch)).not.toThrow();
    expect(columnNames(scratch).map((name) => name)).not.toContain(
      'is_async',
    );
    scratch.close();
  });
});
