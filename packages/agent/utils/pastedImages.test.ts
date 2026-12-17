import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Role, type UserMessage } from '@baby-panda/types';
import { persistPastedImages, sessionImagesDir } from './pastedImages';

/** A 1x1 transparent PNG, small enough to stay under every cap. */
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG = `data:image/png;base64,${TINY_PNG_BASE64}`;

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'babypanda-pasted-'));
}

describe('sessionImagesDir', () => {
  test('the images live in the temp folder, one folder per project and session', () => {
    const dir = sessionImagesDir('home-me-my-project', 'session-42');
    expect(dir).toBe(join(os.tmpdir(), '.babypanda', 'home-me-my-project', 'session-42'));
    // The root is injectable so tests can pin it to a temporary folder.
    expect(sessionImagesDir('p', 's', '/tmp/pinned')).toBe('/tmp/pinned/p/s');
  });
});

describe('persistPastedImages', () => {
  test('a pasted image is written to disk and the part points at the file', async () => {
    const root = tempRoot();
    try {
      const message: UserMessage = {
        role: Role.user,
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', image: TINY_PNG },
        ],
      };

      const { message: persisted, errors } = await persistPastedImages(message, root);

      expect(errors).toEqual([]);
      const parts = persisted.content as {
        type: string;
        image?: string;
        path?: string;
        text?: string;
      }[];
      expect(parts[0]).toEqual({ type: 'text', text: 'look' });
      const image = parts[1]!;
      expect(image.type).toBe('image');
      expect(image.image).toBe(TINY_PNG);
      // The path names a file in the session's image folder, named after the
      // hash of its content.
      expect(image.path).toMatch(/image-[0-9a-f]{16}\.png$/);
      expect(image.path!.startsWith(root)).toBe(true);
      // The file holds the pasted bytes, so view_image can read it back.
      expect(readFileSync(image.path!).equals(Buffer.from(TINY_PNG_BASE64, 'base64'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('two different pasted images each get their own file', async () => {
    const root = tempRoot();
    try {
      // Same picture plus one byte: different content, so a different file.
      const otherBytes = Buffer.concat([Buffer.from(TINY_PNG_BASE64, 'base64'), Buffer.from([0])]);
      const other = `data:image/png;base64,${otherBytes.toString('base64')}`;
      const message: UserMessage = {
        role: Role.user,
        content: [
          { type: 'image', image: TINY_PNG },
          { type: 'image', image: other },
        ],
      };

      const { message: persisted, errors } = await persistPastedImages(message, root);

      expect(errors).toEqual([]);
      const parts = persisted.content as { path?: string }[];
      expect(parts).toHaveLength(2);
      expect(parts[0]!.path).toBeDefined();
      expect(parts[1]!.path).toBeDefined();
      expect(parts[0]!.path).not.toBe(parts[1]!.path);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('the same image pasted twice reuses the same file', async () => {
    const root = tempRoot();
    try {
      const message: UserMessage = {
        role: Role.user,
        content: [{ type: 'image', image: TINY_PNG }],
      };

      const first = await persistPastedImages(message, root);
      const second = await persistPastedImages(message, root);

      const firstPath = (first.message.content as { path?: string }[])[0]!.path;
      const secondPath = (second.message.content as { path?: string }[])[0]!.path;
      expect(secondPath).toBe(firstPath);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('an image that is already on disk is left alone', async () => {
    const root = tempRoot();
    try {
      const message: UserMessage = {
        role: Role.user,
        content: [{ type: 'image', image: TINY_PNG, path: '/tmp/already-there.png' }],
      };

      const { message: persisted, errors } = await persistPastedImages(message, root);

      expect(errors).toEqual([]);
      expect(persisted.content).toEqual([
        { type: 'image', image: TINY_PNG, path: '/tmp/already-there.png' },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('an image over the request byte budget is held back and reported', async () => {
    const root = tempRoot();
    try {
      // A data URL far past the 19.66 MB request budget.
      const huge = `data:image/png;base64,${'A'.repeat(21 * 1024 * 1024)}`;
      const message: UserMessage = {
        role: Role.user,
        content: [
          { type: 'text', text: 'keep me' },
          { type: 'image', image: huge },
          { type: 'image', image: TINY_PNG },
        ],
      };

      const { message: persisted, errors } = await persistPastedImages(message, root);

      // The refusal is reported...
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('too large to send');
      // ...the rest of the message survives, including the other image...
      const parts = persisted.content as { type: string; text?: string; path?: string }[];
      expect(parts[0]).toEqual({ type: 'text', text: 'keep me' });
      expect(parts[1]!.type).toBe('text');
      expect(parts[1]!.text).toContain('too large to send');
      // The wording says the image was not sent, not that it is gone -- the
      // file it was written to is named, so it is still there.
      expect(parts[1]!.text).toContain('not sent with this request');
      expect(parts[1]!.text).not.toContain('omitted');
      // ...and the small image was written and kept.
      expect(parts[2]!.path).toBeDefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('an image that cannot be read is held back and says it was not stored', async () => {
    const root = tempRoot();
    try {
      const message: UserMessage = {
        role: Role.user,
        content: [{ type: 'image', image: 'not-a-data-url' }],
      };

      const { message: persisted, errors } = await persistPastedImages(message, root);

      expect(errors).toHaveLength(1);
      const parts = persisted.content as { type: string; text?: string }[];
      expect(parts[0]!.type).toBe('text');
      expect(parts[0]!.text).toContain('not sent with this request');
      expect(parts[0]!.text).toContain('could not be read, so it was not stored');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a message without images is returned unchanged', async () => {
    const root = tempRoot();
    try {
      const message: UserMessage = { role: Role.user, content: 'just text' };
      const { message: persisted, errors } = await persistPastedImages(message, root);
      expect(persisted).toBe(message);
      expect(errors).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a disk that refuses the write costs the user nothing but the path', async () => {
    // A root that cannot be created: the file path points at a regular file,
    // so the directory cannot be made.
    const root = tempRoot();
    try {
      const blocker = join(root, 'blocked');
      writeFileSync(blocker, 'not a directory');
      const message: UserMessage = {
        role: Role.user,
        content: [{ type: 'image', image: TINY_PNG }],
      };

      const { message: persisted, errors } = await persistPastedImages(
        message,
        join(blocker, 'images-root'),
      );

      // The image still goes into the request -- without a path, because there
      // is no file to fetch it back from -- and the user is told why.
      expect(persisted.content).toEqual([{ type: 'image', image: TINY_PNG }]);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('could not save the pasted image to disk');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
