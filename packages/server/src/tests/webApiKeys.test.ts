import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(import.meta.dir, '../../../..');
const serverModule = pathToFileURL(path.join(repoRoot, 'packages/server/src/index.ts')).href;
const dbModule = pathToFileURL(path.join(repoRoot, 'packages/db/src/index.ts')).href;
const temporaryHomes: string[] = [];

function runInFreshProcess(home: string, body: string) {
  const source = `
    import app from ${JSON.stringify(serverModule)};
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

afterEach(() => {
  for (const home of temporaryHomes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

describe('GET /web-api-keys', () => {
  test('returns only a boolean hasKey and never the raw key', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'babypanda-webkeys-'));
    temporaryHomes.push(home);

    const result = runInFreshProcess(
      home,
      `
        await database.runMigrations();
        await database.addProvider({provider: 'exa', endpoint: 'https://api.exa.ai', key: 'super-secret-exa-key', type: 'web'});
        const res = await app.fetch(new Request('http://localhost/web-api-keys'));
        const body = await res.text();
        console.log(JSON.stringify({ status: res.status, body, parsed: JSON.parse(body) }));
        database.closeDatabase();
      `,
    ) as {
      status: number;
      body: string;
      parsed: { provider: string; endpoint: string; hasKey: unknown }[];
    };

    expect(result.status).toBe(200);
    expect(result.parsed).toEqual([
      { provider: 'exa', endpoint: 'https://api.exa.ai', hasKey: true },
    ]);
    expect(typeof result.parsed[0]!.hasKey).toBe('boolean');
    expect(result.body).not.toContain('super-secret-exa-key');
  });

  test('returns an empty list when no web key is stored', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'babypanda-webkeys-'));
    temporaryHomes.push(home);

    const result = runInFreshProcess(
      home,
      `
        await database.runMigrations();
        const res = await app.fetch(new Request('http://localhost/web-api-keys'));
        console.log(JSON.stringify({ status: res.status, parsed: await res.json() }));
        database.closeDatabase();
      `,
    ) as { status: number; parsed: unknown[] };

    expect(result.status).toBe(200);
    expect(result.parsed).toEqual([]);
  });
});
