import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInFreshProcess } from './isolatedDatabase';

/**
 * A single throwaway HOME shared by both tests, so the `babypanda_migrations`
 * record written by the first test persists into the second one — proving
 * the migration is tracked and skipped across processes, just like the SQL
 * schema migrations.
 */
let home: string;
beforeAll(() => {
  home = mkdtempSync(path.join(tmpdir(), 'babypanda-db-'));
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const LEGACY_CONTENT = JSON.stringify({
  role: 'user',
  isToolResult: true,
  content: [
    { type: 'text', text: '[view_image] /tmp/legacy.png' },
    {
      type: 'image',
      image:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9ugAAAABJRU5ErkJggg==',
    },
  ],
});

let migratedSessionId: string | null = null;

describe('image data URL -> blob migration', () => {
  test('migrates stored images to blob hashes, renames isToolResult, and is idempotent', () => {
    const result = runInFreshProcess(
      home,
      `
        import path from 'node:path';
        import os from 'node:os';
        import { existsSync } from 'fs';
        await database.runMigrations();
        const sessionId = await database.createSession();
        await database.createMessage(sessionId, ${JSON.stringify(LEGACY_CONTENT)}, 'user');
        await database.createMessage(sessionId, 'plain text message', 'user');
        await database.migrateImageDataUrlsToBlobs();
        const before = (await database.getMessages(sessionId))[0]!.content;
        await database.migrateImageDataUrlsToBlobs();
        const after = (await database.getMessages(sessionId))[0]!.content;
        const plain = (await database.getMessages(sessionId))[1]!.content;
        const record = JSON.parse(before);
        const image = record.content.find((part: { type: string; hash?: string; image?: string }) => part.type === 'image');
        const blobStore = path.join(os.homedir(), '.babypanda', '.local', 'blob-store');
        console.log(JSON.stringify({
          sessionId,
          before,
          after,
          plain,
          hash: image?.hash,
          hasImageUrl: typeof image?.image === 'string',
          isInjected: record.isInjected,
          isToolResult: record.isToolResult,
          blobExists: typeof image?.hash === 'string' && existsSync(path.join(blobStore, image.hash)),
        }));
        database.closeDatabase();
      `,
    ) as {
      sessionId: string;
      before: string;
      after: string;
      plain: string;
      hash: string | undefined;
      hasImageUrl: boolean;
      isInjected: boolean;
      isToolResult: boolean;
      blobExists: boolean;
    };

    migratedSessionId = result.sessionId;

    expect(result.before).toBe(result.after); // second run is a no-op
    expect(result.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.hasImageUrl).toBe(false);
    expect(result.isInjected).toBe(true);
    expect(result.isToolResult).toBeUndefined(); // key removed, not just false
    expect(result.blobExists).toBe(true);
    expect(result.plain).toBe('plain text message'); // untouched rows are left alone

    const migrated = JSON.parse(result.before);
    expect(migrated.content).toEqual([
      { type: 'text', text: '[view_image] /tmp/legacy.png' },
      { type: 'image', hash: result.hash },
    ]);
  });

  test('runMigrations skips the recorded migration across restarts', () => {
    expect(migratedSessionId).not.toBeNull();

    const result = runInFreshProcess(
      home,
      `
        import path from 'node:path';
        import os from 'node:os';
        import { existsSync } from 'fs';
        await database.runMigrations();
        const sessionId = await database.createSession();
        // A legacy row written after the migration was already recorded:
        // runMigrations must not touch it (tracking prevents re-running).
        await database.createMessage(sessionId, ${JSON.stringify(LEGACY_CONTENT)}, 'user');
        const untouched = (await database.getMessages(sessionId))[0]!.content;
        const row = (await database.getMessages(${JSON.stringify(migratedSessionId)}))[0]!;
        const record = JSON.parse(row.content);
        const image = record.content.find((part: { type: string; hash?: string; image?: string }) => part.type === 'image');
        const blobStore = path.join(os.homedir(), '.babypanda', '.local', 'blob-store');
        console.log(JSON.stringify({
          untouched,
          previouslyMigratedHash: image?.hash,
          previouslyMigratedStillHasImageUrl: typeof image?.image === 'string',
          blobStillExists: typeof image?.hash === 'string' && existsSync(path.join(blobStore, image.hash)),
        }));
        database.closeDatabase();
      `,
    ) as {
      untouched: string;
      previouslyMigratedHash: string | undefined;
      previouslyMigratedStillHasImageUrl: boolean;
      blobStillExists: boolean;
    };

    // The row migrated in the first test is still migrated: the skipped
    // migration neither re-processed nor corrupted it.
    expect(result.previouslyMigratedHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.previouslyMigratedStillHasImageUrl).toBe(false);
    expect(result.blobStillExists).toBe(true);

    // The row inserted after tracking was never migrated by runMigrations.
    expect(result.untouched).toContain('isToolResult');
    expect(result.untouched).toContain('data:image/png;base64,');
  });

  test('non-user rows are not processed by the migration', () => {
    const ASSISTANT_LEGACY_CONTENT = JSON.stringify({
      role: 'assistant',
      content: [
        {
          type: 'image',
          image:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9ugAAAABJRU5ErkJggg==',
        },
      ],
    });

    const result = runInFreshProcess(
      home,
      `
        import path from 'node:path';
        import os from 'node:os';
        import { existsSync } from 'fs';
        await database.runMigrations();
        const sessionId = await database.createSession();
        await database.createMessage(sessionId, ${JSON.stringify(ASSISTANT_LEGACY_CONTENT)}, 'assistant');
        await database.migrateImageDataUrlsToBlobs();
        const row = (await database.getMessages(sessionId))[0]!;
        const record = JSON.parse(row.content);
        const image = record.content.find((part: { type: string; hash?: string; image?: string }) => part.type === 'image');
        const blobStore = path.join(os.homedir(), '.babypanda', '.local', 'blob-store');
        console.log(JSON.stringify({
          role: row.role,
          content: row.content,
          hasImageUrl: typeof image?.image === 'string',
          hash: image?.hash,
          blobExists: typeof image?.hash === 'string' && existsSync(path.join(blobStore, image.hash)),
        }));
        database.closeDatabase();
      `,
    ) as {
      role: string;
      content: string;
      hasImageUrl: boolean;
      hash: string | undefined;
      blobExists: boolean;
    };

    expect(result.role).toBe('assistant');
    // Non-user rows are skipped: the image part is still a data URL.
    expect(result.hasImageUrl).toBe(true);
    expect(result.hash).toBeUndefined();
    expect(result.blobExists).toBe(false);
    expect(result.content).toContain('data:image/png;base64,');
  });
});
