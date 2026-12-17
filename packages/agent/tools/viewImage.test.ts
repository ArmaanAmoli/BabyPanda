import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { assertImageWithinLimits, imagePathToURL } from './viewImage';

/** 1x1 transparent PNG, 70 bytes — small enough to stay under every cap. */
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Hermetic fixture: never read a real repository file from these tests.
const root = mkdtempSync(path.join(os.tmpdir(), 'babypanda-view-image-'));
const imagePath = path.join(root, 'tiny.png');

beforeAll(() => {
  writeFileSync(imagePath, Buffer.from(TINY_PNG_BASE64, 'base64'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('imagePathToURL', () => {
  test('a small image still succeeds', async () => {
    const dataUrl = await imagePathToURL(imagePath);
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  test('a data URL larger than the injected budget is refused with its size and the limit', async () => {
    // The data URL of the tiny PNG is ~118 bytes, so a 10-byte wire budget
    // cannot hold it.
    const error = await imagePathToURL(imagePath, 10).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('too large to send');
    expect(message).toContain(imagePath);
    expect(message).toContain('10 bytes');
    expect(message).toContain('the limit is');
  });

  test('the injected budget sizes the guard only, not the 20 MB raw cap', async () => {
    const dataUrl = await imagePathToURL(imagePath, 1024);
    expect(dataUrl.length).toBeLessThanOrEqual(1024);
  });
});

describe('assertImageWithinLimits', () => {
  test('a data URL inside the budget passes', () => {
    expect(() =>
      assertImageWithinLimits('data:image/png;base64,AAA=', 'ok.png', 1024),
    ).not.toThrow();
  });

  test('a data URL past the budget is refused with its size and the limit', () => {
    const error = (() => {
      try {
        assertImageWithinLimits('x'.repeat(200), 'big.png', 100);
        return null;
      } catch (e: unknown) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('too large to send');
    expect(message).toContain('big.png');
    expect(message).toContain('200 base64 data URL bytes');
    expect(message).toContain('the limit is 100 bytes');
  });
});
