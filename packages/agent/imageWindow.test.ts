import { describe, expect, mock, test, beforeEach } from 'bun:test';
import { Readable } from 'node:stream';
import { createHash } from 'crypto';
import {
  Role,
  type MessagesArray,
  type UserMessage,
  type ImageContentPart,
} from '@baby-panda/types';
import { BlobStore } from '@baby-panda/utils';
import { ProvidersEnum } from './config/models';
import { ImageWindow } from './imageWindow';

const persistedMessages: { sessionId: string; content: string; role: string }[] = [];
const createdSessions: { id: string; parentSessionId?: string }[] = [];
const deletedSessions: string[] = [];
const sessionUpdates: { sessionId: string; values: Record<string, unknown> }[] = [];
let sessionRow: Record<string, unknown> = { messagesCount: 0 };

mock.module('@baby-panda/db', () => ({
  SQLSafeExecutor: async (fn: (...args: never[]) => unknown, args: unknown[]) =>
    fn(...(args as never[])),
  runMigrations: async () => {},
  syncWAL: async () => {},
  createSession: async (parentSessionId?: string) => {
    const id = `test-image-session-${createdSessions.length + 1}`;
    createdSessions.push({ id, parentSessionId });
    return id;
  },
  createMessage: async (sessionId: string, content: string, role: string) => {
    persistedMessages.push({ sessionId, content, role });
    return {};
  },
  getMessages: async () => [],
  addProvider: async () => ({}),
  getProviders: async () => [],
  getSessions: async () => [],
  updateSession: async (sessionId: string, values: Record<string, unknown>) => {
    sessionUpdates.push({ sessionId, values });
    return {};
  },
  getSession: async () => [sessionRow],
  getWebApiKeys: async () => [],
  getSessionsByProjectDirectory: async () => [],
  getSessionsByParentSessionId: async () => [],
  subAgentNameExists: async () => false,
  renameSession: async () => ({}),
  getSessionName: async () => null,
  getCompactionSummaries: async () => [],
  getMostRecentCompactionSummary: async () => undefined,
  getMessagesForSummary: async () => [],
  deleteSession: async (sessionId: string) => {
    deletedSessions.push(sessionId);
    return {};
  },
  closeDatabase: () => {},
}));

mock.module('@agent/memory/services/compaction', () => ({
  compaction: async () => {
    throw new Error('summary request failed');
  },
}));

const { BabyPandaAgent } = await import('./agent');

function distinctDataUrl(byte: number): string {
  return `data:image/png;base64,${Buffer.from([byte]).toString('base64')}`;
}

/** sha256 of the blob a data URL decodes to — matches BlobStore.store. */
function blobHash(dataUrl: string): string {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');
}

function goodReply() {
  return Readable.from([
    'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n',
  ]);
}

function stubClient(agent: InstanceType<typeof BabyPandaAgent>) {
  agent.client.chatCompletion = (async () => ({
    response: { data: goodReply() },
    systemError: false,
  })) as unknown as typeof agent.client.chatCompletion;
}

const imagePartOf = (content: unknown): ImageContentPart | undefined =>
  Array.isArray(content)
    ? (content.find((part) => part.type === 'image') as ImageContentPart | undefined)
    : undefined;

describe('image window', () => {
  beforeEach(() => {
    persistedMessages.length = 0;
    sessionRow = { messagesCount: 0 };
  });

  test('intake converts images to blob hashes: DB keeps the hash, memory keeps the data URL', async () => {
    const agent = new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-image-intake',
    );
    stubClient(agent);
    const errors: string[] = [];
    agent.on('error', (chunk: string) => errors.push(chunk));

    const image = distinctDataUrl(1);
    await agent.message({ role: Role.user, content: [{ type: 'image', image }] });

    expect(errors.join('')).toBe('');

    // The persisted row carries only the hash, never the data URL.
    const stored = persistedMessages.find((message) => message.role === Role.user)!;
    const storedContent = JSON.parse(stored.content) as { content: unknown[] };
    const storedImage = (storedContent.content as { type: string }[]).find(
      (part) => part.type === 'image',
    );
    expect(storedImage).toMatchObject({ type: 'image', hash: blobHash(image) });
    expect((storedImage as ImageContentPart).image).toBeUndefined();
    expect(JSON.stringify(storedContent)).not.toContain('data:image');

    // The in-memory copy keeps the data URL for the active image.
    const messages = (agent as unknown as { messages: MessagesArray }).messages;
    const live = messages.find(
      (message) => Array.isArray(message.content) && imagePartOf(message.content)?.image === image,
    );
    expect(live).toBeDefined();
    expect(imagePartOf(live!.content)?.hash).toBe(blobHash(image));

    // The image is tracked in the window.
    const images = (
      agent as unknown as { imageWindow: { active: { hash: string; sequence: number }[] } }
    ).imageWindow.active;
    expect(images).toHaveLength(1);
    expect(images[0]!.hash).toBe(blobHash(image));
  });

  test('batch-priority selection: five pasted into a cap of four displaces all four old images', async () => {
    const messages: MessagesArray = [];
    const messageSequence = new Map<object, number>();
    const sequenceToMessage = new Map<number, MessagesArray[number]>();
    const host = {
      messages,
      model: 'qwen/qwen4-35b-a3b', // maxImages: 4
      provider: ProvidersEnum.Nvidia,
      messageSequence,
      sequenceToMessage,
    };
    const window = new ImageWindow(host);

    const old = [0, 1, 2, 3].map((byte) => distinctDataUrl(byte));
    const oldMessages: UserMessage[] = [];
    for (const [i, image] of old.entries()) {
      const hash = blobHash(image);
      const message: UserMessage = { role: Role.user, content: [{ type: 'image', image, hash }] };
      oldMessages.push(message);
      messages.push(message);
      messageSequence.set(message, i);
      sequenceToMessage.set(i, message);
    }
    for (const [i, image] of old.entries()) {
      await window.admit([{ hash: blobHash(image), sequence: i, dataUrl: image }]);
    }
    expect(window.active).toHaveLength(4);

    const fresh = [10, 11, 12, 13, 14].map(distinctDataUrl);
    const carrier: UserMessage = {
      role: Role.user,
      content: fresh.map((image) => ({ type: 'image', image, hash: blobHash(image) })),
    };
    messages.push(carrier);
    messageSequence.set(carrier, 4);
    sequenceToMessage.set(4, carrier);

    const batch = fresh.map((image) => ({
      hash: blobHash(image),
      sequence: 4,
      dataUrl: image,
    }));
    await window.admit(batch);

    expect(window.active).toHaveLength(4);
    expect(window.active.map((entry) => entry.hash)).toEqual(fresh.slice(0, 4).map(blobHash));

    // Each old image was displaced: its image part is gone and an "omitted"
    // placeholder was spliced immediately after its message.
    for (const [i, image] of old.entries()) {
      const hash = blobHash(image);
      expect(
        messages.some(
          (message) =>
            Array.isArray(message.content) &&
            message.content.some(
              (part) => part.type === 'image' && (part as ImageContentPart).hash === hash,
            ),
        ),
      ).toBe(false); // removed from every message

      const messageIndex = messages.indexOf(oldMessages[i]!);
      expect(messageIndex).toBeGreaterThanOrEqual(0);
      const placeholder = messages[messageIndex! + 1];
      expect(placeholder).toBeDefined();
      expect(placeholder!.role).toBe(Role.user);
      expect((placeholder as UserMessage).isInjected).toBe(true);
      expect(
        typeof placeholder!.content === 'string' ? '' : JSON.stringify(placeholder!.content),
      ).toContain(
        `Image omitted from context. You can read it from ~/.babypanda/.local/blob-store/${hash}`,
      );
    }

    // The carrying message keeps the first four pasted images; the fifth never entered.
    expect(
      (carrier.content as { type: string }[]).filter((part) => part.type === 'image'),
    ).toHaveLength(4);
    expect(JSON.stringify(carrier.content)).toContain(
      `data:image/png;base64,${Buffer.from([10]).toString('base64')}`,
    );
    const fifthHash = blobHash(fresh[4]!);
    expect(JSON.stringify(carrier.content)).not.toContain(fifthHash);

    const alsoPasted = messages.find(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some(
          (part) =>
            part.type === 'text' &&
            typeof part.text === 'string' &&
            part.text.includes('also pasted') &&
            part.text.includes(`~/.babypanda/.local/blob-store/${fifthHash}`),
        ),
    );
    expect(alsoPasted).toBeDefined();
    expect(alsoPasted!.role).toBe(Role.user);
    expect((alsoPasted as UserMessage).isInjected).toBe(true);
  });

  test('verify keeps the most recent maxImages and displaces the oldest', async () => {
    const messages: MessagesArray = [];
    const messageSequence = new Map<object, number>();
    const sequenceToMessage = new Map<number, MessagesArray[number]>();
    const host = {
      messages,
      model: 'qwen/qwen4-35b-a3b', // maxImages: 4
      provider: ProvidersEnum.Nvidia,
      messageSequence,
      sequenceToMessage,
    };
    const window = new ImageWindow(host);

    // 6 images, oldest-first, sequences 0..5 — more than maxImages (4).
    const images = [0, 1, 2, 3, 4, 5].map(distinctDataUrl);
    const carrierMessages: UserMessage[] = [];
    for (const [i, image] of images.entries()) {
      const hash = blobHash(image);
      // The blob must exist in the store so verify() can materialize active images.
      await BlobStore.store(BlobStore.dataUrlToBlob(image));
      const message: UserMessage = { role: Role.user, content: [{ type: 'image', image, hash }] };
      carrierMessages.push(message);
      messages.push(message);
      messageSequence.set(message, i);
      sequenceToMessage.set(i, message);
    }

    await window.verify();

    // Active window holds the MOST RECENT maxImages (the last 4), oldest first.
    expect(window.active).toHaveLength(4);
    expect(window.active.map((entry) => entry.hash)).toEqual(images.slice(2).map(blobHash));
    expect(window.active.map((entry) => entry.sequence)).toEqual([2, 3, 4, 5]);

    // The 2 oldest images (sequences 0, 1) were displaced: image parts removed
    // and an "omitted" placeholder spliced immediately after each carrying message.
    for (const [i, image] of images.slice(0, 2).entries()) {
      const hash = blobHash(image);
      expect(
        messages.some(
          (message) =>
            Array.isArray(message.content) &&
            message.content.some(
              (part) => part.type === 'image' && (part as ImageContentPart).hash === hash,
            ),
        ),
      ).toBe(false); // removed from every message

      const messageIndex = messages.indexOf(carrierMessages[i]!);
      expect(messageIndex).toBeGreaterThanOrEqual(0);
      const placeholder = messages[messageIndex! + 1];
      expect(placeholder).toBeDefined();
      expect(placeholder!.role).toBe(Role.user);
      expect((placeholder as UserMessage).isInjected).toBe(true);
      expect(
        typeof placeholder!.content === 'string' ? '' : JSON.stringify(placeholder!.content),
      ).toContain(
        `Image omitted from context. You can read it from ~/.babypanda/.local/blob-store/${hash}`,
      );
    }
  });

  test('byte-cap pruning prunes the oldest active images first', async () => {
    // Two 9 MB encoded images fit under the byte cap together; a 1 MB third
    // image pushes the window over, so the oldest is pruned first.
    const bigA = 'data:image/png;base64,' + 'A'.repeat(9 * 1024 * 1024);
    const bigB = 'data:image/png;base64,' + 'B'.repeat(9 * 1024 * 1024);
    const hashA = blobHash(bigA);
    const hashB = blobHash(bigB);
    const messageA: UserMessage = {
      role: Role.user,
      content: [{ type: 'image', image: bigA, hash: hashA }],
    };
    const messageB: UserMessage = {
      role: Role.user,
      content: [{ type: 'image', image: bigB, hash: hashB }],
    };
    const host = {
      messages: [messageA, messageB],
      model: 'minimaxai/minimax-m3.1-flash',
      provider: ProvidersEnum.Nvidia,
      messageSequence: new Map([
        [messageA, 0],
        [messageB, 1],
      ]),
      sequenceToMessage: new Map([
        [0, messageA],
        [1, messageB],
      ]),
    };
    const window = new ImageWindow(host);

    await window.admit([{ hash: hashA, sequence: 0, dataUrl: bigA }]);
    await window.admit([{ hash: hashB, sequence: 1, dataUrl: bigB }]);
    expect(window.active.map((entry) => entry.hash)).toEqual([hashA, hashB]);

    const third = 'data:image/png;base64,' + 'C'.repeat(1024 * 1024);
    const hashThird = blobHash(third);
    const messageC: UserMessage = {
      role: Role.user,
      content: [{ type: 'image', image: third, hash: hashThird }],
    };
    host.messages.push(messageC);
    host.messageSequence.set(messageC, 2);
    host.sequenceToMessage.set(2, messageC);

    await window.admit([{ hash: hashThird, sequence: 2, dataUrl: third }]);

    // 9 MB + 9 MB + 1 MB exceeds the cap, so the oldest (A) is pruned; B and
    // the new image stay active.
    expect(window.active.map((entry) => entry.hash)).toEqual([hashB, hashThird]);

    // A's image part was removed and an omitted placeholder follows its message.
    const aIndex = host.messages.indexOf(messageA);
    expect(aIndex).toBeGreaterThanOrEqual(0);
    expect(imagePartOf(host.messages[aIndex]!.content)?.hash).toBeUndefined();
    const placeholder = host.messages[aIndex! + 1];
    expect(placeholder).toBeDefined();
    expect(placeholder!.role).toBe(Role.user);
    expect((placeholder as UserMessage).isInjected).toBe(true);
    expect(
      typeof placeholder!.content === 'string' ? '' : JSON.stringify(placeholder!.content),
    ).toContain(
      `Image omitted from context. You can read it from ~/.babypanda/.local/blob-store/${hashA}`,
    );
  });
});
