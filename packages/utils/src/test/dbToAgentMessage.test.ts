import { describe, expect, test } from 'bun:test';
import type { DBMessage } from '@baby-panda/types';
import { Role } from '@baby-panda/types';
import { BlobStore } from '../imageStore';
import { dbToAgentMessages } from '../dbToAgentMessage';

function userRow(content: unknown): DBMessage {
  return {
    id: '1',
    sessionId: 's1',
    content: JSON.stringify(content),
    role: Role.user,
    sequence: 1,
  };
}

function firstMessage(result: unknown[]) {
  expect(result).toHaveLength(1);
  return result[0]!;
}

describe('dbToAgentMessages', () => {
  test('resolves hash-only image parts to data URLs', async () => {
    const blob = Buffer.from([137, 80, 78, 71, 0, 1, 2, 3]); // PNG signature + bytes
    const hash = await BlobStore.store(blob);
    const expectedUrl = `data:image/png;base64,${blob.toString('base64')}`;

    const result = await dbToAgentMessages([
      userRow({
        role: Role.user,
        content: [
          { type: 'text', text: 'hello' },
          { type: 'image', hash },
        ],
      }),
    ]);

    const message = firstMessage(result) as {
      content: { type: string; image?: string; hash?: string }[];
    };
    expect(Array.isArray(message.content)).toBe(true);

    const imagePart = message.content.find((part) => part.type === 'image');
    expect(imagePart).toBeDefined();
    expect(imagePart?.image).toBe(expectedUrl);
    expect(imagePart?.image).toStartWith('data:image/png;base64,');
    expect(imagePart?.hash).toBeUndefined();
  });

  test('missing blob does not throw and yields a text placeholder', async () => {
    const result = await dbToAgentMessages([
      userRow({
        role: Role.user,
        content: [
          { type: 'text', text: 'hello' },
          { type: 'image', hash: 'nonexistent-hash-that-is-not-in-the-store' },
        ],
      }),
    ]);

    const message = firstMessage(result) as { content: { type: string; text?: string }[] };
    expect(Array.isArray(message.content)).toBe(true);

    const textParts = message.content.filter((part) => part.type === 'text');
    expect(textParts.some((part) => part.text === '[image unavailable]')).toBe(true);
    // The original text part is preserved too.
    expect(textParts.some((part) => part.text === 'hello')).toBe(true);
  });

  test('image parts that already have an image URL are left untouched', async () => {
    const dataUrl = 'data:image/png;base64,abc123';
    const result = await dbToAgentMessages([
      userRow({
        role: Role.user,
        content: [{ type: 'image', image: dataUrl }],
      }),
    ]);

    const message = firstMessage(result) as { content: { type: string; image?: string }[] };
    expect(message.content[0]!.image).toBe(dataUrl);
  });

  test('string content is passed through unchanged', async () => {
    const result = await dbToAgentMessages([userRow('just a text message')]);

    expect(result[0]! as unknown).toBe('just a text message');
  });
});
