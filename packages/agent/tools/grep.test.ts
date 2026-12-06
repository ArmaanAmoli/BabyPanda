import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import os from 'os';
import path from 'path';
import { grep, GREP_MAX_OUTPUT_BYTES } from './grep';

// Hermetic fixture: never search the real repository from these tests.
const root = path.join(os.tmpdir(), `babypanda-grep-test-${process.pid}`);
const nested = path.join(root, 'nested');
const ignored = path.join(root, 'node_modules');
const fileA = path.join(root, 'a.txt');
const bigFile = path.join(root, 'big.txt');
const mixedFile = path.join(root, 'mixed.txt');

beforeAll(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(nested, { recursive: true });
  mkdirSync(ignored, { recursive: true });
  writeFileSync(fileA, 'alpha\nBETA\ngamma\n');
  writeFileSync(path.join(nested, 'b.txt'), 'delta alpha\nnothing\n');
  writeFileSync(path.join(ignored, 'c.txt'), 'alpha inside node_modules\n');
  writeFileSync(path.join(root, 'dash.txt'), '-foo bar\nfoo bar\n');
  writeFileSync(mixedFile, 'a.c\na-c\naXc\n');
  writeFileSync(
    bigFile,
    Array.from({ length: 300 }, (_, i) => `padtarget ${'x'.repeat(400)} ${i}`).join('\n') + '\n',
  );
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('grep tool', () => {
  test('searches a directory recursively and reports line numbers', async () => {
    const result = await grep({ pattern: 'alpha', path: root });

    expect(result.exitCode).toBe(0);
    // node_modules is no longer hard-excluded (plain directory, no .gitignore)
    expect(result.matches).toBe(3);
    expect(result.truncated).toBeFalse();
    expect(result.stdout).toContain('a.txt:1:alpha');
    expect(result.stdout).toContain('nested/b.txt:1:delta alpha');
    expect(result.stdout).toContain('c.txt:1:alpha inside node_modules');
  });

  test('searches a single file', async () => {
    const result = await grep({ pattern: 'gamma', path: fileA });

    expect(result.exitCode).toBe(0);
    expect(result.matches).toBe(1);
    expect(result.stdout).toContain('a.txt:3:gamma');
  });

  test('defaults to the current working directory when no path is given', async () => {
    const previous = process.cwd();
    process.chdir(root);
    try {
      const result = await grep({ pattern: 'alpha' });
      expect(result.exitCode).toBe(0);
      expect(result.matches).toBe(3);
    } finally {
      process.chdir(previous);
    }
  });

  test('treats the pattern as a regex by default', async () => {
    const result = await grep({ pattern: 'a.c', path: mixedFile });

    // regex `a.c` matches "a.c", "a-c" and "aXc"
    expect(result.matches).toBe(3);
  });

  test('literal: true matches the pattern byte-for-byte', async () => {
    const result = await grep({ pattern: 'a.c', path: mixedFile, literal: true });

    expect(result.matches).toBe(1);
    expect(result.stdout).toContain('a.c');
    expect(result.stdout).not.toContain('a-c');
  });

  test('caseSensitive defaults to true and can be relaxed', async () => {
    const sensitive = await grep({ pattern: 'beta', path: root });
    expect(sensitive.matches).toBe(0);
    expect(sensitive.exitCode).toBe(1);

    const insensitive = await grep({ pattern: 'beta', path: root, caseSensitive: false });
    expect(insensitive.matches).toBe(1);
    expect(insensitive.stdout).toContain('BETA');
  });

  test('include filters files by glob', async () => {
    writeFileSync(path.join(root, 'inc.ts'), 'includetarget ts\n');
    writeFileSync(path.join(root, 'inc.txt'), 'includetarget txt\n');

    const result = await grep({ pattern: 'includetarget', path: root, include: '*.ts' });

    expect(result.matches).toBe(1);
    expect(result.stdout).toContain('inc.ts:1:');
    expect(result.stdout).not.toContain('inc.txt');
  });

  test('searches node_modules in plain directories (ripgrep ignore rules apply)', async () => {
    // The fixture root is not a git repository, so node_modules is not
    // ignored automatically. Mirrors opencode: no hardcoded directory list.
    const fromRoot = await grep({ pattern: 'alpha', path: root });
    expect(fromRoot.stdout).toContain('node_modules/c.txt');

    const fromInside = await grep({ pattern: 'alpha', path: ignored });
    expect(fromInside.exitCode).toBe(0);
    expect(fromInside.matches).toBe(1);
    expect(fromInside.stdout).toContain('c.txt:1:alpha inside node_modules');
  });

  test('respects .gitignore inside a git repository', async () => {
    const repo = path.join(root, 'repo');
    mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(path.join(repo, '.git'));
    writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
    writeFileSync(path.join(repo, 'visible.txt'), 'markerfile-aa\n');
    writeFileSync(path.join(repo, 'node_modules', 'pkg', 'hidden.txt'), 'markerfile-bb\n');

    const result = await grep({ pattern: 'markerfile', path: repo });

    expect(result.stdout).toContain('visible.txt');
    expect(result.stdout).not.toContain('hidden.txt');
  });

  test('treats "no matches" as exit code 1, not an error', async () => {
    const result = await grep({ pattern: 'definitely-not-present', path: root });

    expect(result.exitCode).toBe(1);
    expect(result.matches).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.truncated).toBeFalse();
  });

  test('reports a bad pattern as exit code 2 with stderr', async () => {
    const result = await grep({ pattern: '[', path: root });

    expect(result.exitCode).toBe(2);
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(result.truncated).toBeFalse();
  });

  test('does not read a pattern starting with a dash as an option', async () => {
    const result = await grep({ pattern: '^-foo', path: root });

    expect(result.exitCode).toBe(0);
    expect(result.matches).toBe(1);
    expect(result.stdout).toContain('dash.txt:1:-foo bar');
  });

  test('rejects an empty pattern', async () => {
    await expect(grep({ pattern: '', path: root })).rejects.toThrow(/pattern/i);
  });

  test('throws for a missing path', async () => {
    await expect(grep({ pattern: 'x', path: path.join(root, 'nope') })).rejects.toThrow(
      /not found/i,
    );
  });

  test('respects the limit and flags the result as truncated', async () => {
    const big = await grep({ pattern: 'padtarget', path: bigFile, limit: 25 });
    expect(big.matches).toBe(25);
    expect(big.truncated).toBeTrue();
    expect(big.stdout).toContain('limit of 25');
  });

  test('spilling sweeps spill files older than 24 h but keeps fresh and foreign files', async () => {
    const dir = path.join(os.tmpdir(), 'babypanda', 'tool');
    mkdirSync(dir, { recursive: true });
    const twoDaysAgo = (Date.now() - 48 * 3600 * 1000) / 1000;

    const stale = path.join(dir, 'grep-1000000000000-aaaaaa.txt');
    const fresh = path.join(dir, `grep-${Date.now()}-bbbbbb.txt`);
    const foreign = path.join(dir, 'keep-me.txt');
    writeFileSync(stale, 'old\n');
    writeFileSync(fresh, 'new\n');
    writeFileSync(foreign, 'keep\n');
    utimesSync(stale, twoDaysAgo, twoDaysAgo);
    utimesSync(foreign, twoDaysAgo, twoDaysAgo); // old but not a spill file name

    const result = await grep({ pattern: 'padtarget', path: bigFile, limit: 100_000 });

    expect(result.outputFile).toBeDefined();
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(foreign)).toBe(true);

    rmSync(fresh, { force: true });
    rmSync(foreign, { force: true });
    rmSync(result.outputFile!, { force: true });
  });

  test('caps output at 50 KB and spills the full output to a temp file', async () => {
    const result = await grep({ pattern: 'padtarget', path: bigFile, limit: 100_000 });

    expect(result.truncated).toBeTrue();
    expect(result.outputFile).toBeDefined();
    // What the model sees stays around 50 KB (plus the trailing notices).
    expect(Buffer.byteLength(result.stdout, 'utf8')).toBeLessThan(GREP_MAX_OUTPUT_BYTES + 2048);
    expect(result.stdout).toContain('50 KB');
    expect(result.stdout).toContain(result.outputFile!);

    // The spill file holds everything, including lines not shown to the model.
    const spill = readFileSync(result.outputFile!, 'utf8');
    const spillLines = spill.trimEnd().split('\n');
    expect(spillLines.length).toBe(300);
    expect(statSync(result.outputFile!).size).toBeGreaterThan(GREP_MAX_OUTPUT_BYTES);

    // The visible slice is a strict prefix of the full output.
    const firstLine = result.stdout.split('\n')[0] ?? '';
    expect(spill).toContain(firstLine);

    rmSync(result.outputFile!, { force: true });
  });
});
