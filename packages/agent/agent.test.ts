import { describe, expect, mock, test } from 'bun:test';
import { Readable } from 'node:stream';
import { ContentType, Role } from '@baby-panda/types';

// The agent module graph opens a real SQLite database at import time through
// @baby-panda/db, so the module is mocked before the agent is imported. No
// test here ever touches the real database or the real NVIDIA API.
mock.module('@baby-panda/db', () => ({
  SQLSafeExecutor: async (fn: (...args: never[]) => unknown, args: unknown[]) =>
    fn(...(args as never[])),
  runMigrations: async () => {},
  syncWAL: async () => {},
  createSession: async () => ({}),
  createMessage: async () => ({}),
  getMessages: async () => [],
  addProvider: async () => ({}),
  getProviders: async () => [],
  getSessions: async () => [],
  updateSession: async () => ({}),
  getSession: async () => [{ messagesCount: 0 }],
  getSessionsByProjectDirectory: async () => [],
  renameSession: async () => ({}),
  getSessionName: async () => null,
  getCompactionSummaries: async () => [],
  getMostRecentCompactionSummary: async () => undefined,
  getMessagesForSummary: async () => [],
  getWebApiKeys: async () => [],
  deleteSession: async () => ({}),
  closeDatabase: () => {},
}));

const { BabyPandaAgent } = await import('./agent');

// Mirrors MAX_REQUEST_RETRY in agent.ts.
const MAX_REQUEST_RETRY = 3;

describe('agent loop with an empty (non-SSE) reply stream', () => {
  test('terminates after MAX_REQUEST_RETRY iterations instead of looping forever', async () => {
    const agent = new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-session-202',
    );
    let chatCalls = 0;
    agent.client.chatCompletion = (async () => {
      chatCalls += 1;
      // Exactly what an HTTP 202's `{}` body looks like to the stream reader:
      // a chunk with no `data:` SSE line, so the parsed reply stays empty.
      return { response: { data: Readable.from(['{}\n']) }, systemError: false };
    }) as unknown as typeof agent.client.chatCompletion;

    const contents: string[] = [];
    const errors: string[] = [];
    let ended = false;
    agent.on(ContentType.content, (chunk: string) => contents.push(chunk));
    agent.on(ContentType.error, (chunk: string) => errors.push(chunk));
    agent.on('end', () => {
      ended = true;
    });

    await agent.message({ role: Role.user, content: 'hi' });

    // Bounded: the loop must not issue more than MAX_REQUEST_RETRY requests
    // for a turn that never produces a usable reply.
    expect(chatCalls).toBe(MAX_REQUEST_RETRY);
    // The permanent failure goes to the dedicated error stream (rendered as a
    // separate red message by the CLI), not into the assistant's prose.
    expect(ended).toBe(true);
    expect(contents.join('')).toBe('');
    const errorText = errors.join('');
    expect(errorText).toContain(`request failed after ${MAX_REQUEST_RETRY} retries`);
    expect(errorText).toContain('empty reply');
  });
});

describe('agent loop with a permanent request failure', () => {
  test('an image sent to a text-only model is reported, not crashed on', async () => {
    // Regression: `buildRequestBody` used to be evaluated outside `_attempt`'s
    // try, so this error escaped the client as an unhandled rejection and
    // killed the session with "BabyPanda stopped unexpectedly".
    const agent = new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-session-image',
    );
    let chatCalls = 0;
    agent.client.chatCompletion = (async () => {
      chatCalls += 1;
      return {
        systemError: true,
        permanent: true,
        error:
          'Model nvidia/nemotron-3-ultra-550b-a55b does not support image input. ' +
          'Remove the image or switch to a multimodal model.',
      };
    }) as unknown as typeof agent.client.chatCompletion;

    const contents: string[] = [];
    const errors: string[] = [];
    let ended = false;
    agent.on(ContentType.content, (chunk: string) => contents.push(chunk));
    agent.on(ContentType.error, (chunk: string) => errors.push(chunk));
    agent.on('end', () => {
      ended = true;
    });

    await agent.message({
      role: Role.user,
      content: [{ type: 'image', image: 'data:image/png;base64,AAA=' }],
    });

    // Reported once, immediately: a deterministic failure must not burn the
    // retry budget on identical attempts.
    expect(chatCalls).toBe(1);
    expect(ended).toBe(true);
    expect(contents.join('')).toBe('');
    const errorText = errors.join('');
    expect(errorText).toContain('does not support image input');
    expect(errorText).toContain('switch to a multimodal model');
  });
});
