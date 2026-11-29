import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(import.meta.dir, '../../../..');
const dbModule = pathToFileURL(path.join(repoRoot, 'packages/db/src/index.ts')).href;
const temporaryHomes: string[] = [];

function runInFreshProcess(home: string, body: string) {
  const source = `
    import * as database from ${JSON.stringify(dbModule)};
    ${body}
  `;
  const result = Bun.spawnSync({
    cmd: [process.execPath, '-e', source],
    cwd: repoRoot,
    env: { ...process.env, HOME: home, IN_DEV_MODE: 'false' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const output = result.stdout.toString().trim();
  return output ? (JSON.parse(output) as unknown) : undefined;
}

function modes(home: string) {
  const dbDir = path.join(home, '.babypanda', 'db');
  const dbFile = path.join(dbDir, 'db.db');
  return {
    dirMode: statSync(dbDir).mode & 0o777,
    fileMode: statSync(dbFile).mode & 0o777,
  };
}

afterEach(() => {
  for (const home of temporaryHomes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

describe('database file permissions', () => {
  test.skipIf(process.platform === 'win32')(
    'db directory is 0700 and db file is 0600 after startup',
    () => {
      const home = mkdtempSync(path.join(tmpdir(), 'babypanda-perms-'));
      temporaryHomes.push(home);

      runInFreshProcess(
        home,
        `
          await database.runMigrations();
          database.closeDatabase();
        `,
      );

      expect(modes(home)).toEqual({ dirMode: 0o700, fileMode: 0o600 });
    },
  );

  test.skipIf(process.platform === 'win32')(
    'loosened permissions are re-tightened on the next startup',
    () => {
      const home = mkdtempSync(path.join(tmpdir(), 'babypanda-perms-'));
      temporaryHomes.push(home);

      runInFreshProcess(
        home,
        `
          await database.runMigrations();
          database.closeDatabase();
        `,
      );

      const dbDir = path.join(home, '.babypanda', 'db');
      chmodSync(dbDir, 0o755);
      chmodSync(path.join(dbDir, 'db.db'), 0o644);

      runInFreshProcess(home, `database.closeDatabase();`);

      expect(modes(home)).toEqual({ dirMode: 0o700, fileMode: 0o600 });
    },
  );
});
