import { describe, expect, mock, test, beforeEach } from 'bun:test';
import { Readable } from 'node:stream';
import { existsSync, mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ContentType,
  Role,
  WsEventTypes,
  type MessagesArray,
  type SubAgentEvent,
  type UserPermission,
} from '@baby-panda/types';
import { ProvidersEnum } from './config/models';
import { McpConnectionManager } from './mcp/connectionManager';

const persistedMessages: { sessionId: string; content: string; role: Role }[] = [];
const createdSessions: { id: string; parentSessionId?: string }[] = [];
const deletedSessions: string[] = [];
/** Every `subagent` event the parent agent emitted, in order. */
const subAgentEvents: SubAgentEvent[] = [];
const sessionUpdates: { sessionId: string; values: Record<string, unknown> }[] = [];
// The session row getSession returns; MCP tests set `mcpServers` on it.
let sessionRow: Record<string, unknown> = { messagesCount: 0 };
let failNextSubagentSessionCreation = false;

// The agent module graph opens a real SQLite database at import time through
// @baby-panda/db, so the module is mocked before the agent is imported. No
// test here ever touches the real database or the real NVIDIA API.
mock.module('@baby-panda/db', () => ({
  SQLSafeExecutor: async (fn: (...args: never[]) => unknown, args: unknown[]) =>
    fn(...(args as never[])),
  runMigrations: async () => {},
  syncWAL: async () => {},
  createSession: async (parentSessionId?: string) => {
    if (failNextSubagentSessionCreation) {
      failNextSubagentSessionCreation = false;
      throw new Error('session creation failed');
    }
    const id = `test-subagent-session-${createdSessions.length + 1}`;
    createdSessions.push({ id, parentSessionId });
    return id;
  },
  createMessage: async (sessionId: string, content: string, role: Role) => {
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
  getSessionsByProjectDirectory: async () => [],
  renameSession: async () => ({}),
  getSessionName: async () => null,
  getCompactionSummaries: async () => [],
  getMostRecentCompactionSummary: async () => undefined,
  getMessagesForSummary: async () => [],
  getWebApiKeys: async () => [],
  deleteSession: async (sessionId: string) => {
    deletedSessions.push(sessionId);
    return {};
  },
  closeDatabase: () => {},
}));

// Compaction is mocked to fail so the loop's compaction branch can be driven
// without a real LLM. No other test reaches it: they all leave
// `contextWindowUsed` at 0, well under the 75% threshold.
mock.module('@agent/memory/services/compaction', () => ({
  compaction: async () => {
    throw new Error('summary request failed');
  },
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
  test('an authentication failure is reported with an end event', async () => {
    // A 401/403 means the API key is wrong. The client flags it permanent, so
    // the agent must surface it at once: the message on the error stream and
    // an `end` event, which is the only thing that clears the CLI's spinner.
    const agent = new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-session-auth',
    );
    let chatCalls = 0;
    agent.client.chatCompletion = (async () => {
      chatCalls += 1;
      return {
        systemError: true,
        permanent: true,
        error:
          'Authentication failed (HTTP 401): the API key is invalid or does not ' +
          'have access to this model. Update it with /api-key.',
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

    await agent.message({ role: Role.user, content: 'hi' });

    // One attempt, not MAX_REQUEST_RETRY: the same key gives the same answer.
    expect(chatCalls).toBe(1);
    expect(ended).toBe(true);
    expect(contents.join('')).toBe('');
    const errorText = errors.join('');
    expect(errorText).toContain('Authentication failed (HTTP 401)');
    expect(errorText).toContain('/api-key');
  });

  test('a compaction failure is reported to the CLI and ends the turn', async () => {
    // Compaction failing used to be logged only: no message on the error
    // stream and no `end`, so the CLI's spinner never stopped at all.
    const agent = new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-session-compaction',
    );
    // Cross the 75% threshold so the loop takes the compaction branch.
    (agent as unknown as { contextWindowUsed: number }).contextWindowUsed = (
      agent as unknown as { contextWindow: number }
    ).contextWindow;
    let chatCalls = 0;
    agent.client.chatCompletion = (async () => {
      chatCalls += 1;
      return { response: { data: Readable.from(['{}\\n']) }, systemError: false };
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

    // The turn is over: reported, spinner cleared, no request attempted.
    expect(chatCalls).toBe(0);
    expect(ended).toBe(true);
    expect(contents.join('')).toBe('');
    expect(errors.join('')).toContain('context compaction failed');
    expect(errors.join('')).toContain('summary request failed');
  });

  test('a 401 from the provider reaches the CLI and ends the turn', async () => {
    // Full path through the real client: the HTTP status is classified as a
    // permanent auth failure and the agent loop surfaces it. Stubbing either
    // half would hide a break between them.
    let posts = 0;
    const server = Bun.serve({
      port: 0,
      fetch: (req: Request) => {
        if (req.method === 'POST') {
          posts += 1;
          return new Response('{"error":"unauthorized"}', {
            status: 401,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('not found', { status: 404 });
      },
    });
    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'bad-key' },
        'test-session-auth-e2e',
      );
      const errors: string[] = [];
      let ended = false;
      agent.on(ContentType.error, (chunk: string) => errors.push(chunk));
      agent.on('end', () => {
        ended = true;
      });

      await agent.message({ role: Role.user, content: 'hi' });

      // One attempt, the message in English naming the fix, spinner cleared.
      expect(posts).toBe(1);
      expect(ended).toBe(true);
      const errorText = errors.join('');
      expect(errorText).toContain('Authentication failed (HTTP 401)');
      expect(errorText).toContain('/api-key');
    } finally {
      server.stop();
    }
  });

  test('a permanent failure is reported once, not retried', async () => {
    // Regression: `buildRequestBody` used to be evaluated outside `_attempt`'s
    // try, so a validation error escaped the client as an unhandled rejection
    // and killed the session with "BabyPanda stopped unexpectedly".
    const agent = new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-session-permanent',
    );
    let chatCalls = 0;
    agent.client.chatCompletion = (async () => {
      chatCalls += 1;
      return { systemError: true, permanent: true, error: 'Unknown model "nvidia/nope"' };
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

    // Reported once, immediately: a deterministic failure must not burn the
    // retry budget on identical attempts.
    expect(chatCalls).toBe(1);
    expect(ended).toBe(true);
    expect(contents.join('')).toBe('');
    expect(errors.join('')).toContain('Unknown model');
  });
});

describe('images and a model that cannot take them', () => {
  const IMAGE_MESSAGE = {
    role: Role.user as const,
    content: [{ type: 'image' as const, image: 'data:image/png;base64,AAA=' }],
  };
  /** A text-only model, so images are not accepted. */
  const TEXT_ONLY = 'nvidia/nemotron-3-ultra-550b-a55b';
  /** A multimodal model, so images are accepted. */
  const MULTIMODAL = 'minimaxai/minimax-m3.1-flash';

  /** A minimal SSE reply the agent accepts as a completed turn. */
  function goodReply() {
    return Readable.from([
      'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ]);
  }

  /** Stubs the client so one request returns a complete reply. */
  function stubClient(agent: InstanceType<typeof BabyPandaAgent>) {
    let chatCalls = 0;
    let sentMessages: unknown = null;
    agent.client.chatCompletion = (async (messages: unknown) => {
      chatCalls += 1;
      sentMessages = messages;
      return { response: { data: goodReply() }, systemError: false };
    }) as unknown as typeof agent.client.chatCompletion;
    return {
      get calls() {
        return chatCalls;
      },
      get sentMessages() {
        return sentMessages;
      },
    };
  }

  test('an image is refused up front on a text-only model, and nothing is stored', async () => {
    const agent = new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-session-ingest',
    );
    await agent.setModel(TEXT_ONLY, ProvidersEnum.Nvidia);
    const client = stubClient(agent);

    const errors: string[] = [];
    let ended = false;
    agent.on(ContentType.error, (chunk: string) => errors.push(chunk));
    agent.on('end', () => {
      ended = true;
    });

    await agent.message(IMAGE_MESSAGE);

    // The message never reaches the loop: no request is made and nothing is
    // queued for the next turn, so the session stays clean.
    expect(client.calls).toBe(0);
    const errorText = errors.join('');
    expect(errorText).toContain(TEXT_ONLY);
    expect(errorText).toContain('does not support image input');
    expect(errorText).toContain('switch to a multimodal model');
    // The turn is ended, so the CLI clears its "responding" spinner. Without
    // this the refusal left the spinner running forever with no reply coming.
    expect(ended).toBe(true);
  });

  test('a refusal during a running turn does not end that turn', async () => {
    const agent = new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-session-ingest-busy',
    );
    await agent.setModel(TEXT_ONLY, ProvidersEnum.Nvidia);

    // A first turn that is still in flight when the image message arrives.
    let releaseFirstTurn: (() => void) | undefined;
    const firstTurnStarted = new Promise<void>((resolve) => {
      releaseFirstTurn = resolve;
    });
    let chatCalls = 0;
    agent.client.chatCompletion = (async () => {
      chatCalls += 1;
      releaseFirstTurn?.();
      await firstTurnStarted;
      return { response: { data: goodReply() }, systemError: false };
    }) as unknown as typeof agent.client.chatCompletion;

    const errors: string[] = [];
    let ended = false;
    agent.on(ContentType.error, (chunk: string) => errors.push(chunk));
    agent.on('end', () => {
      ended = true;
    });

    const running = agent.message({ role: Role.user, content: 'first' });
    await firstTurnStarted;
    // The agent is mid-turn, so the spinner belongs to that turn.
    await agent.message(IMAGE_MESSAGE);

    expect(errors.join('')).toContain('does not support image input');
    expect(ended).toBe(false);
    expect(chatCalls).toBe(1);

    releaseFirstTurn?.();
    await running;
  });

  test('the same image is accepted once a multimodal model is selected', async () => {
    const agent = new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-session-ingest-ok',
    );
    await agent.setModel(MULTIMODAL, ProvidersEnum.Nvidia);
    const client = stubClient(agent);

    const errors: string[] = [];
    agent.on(ContentType.error, (chunk: string) => errors.push(chunk));

    await agent.message(IMAGE_MESSAGE);

    expect(errors.join('')).toBe('');
    expect(client.calls).toBe(1);
    // The image survives into the request. (Its conversion to an image_url
    // part is the client's job and is covered in client.test.ts.) The array is
    // the live context, so the assistant reply is appended to it afterwards.
    const sent = client.sentMessages as { content: unknown }[];
    const imageMessage = sent.find((message) => Array.isArray(message.content));
    const parts = imageMessage?.content as { type: string; image?: string; path?: string }[];
    expect(parts[0]?.image).toBe('data:image/png;base64,AAA=');
    // The pasted image was written to disk and the part points at the file,
    // so the request budget can name it when the image is dropped from a
    // request and the model can fetch it back with view_image.
    expect(parts[0]?.path).toMatch(/image-[0-9a-f]{16}\.png$/);
    expect(existsSync(parts[0]!.path!)).toBe(true);
  });

  test('the image budget caps the request body without mutating history', async () => {
    const sent: { messages?: { role?: string; content?: unknown }[] }[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        sent.push((await request.json()) as (typeof sent)[number]);
        return new Response(
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-budget',
      );
      // 8 is this model's documented per-request budget.
      await agent.setModel('minimaxai/minimax-m3.1-flash', ProvidersEnum.Nvidia);
      // A history carrying more images than the budget.
      const history = (agent as unknown as { messages: MessagesArray }).messages;
      for (let index = 0; index < 9; index += 1) {
        history.push({
          role: Role.user,
          content: [{ type: 'image' as const, image: `data:image/png;base64,img-${index}=` }],
        });
      }

      await agent.message({ role: Role.user, content: 'hi' });

      expect(sent.length).toBeGreaterThan(0);
      const body = sent[0]!;
      const imageParts = (body.messages ?? []).flatMap((message) =>
        Array.isArray(message.content)
          ? (message.content as { type: string; image_url?: { url: string } }[]).filter(
              (part) => part.type === 'image_url',
            )
          : [],
      );
      // Exactly the budget survives, the newest eight in order.
      expect(imageParts).toHaveLength(8);
      expect(imageParts.map((part) => part.image_url!.url)).toEqual(
        Array.from({ length: 8 }, (_, index) => `data:image/png;base64,img-${index + 1}=`),
      );
      // The oldest image became the placeholder, not a silent drop.
      const imageMessages = (body.messages ?? []).filter(
        (message) => message.role === 'user' && Array.isArray(message.content),
      );
      expect(imageMessages[0]!.content).toEqual([
        {
          type: 'text',
          text:
            '[image not sent with this request: the request already carries the maximum of 8 images. ' +
            'This image has no stored file (it was pasted before this agent saved ' +
            'pasted images, or its file could not be written), so it cannot be fetched again.]',
        },
      ]);
      // History is untouched: all nine images are still there, in order.
      const held = history.flatMap((message) =>
        Array.isArray(message.content)
          ? (message.content as { type: string; image?: string }[])
              .filter((part) => part.type === 'image')
              .map((part) => part.image!)
          : [],
      );
      expect(held).toEqual(
        Array.from({ length: 9 }, (_, index) => `data:image/png;base64,img-${index}=`),
      );
    } finally {
      server.stop();
    }
  });

  test('a multi-image paste keeps the budget in the request and names the file it dropped', async () => {
    const sent: { messages?: { role?: string; content?: unknown }[] }[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        sent.push((await request.json()) as (typeof sent)[number]);
        return new Response(
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    const imageRoot = mkdtempSync(join(tmpdir(), 'babypanda-agent-images-'));

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-multipaste',
      );
      agent.imageRoot = imageRoot;
      // This model's documented budget is 4 images per request.
      await agent.setModel('qwen/qwen4-35b-a3b', ProvidersEnum.Nvidia);

      // The user pastes five images in one message.
      const pasted = Array.from({ length: 5 }, (_, index) => ({
        type: 'image' as const,
        image: `data:image/png;base64,${Buffer.from(`paste-${index}`).toString('base64')}`,
      }));
      await agent.message({ role: Role.user, content: pasted });

      const body = sent[0]!;
      const parts = (body.messages ?? []).flatMap((message) =>
        Array.isArray(message.content)
          ? (message.content as { type: string; image_url?: { url: string }; text?: string }[])
          : [],
      );
      // Four images ride the request, the fifth is replaced by a placeholder.
      expect(parts.filter((part) => part.type === 'image_url')).toHaveLength(4);
      // The images that ride are the first four the user pasted, in the
      // order they were pasted.
      expect(
        parts.filter((part) => part.type === 'image_url').map((part) => part.image_url!.url),
      ).toEqual(pasted.slice(0, 4).map((part) => part.image));
      const placeholders = parts.filter((part) => part.type === 'text' && part.text !== undefined);
      expect(placeholders).toHaveLength(1);
      // The placeholder names the file the held-back image was written to, so
      // the model can fetch it back with view_image.
      const named = placeholders[0]!.text!;
      expect(named).toContain('Call view_image');
      const file = /The image is stored at (.+?)\. Call view_image/.exec(named)?.[1];
      expect(file).toBeDefined();
      expect(file!.startsWith('/')).toBe(true);
      expect(existsSync(file!)).toBe(true);
      // Every pasted image was written to disk, held back or not.
      const history = (agent as unknown as { messages: MessagesArray }).messages;
      const held = history.flatMap((message) =>
        Array.isArray(message.content)
          ? (message.content as { type: string; path?: string }[])
              .filter((part) => part.type === 'image')
              .map((part) => part.path!)
          : [],
      );
      expect(held).toHaveLength(5);
      for (const path of held) {
        expect(existsSync(path)).toBe(true);
      }
      // The newest paste -- the fifth -- is the one that was held back.
      expect(named).toContain(held[4]!);
    } finally {
      server.stop();
      rmSync(imageRoot, { recursive: true, force: true });
    }
  });

  test('images already in history are omitted from the request, with a warning', async () => {
    const agent = new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-session-history',
    );
    await agent.setModel(TEXT_ONLY, ProvidersEnum.Nvidia);
    // A session resumed after a multimodal model: the image is in the context
    // but the active model is text-only.
    (agent as unknown as { messages: MessagesArray }).messages.push(IMAGE_MESSAGE);
    const client = stubClient(agent);

    const errors: string[] = [];
    agent.on(ContentType.error, (chunk: string) => errors.push(chunk));

    await agent.message({ role: Role.user, content: 'what colour was it?' });

    // The turn still runs -- the image is dropped from the outgoing request,
    // not from history, so switching back to a multimodal model restores it.
    expect(client.calls).toBe(1);
    expect(errors.join('')).toContain('omitted 1 image(s)');
    // History is not mutated: the image is still there for the user's record
    // and for a later switch back to a multimodal model. (Dropping it from the
    // outgoing request is the client's job, covered in client.test.ts.)
    const sent = client.sentMessages as { content: unknown }[];
    expect(sent.some((message) => Array.isArray(message.content))).toBe(true);
    const history = (agent as unknown as { messages: MessagesArray }).messages;
    expect(history.some((message) => Array.isArray(message.content))).toBe(true);
  });
});

describe('subagent tool results', () => {
  function sseResponse(payloads: Record<string, unknown>[]): Response {
    const body =
      payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join('') +
      'data: [DONE]\n\n';
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }

  test('collects every subagent reply and persists it as structured tool-result JSON', async () => {
    persistedMessages.length = 0;
    createdSessions.length = 0;
    deletedSessions.length = 0;
    subAgentEvents.length = 0;
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as {
          messages?: { role?: string; content?: unknown }[];
        };
        const messages = body.messages ?? [];

        if (messages.some((message) => message.role === 'tool')) {
          return sseResponse([
            {
              choices: [
                {
                  delta: { content: 'Parent received the subagent result.' },
                  finish_reason: 'stop',
                },
              ],
            },
          ]);
        }

        if (
          messages.some(
            (message) =>
              message.role === 'system' &&
              typeof message.content === 'string' &&
              message.content.includes('You are an Explore subagent.'),
          )
        ) {
          return sseResponse([
            {
              choices: [
                { delta: { reasoning_content: 'Inspecting the project.' }, finish_reason: null },
              ],
            },
            { choices: [{ delta: { content: 'Found ' }, finish_reason: null }] },
            { choices: [{ delta: { content: 'the answer.' }, finish_reason: 'stop' }] },
          ]);
        }

        const argumentsJson = JSON.stringify({
          name: 'project-scan',
          purpose: 'Explore',
          prompt: 'Inspect the project and report what you find.',
          model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
          reasoningEffort: 'none',
        });
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call-subagent',
                      type: 'function',
                      function: {
                        name: 'sub_agent',
                        arguments: argumentsJson,
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]);
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-subagent-result',
      );
      await agent.init();
      agent.on(WsEventTypes.subagent, (event: SubAgentEvent) => {
        subAgentEvents.push(event);
      });
      await agent.message({ role: Role.user, content: 'Delegate this to an Explore subagent.' });

      const storedToolMessage = persistedMessages.find(
        (message) => message.role === Role.tool && message.content.includes('call-subagent'),
      );
      expect(storedToolMessage).toBeDefined();

      // The CLI renders the run live from this stream: it opens with the name
      // and the prompt, carries the subagent's own prose and reasoning, and
      // closes exactly once so the view never shows a run as still going.
      const events = subAgentEvents.filter((event) => event.callId === 'call-subagent');
      expect(events[0]).toMatchObject({
        event: 'start',
        name: 'project-scan',
        purpose: 'Explore',
        prompt: 'Inspect the project and report what you find.',
      });
      expect(
        events
          .filter((event) => event.event === 'reasoning_content')
          .map((event) => event.content)
          .join(''),
      ).toBe('Inspecting the project.');
      expect(
        events
          .filter((event) => event.event === 'content')
          .map((event) => event.content)
          .join(''),
      ).toBe('Found the answer.');
      expect(events.at(-1)).toMatchObject({ event: 'end', success: true });
      expect(events.filter((event) => event.event === 'end')).toHaveLength(1);

      const toolRecord = JSON.parse(storedToolMessage!.content) as { content: string };
      const result = JSON.parse(toolRecord.content) as {
        name: string;
        purpose: string;
        prompt: string;
        model: string;
        reasoningEffort: string;
        content: string;
        reasoning: string;
        toolCalls: unknown[];
        toolResults: unknown[];
        errors: string[];
        completed: boolean;
        success: boolean;
      };
      expect(result.name).toBe('project-scan');
      expect(result.purpose).toBe('Explore');
      expect(result.prompt).toBe('Inspect the project and report what you find.');
      expect(result.model).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
      expect(result.reasoningEffort).toBe('none');
      expect(result.content).toBe('Found the answer.');
      expect(result.reasoning).toBe('Inspecting the project.');
      expect(result.toolCalls).toEqual([]);
      expect(result.toolResults).toEqual([]);
      expect(result.errors).toEqual([]);
      expect(result.completed).toBe(true);
      expect(result.success).toBe(true);

      // The subagent gets its own session row, with the parent session id kept
      // as `parentSessionId`.
      expect(createdSessions).toHaveLength(1);
      const subAgentSession = createdSessions[0]!;
      expect(subAgentSession.parentSessionId).toBe('test-session-subagent-result');
      expect(subAgentSession.id).not.toBe('test-session-subagent-result');
      expect(
        persistedMessages.some(
          (message) => message.sessionId === subAgentSession.id && message.role === Role.user,
        ),
      ).toBe(true);
      expect(
        persistedMessages.some(
          (message) => message.sessionId === subAgentSession.id && message.role === Role.assistant,
        ),
      ).toBe(true);
      expect(storedToolMessage?.sessionId).toBe('test-session-subagent-result');
      // Use-and-throw: the subagent session is deleted once its run is done.
      expect(deletedSessions).toEqual([subAgentSession.id]);
    } finally {
      server.stop();
    }
  });

  test('runs multiple subagent calls concurrently with Promise.allSettled', async () => {
    persistedMessages.length = 0;
    createdSessions.length = 0;
    deletedSessions.length = 0;
    let activeSubagentRequests = 0;
    let maxActiveSubagentRequests = 0;
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as {
          messages?: { role?: string; content?: unknown }[];
        };
        const messages = body.messages ?? [];

        if (messages.some((message) => message.role === 'tool')) {
          return sseResponse([
            {
              choices: [
                {
                  delta: { content: 'Parent received both subagent results.' },
                  finish_reason: 'stop',
                },
              ],
            },
          ]);
        }

        if (
          messages.some(
            (message) =>
              message.role === 'system' &&
              typeof message.content === 'string' &&
              message.content.includes('You are an Explore subagent.'),
          )
        ) {
          activeSubagentRequests += 1;
          maxActiveSubagentRequests = Math.max(maxActiveSubagentRequests, activeSubagentRequests);
          // Hold both subagent requests open so the test can prove they overlap.
          await new Promise((resolve) => setTimeout(resolve, 50));
          activeSubagentRequests -= 1;
          const prompt =
            [...messages].reverse().find((message) => message.role === 'user')?.content ?? '';
          return sseResponse([
            {
              choices: [
                { delta: { content: `Subagent finished: ${prompt}` }, finish_reason: 'stop' },
              ],
            },
          ]);
        }

        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call-subagent-1',
                      type: 'function',
                      function: {
                        name: 'sub_agent',
                        arguments: JSON.stringify({
                          name: 'first-task',
                          purpose: 'Explore',
                          prompt: 'first task',
                          model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
                          reasoningEffort: 'none',
                        }),
                      },
                    },
                    {
                      index: 1,
                      id: 'call-subagent-2',
                      type: 'function',
                      function: {
                        name: 'sub_agent',
                        arguments: JSON.stringify({
                          name: 'second-task',
                          purpose: 'Explore',
                          prompt: 'second task',
                          model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
                          reasoningEffort: 'none',
                        }),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]);
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-concurrent-subagents',
      );
      await agent.init();
      await agent.message({ role: Role.user, content: 'Run two subagents.' });

      // Both subagent sessions are created, used, and deleted.
      expect(createdSessions).toHaveLength(2);
      expect(deletedSessions).toHaveLength(2);
      expect([...deletedSessions].sort()).toEqual(
        [...createdSessions.map((session) => session.id)].sort(),
      );
      for (const session of createdSessions) {
        expect(session.parentSessionId).toBe('test-session-concurrent-subagents');
      }

      // Both structured results are persisted under the parent session.
      for (const [callId, prompt] of [
        ['call-subagent-1', 'first task'],
        ['call-subagent-2', 'second task'],
      ] as const) {
        const storedToolMessage = persistedMessages.find(
          (message) => message.role === Role.tool && message.content.includes(callId),
        );
        expect(storedToolMessage).toBeDefined();
        expect(storedToolMessage?.sessionId).toBe('test-session-concurrent-subagents');
        const toolRecord = JSON.parse(storedToolMessage!.content) as { content: string };
        const result = JSON.parse(toolRecord.content) as { content: string; success: boolean };
        expect(result.content).toBe(`Subagent finished: ${prompt}`);
        expect(result.success).toBe(true);
      }

      // The two subagent requests overlapped, proving they were not serialized.
      expect(maxActiveSubagentRequests).toBe(2);
    } finally {
      server.stop();
    }
  });

  test('a rejected subagent run still records a failed tool result', async () => {
    persistedMessages.length = 0;
    createdSessions.length = 0;
    deletedSessions.length = 0;
    subAgentEvents.length = 0;
    failNextSubagentSessionCreation = true;
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as {
          messages?: { role?: string; content?: unknown }[];
        };
        const messages = body.messages ?? [];

        if (messages.some((message) => message.role === 'tool')) {
          return sseResponse([
            {
              choices: [
                {
                  delta: { content: 'Parent handled both subagent outcomes.' },
                  finish_reason: 'stop',
                },
              ],
            },
          ]);
        }

        if (
          messages.some(
            (message) =>
              message.role === 'system' &&
              typeof message.content === 'string' &&
              message.content.includes('You are an Explore subagent.'),
          )
        ) {
          return sseResponse([
            {
              choices: [
                { delta: { content: 'Subagent finished: second task' }, finish_reason: 'stop' },
              ],
            },
          ]);
        }

        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call-subagent-rejected',
                      type: 'function',
                      function: {
                        name: 'sub_agent',
                        arguments: JSON.stringify({
                          name: 'first-task',
                          purpose: 'Explore',
                          prompt: 'first task',
                          model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
                          reasoningEffort: 'none',
                        }),
                      },
                    },
                    {
                      index: 1,
                      id: 'call-subagent-ok',
                      type: 'function',
                      function: {
                        name: 'sub_agent',
                        arguments: JSON.stringify({
                          name: 'second-task',
                          purpose: 'Explore',
                          prompt: 'second task',
                          model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
                          reasoningEffort: 'none',
                        }),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]);
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-subagent-rejection',
      );
      await agent.init();
      agent.on(WsEventTypes.subagent, (event: SubAgentEvent) => {
        subAgentEvents.push(event);
      });
      await agent.message({ role: Role.user, content: 'Run two subagents.' });

      // Only the second subagent got far enough to create a session.
      expect(createdSessions).toHaveLength(1);
      expect(deletedSessions).toHaveLength(1);

      // Both runs were announced and both were closed, the failed one with its
      // reason: the view must never be left showing a subagent as running.
      for (const callId of ['call-subagent-rejected', 'call-subagent-ok']) {
        const events = subAgentEvents.filter((event) => event.callId === callId);
        expect(events[0]).toMatchObject({ event: 'start' });
        expect(events.at(-1)).toMatchObject({ event: 'end' });
      }
      const rejected = subAgentEvents.filter((event) => event.callId === 'call-subagent-rejected');
      expect(rejected.at(-1)).toMatchObject({ event: 'end', success: false });
      expect(String(rejected.at(-1)?.error)).toContain('session creation failed');

      const rejectedResultMessage = persistedMessages.find(
        (message) =>
          message.role === Role.tool && message.content.includes('call-subagent-rejected'),
      );
      expect(rejectedResultMessage).toBeDefined();
      expect(rejectedResultMessage?.sessionId).toBe('test-session-subagent-rejection');
      const rejectedRecord = JSON.parse(rejectedResultMessage!.content) as {
        content: string;
        success: boolean;
      };
      expect(rejectedRecord.success).toBe(false);
      expect(rejectedRecord.content).toContain(
        'Subagent execution failed before producing a result',
      );
      expect(rejectedRecord.content).toContain('session creation failed');

      const okResultMessage = persistedMessages.find(
        (message) => message.role === Role.tool && message.content.includes('call-subagent-ok'),
      );
      expect(okResultMessage).toBeDefined();
      const okToolRecord = JSON.parse(okResultMessage!.content) as {
        content: string;
        success: boolean;
      };
      const okResult = JSON.parse(okToolRecord.content) as {
        content: string;
        success: boolean;
      };
      expect(okToolRecord.success).toBe(true);
      expect(okResult.success).toBe(true);
      expect(okResult.content).toBe('Subagent finished: second task');
    } finally {
      server.stop();
    }
  });

  test('a qwen subagent runs on its own model, effort and budget', async () => {
    persistedMessages.length = 0;
    createdSessions.length = 0;
    deletedSessions.length = 0;
    const requestBodies: Record<string, unknown>[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as Record<string, unknown>;
        requestBodies.push(body);
        const messages = (body.messages ?? []) as { role?: string; content?: unknown }[];

        if (messages.some((message) => message.role === 'tool')) {
          return sseResponse([
            {
              choices: [
                { delta: { content: 'Parent received the result.' }, finish_reason: 'stop' },
              ],
            },
          ]);
        }

        if (
          messages.some(
            (message) =>
              message.role === 'system' &&
              typeof message.content === 'string' &&
              message.content.includes('You are an Explore subagent.'),
          )
        ) {
          return sseResponse([
            { choices: [{ delta: { content: 'Found it.' }, finish_reason: 'stop' }] },
          ]);
        }

        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call-subagent-qwen',
                      type: 'function',
                      function: {
                        name: 'sub_agent',
                        arguments: JSON.stringify({
                          name: 'qwen-scan',
                          purpose: 'Explore',
                          prompt: 'Scan the project.',
                          model: 'qwen/qwen4-35b-a3b',
                          reasoningEffort: 'xhigh',
                        }),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]);
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-subagent-qwen',
      );
      await agent.init();
      await agent.message({ role: Role.user, content: 'Delegate this to a Qwen subagent.' });

      const storedToolMessage = persistedMessages.find(
        (message) => message.role === Role.tool && message.content.includes('call-subagent-qwen'),
      );
      expect(storedToolMessage).toBeDefined();
      const toolRecord = JSON.parse(storedToolMessage!.content) as { content: string };
      const result = JSON.parse(toolRecord.content) as {
        model: string;
        reasoningEffort: string;
        content: string;
        success: boolean;
      };
      expect(result.model).toBe('qwen/qwen4-35b-a3b');
      expect(result.reasoningEffort).toBe('xhigh');
      expect(result.content).toBe('Found it.');
      expect(result.success).toBe(true);

      // The subagent's own request carries the qwen model, its own max_tokens
      // budget and the effort it was asked for.
      const subagentBody = requestBodies.find((body) => body.model === 'qwen/qwen4-35b-a3b');
      expect(subagentBody).toBeDefined();
      expect(subagentBody!.max_tokens).toBe(65_536);
      expect(subagentBody!.reasoning_effort).toBe('xhigh');
    } finally {
      server.stop();
    }
  });
});

describe('view_image tool', () => {
  // A 1x1 transparent PNG.
  const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );

  function sse(payloads: Record<string, unknown>[]): string {
    return (
      payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join('') +
      'data: [DONE]\n\n'
    );
  }

  function toolCallReply(id: string, args: object): string {
    return sse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id,
                  type: 'function',
                  function: { name: 'view_image', arguments: JSON.stringify(args) },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]);
  }

  function textReply(text: string): string {
    return sse([{ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }]);
  }

  test('serves the image to the model as a user message after the tool result', async () => {
    persistedMessages.length = 0;
    const dir = mkdtempSync(join(tmpdir(), 'view-image-'));
    const imagePath = join(dir, 'pixel.png');
    writeFileSync(imagePath, PNG_1X1);

    const requestBodies: {
      messages?: { role?: string; content?: unknown }[];
      tools?: { function?: { name?: string } }[];
    }[] = [];

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as (typeof requestBodies)[number];
        requestBodies.push(body);
        const response =
          requestBodies.length === 1
            ? toolCallReply('call-view-1', { path: imagePath })
            : textReply('I see a single dark pixel.');
        return new Response(response, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-view-image',
      );
      await agent.message({ role: Role.user, content: 'what is in this image?' });

      expect(requestBodies).toHaveLength(2);
      // view_image is advertised to a multimodal model.
      expect(requestBodies[0]!.tools?.some((tool) => tool.function?.name === 'view_image')).toBe(
        true,
      );
      // The CLI-only isToolResult flag must never reach the provider.
      for (const body of requestBodies) {
        expect(JSON.stringify(body)).not.toContain('isToolResult');
      }

      const second = requestBodies[1]!.messages ?? [];
      const toolIndex = second.findIndex((message) => message.role === 'tool');
      const imageIndex = second.findIndex(
        (message) => message.role === 'user' && Array.isArray(message.content),
      );
      expect(toolIndex).toBeGreaterThanOrEqual(0);
      // The tool result is a plain status line — no image payload in it.
      expect(typeof second[toolIndex]!.content).toBe('string');
      expect(String(second[toolIndex]!.content)).toContain('Image loaded:');
      // The image follows the tool result as a user message.
      expect(imageIndex).toBeGreaterThan(toolIndex);
      const parts = second[imageIndex]!.content as {
        type: string;
        image_url?: { url: string };
        text?: string;
      }[];
      const imagePart = parts.find((part) => part.type === 'image_url');
      expect(imagePart?.image_url?.url.startsWith('data:image/png;base64,')).toBe(true);

      // Persisted history keeps both the tool record and the image message.
      const persistedTool = persistedMessages.find(
        (message) => message.role === Role.tool && message.content.includes('call-view-1'),
      );
      expect(persistedTool).toBeDefined();
      expect(JSON.parse(persistedTool!.content)).toMatchObject({
        success: true,
        tool_call_id: 'call-view-1',
      });
      const persistedImage = persistedMessages.find(
        (message) =>
          message.role === Role.user && message.content.includes('data:image/png;base64,'),
      );
      expect(persistedImage).toBeDefined();
    } finally {
      server.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an oversized image is refused and no image message is persisted', async () => {
    persistedMessages.length = 0;
    const dir = mkdtempSync(join(tmpdir(), 'view-image-big-'));
    const bigPath = join(dir, 'big.png');
    writeFileSync(bigPath, '');
    truncateSync(bigPath, 21 * 1024 * 1024);

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as { messages?: { role?: string }[] };
        const firstRequest = !(body.messages ?? []).some((message) => message.role === 'tool');
        const response = firstRequest
          ? toolCallReply('call-big', { path: bigPath })
          : textReply('could not view it');
        return new Response(response, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-view-image-big',
      );
      await agent.message({ role: Role.user, content: 'look at this huge file' });

      const record = persistedMessages.find(
        (message) => message.role === Role.tool && message.content.includes('call-big'),
      );
      expect(record).toBeDefined();
      const parsed = JSON.parse(record!.content) as { content: string; success: boolean };
      expect(parsed.success).toBe(false);
      expect(parsed.content).toContain('20 MB');
      // No image was injected into the history.
      expect(
        persistedMessages.some(
          (message) => message.role === Role.user && message.content.includes('data:image'),
        ),
      ).toBe(false);
    } finally {
      server.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('view_image is not offered to a text-only model', async () => {
    const sent: { tools?: { function?: { name?: string } }[] }[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        sent.push((await request.json()) as (typeof sent)[number]);
        return new Response(textReply('ok'), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-view-image-text-only',
      );
      await agent.setModel('nvidia/nemotron-3-ultra-550b-a55b', ProvidersEnum.Nvidia);
      await agent.message({ role: Role.user, content: 'hi' });

      expect(sent.length).toBeGreaterThan(0);
      expect(sent[0]!.tools?.some((tool) => tool.function?.name === 'view_image')).toBe(false);
    } finally {
      server.stop();
    }
  });
});

describe('MCP connections', () => {
  /** A stub MCP session: one tool, one canned outcome, records its calls. */
  class FakeMcpSession {
    static sessions: FakeMcpSession[] = [];
    closed = false;
    calls: { name: string; arguments: Record<string, unknown> }[] = [];
    async listTools() {
      return {
        tools: [
          {
            name: 'do_thing',
            description: 'does a thing',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      };
    }
    async callTool(params: { name: string; arguments: Record<string, unknown> }) {
      this.calls.push(params);
      return { content: [{ type: 'text', text: 'done' }] };
    }
    async close() {
      this.closed = true;
    }
  }

  /** Replaces the agent's connection manager with one on the stub factory. */
  function stubMcpManager(agent: InstanceType<typeof BabyPandaAgent>) {
    FakeMcpSession.sessions = [];
    const manager = new McpConnectionManager(async () => {
      const session = new FakeMcpSession();
      FakeMcpSession.sessions.push(session);
      return session;
    });
    (agent as unknown as { mcp: McpConnectionManager }).mcp = manager;
    return manager;
  }

  /** A temp project directory holding a local MCP config. */
  function localConfigDir(servers: Record<string, unknown>): string {
    const dir = mkdtempSync(join(tmpdir(), 'agent-mcp-'));
    mkdirSync(join(dir, '.babypanda'), { recursive: true });
    writeFileSync(
      join(dir, '.babypanda', 'mcp.json'),
      JSON.stringify({ mcpServers: servers }, null, 2),
    );
    return dir;
  }

  const stdioEntry = { command: 'node', args: ['server.js'], env: {} };

  beforeEach(() => {
    sessionUpdates.length = 0;
    sessionRow = { messagesCount: 0 };
  });

  test('init reconnects the persisted set and prunes servers gone from the config', async () => {
    const dir = localConfigDir({ kept: stdioEntry });
    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      sessionRow = {
        messagesCount: 0,
        mcpServers: JSON.stringify([
          { name: 'kept', scope: 'local' },
          { name: 'gone', scope: 'local' },
        ]),
      };
      const agent = new BabyPandaAgent(
        { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
        'test-session-mcp-restore',
      );
      const manager = stubMcpManager(agent);
      // The restore step of init(), driven directly: a full init() also walks
      // the instruction files up from cwd, which never terminates for a
      // temporary directory outside the home directory.
      await (
        agent as unknown as { restoreMcpConnections: () => Promise<void> }
      ).restoreMcpConnections();

      // The configured server is connected again; the pruned one is not.
      expect(manager.isConnected('kept')).toBe(true);
      expect(manager.isConnected('gone')).toBe(false);
      // The prune is persisted: the session row no longer names the server
      // that is no longer configured.
      const pruneUpdate = sessionUpdates.find((update) =>
        JSON.stringify(update.values['mcpServers']).includes('kept'),
      );
      expect(pruneUpdate).toBeDefined();
      expect(JSON.parse(pruneUpdate!.values['mcpServers'] as string)).toEqual([
        { name: 'kept', scope: 'local' },
      ]);
      // Status reflects both: connected, and nothing left of the gone server.
      const statuses = agent.getMcpStatuses();
      expect(statuses.find((status) => status.name === 'kept')?.status).toBe('connected');
      expect(statuses.some((status) => status.name === 'gone')).toBe(false);
    } finally {
      process.chdir(previousCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a session with no stored connections connects nothing', async () => {
    const dir = localConfigDir({ kept: stdioEntry });
    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      sessionRow = { messagesCount: 0, mcpServers: null };
      const agent = new BabyPandaAgent(
        { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
        'test-session-mcp-empty',
      );
      const manager = stubMcpManager(agent);
      await (
        agent as unknown as { restoreMcpConnections: () => Promise<void> }
      ).restoreMcpConnections();
      expect(manager.getConnectedNames()).toEqual([]);
      expect(sessionUpdates).toHaveLength(0);
    } finally {
      process.chdir(previousCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('connect/disconnect persist the connected set on the session row', async () => {
    const dir = localConfigDir({ kept: stdioEntry });
    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const agent = new BabyPandaAgent(
        { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
        'test-session-mcp-toggle',
      );
      const manager = stubMcpManager(agent);

      await agent.connectMcpServer('kept');
      expect(manager.isConnected('kept')).toBe(true);
      expect(JSON.parse(sessionUpdates.at(-1)!.values['mcpServers'] as string)).toEqual([
        { name: 'kept', scope: 'local' },
      ]);

      await agent.disconnectMcpServer('kept');
      expect(manager.isConnected('kept')).toBe(false);
      expect(JSON.parse(sessionUpdates.at(-1)!.values['mcpServers'] as string)).toEqual([]);

      // Connecting an unconfigured server fails without touching the row.
      const before = sessionUpdates.length;
      await expect(agent.connectMcpServer('nope')).rejects.toThrow('not configured');
      expect(sessionUpdates).toHaveLength(before);
    } finally {
      process.chdir(previousCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a connected server advertises its tools to the model on the next turn', async () => {
    const dir = localConfigDir({ kept: stdioEntry });
    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const agent = new BabyPandaAgent(
        { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
        'test-session-mcp-tools',
      );
      stubMcpManager(agent);
      await agent.connectMcpServer('kept');

      const sentTools: { function?: { name?: string } }[][] = [];
      agent.client.chatCompletion = (async (
        _messages: unknown,
        _model: unknown,
        _provider: unknown,
        _effort: unknown,
        tools: { function?: { name?: string } }[],
      ) => {
        sentTools.push(tools);
        return {
          response: {
            data: Readable.from([
              'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
              'data: [DONE]\n\n',
            ]),
          },
          systemError: false,
        };
      }) as unknown as typeof agent.client.chatCompletion;

      await agent.message({ role: Role.user, content: 'hi' });

      expect(sentTools.length).toBeGreaterThan(0);
      const names = sentTools[0]!.map((tool) => tool.function?.name);
      expect(names).toContain('mcp__kept__do_thing');
      // The builtin tools are still there.
      expect(names).toContain('shell');
    } finally {
      process.chdir(previousCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a tool call for a disconnected server returns an error result', async () => {
    const dir = localConfigDir({ kept: stdioEntry });
    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const agent = new BabyPandaAgent(
        { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
        'test-session-mcp-call',
      );
      stubMcpManager(agent);
      const result = await agent.callMcpTool('kept', 'do_thing', {});
      expect(result.success).toBe(false);
      expect(result.error).toBe('MCP server "kept" is not connected');
    } finally {
      process.chdir(previousCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('background shell', () => {
  function sse(payloads: Record<string, unknown>[]): string {
    return (
      payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join('') +
      'data: [DONE]\n\n'
    );
  }

  function toolCallReply(id: string, name: string, args: object): string {
    return sse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id,
                  type: 'function',
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]);
  }

  /** Waits until the log file holds the expected text. */
  async function waitForLog(logFilePath: string, expected: string): Promise<string> {
    const deadline = Date.now() + 10_000;
    let log = '';
    while (Date.now() < deadline) {
      log = await readFile(logFilePath, 'utf8');
      if (log.includes(expected)) return log;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`the log file never held "${expected}": ${log}`);
  }

  /** Waits until the process is really gone. */
  async function waitForProcessToExit(pid: number, timeoutMs = 10_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch {
        // ESRCH: the process is gone.
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  test('an async shell hands out a process id that kill_shell uses to stop it', async () => {
    persistedMessages.length = 0;
    let shellResult: { processId: string; pid: number; logFilePath: string } | undefined;

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as {
          messages?: { role?: string; content?: unknown }[];
        };
        const toolMessages = (body.messages ?? []).filter((message) => message.role === 'tool');

        if (toolMessages.length === 0) {
          return new Response(
            toolCallReply('call-async-shell', 'shell', {
              command: 'echo started; sleep 30',
              isAsync: true,
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          );
        }

        if (toolMessages.length === 1) {
          // The tool message carries the raw tool result.
          shellResult = JSON.parse(String(toolMessages[0]!.content)) as {
            processId: string;
            pid: number;
            logFilePath: string;
          };
          return new Response(
            toolCallReply('call-kill-shell', 'kill_shell', { processId: shellResult.processId }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          );
        }

        return new Response(
          sse([{ choices: [{ delta: { content: 'stopped' }, finish_reason: 'stop' }] }]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-async-shell',
      );
      // The shell command needs the user's permission. The decision arrives on
      // a later tick, the way it does over the websocket.
      agent.on(ContentType.permission, (permission: UserPermission) => {
        setTimeout(() => {
          void agent.setPermission(permission.toolCallId, true);
        }, 0);
      });

      await agent.message({ role: Role.user, content: 'run it in the background' });

      // The shell result carries the process id and the log file, and no
      // output: a background command reports through the log.
      expect(shellResult).toBeDefined();
      expect(shellResult!.processId).toBeString();
      expect(shellResult!.pid).toBeGreaterThan(0);
      expect(shellResult!.logFilePath).toContain(shellResult!.processId);
      expect(await waitForLog(shellResult!.logFilePath, 'started')).toContain('started');

      // kill_shell stopped the very process the shell call handed out.
      const killRecord = persistedMessages.find(
        (message) => message.role === Role.tool && message.content.includes('call-kill-shell'),
      );
      expect(killRecord).toBeDefined();
      const killResult = JSON.parse(killRecord!.content) as { content: string; success: boolean };
      expect(killResult.success).toBe(true);
      expect(killResult.content).toContain('Killed background shell process');

      // The command is really gone, not just reported as killed.
      expect(await waitForProcessToExit(shellResult!.pid)).toBe(true);
    } finally {
      server.stop();
    }
  });

  test('kill_shell reports an unknown process id as a tool error', async () => {
    persistedMessages.length = 0;

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as { messages?: { role?: string }[] };
        const firstRequest = !(body.messages ?? []).some((message) => message.role === 'tool');
        const response = firstRequest
          ? toolCallReply('call-kill-unknown', 'kill_shell', { processId: 'not-a-real-process' })
          : sse([{ choices: [{ delta: { content: 'nothing to kill' }, finish_reason: 'stop' }] }]);
        return new Response(response, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-kill-unknown',
      );
      await agent.message({ role: Role.user, content: 'kill it' });

      const record = persistedMessages.find(
        (message) => message.role === Role.tool && message.content.includes('call-kill-unknown'),
      );
      expect(record).toBeDefined();
      const result = JSON.parse(record!.content) as { content: string; success: boolean };
      expect(result.success).toBe(false);
      expect(result.content).toContain('No background shell process');
      expect(result.content).toContain('not-a-real-process');
    } finally {
      server.stop();
    }
  });

  test('a shell call with a process id writes to the running command', async () => {
    persistedMessages.length = 0;
    let shellResult: { processId: string; pid: number; logFilePath: string } | undefined;

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as {
          messages?: { role?: string; content?: unknown }[];
        };
        const toolMessages = (body.messages ?? []).filter((message) => message.role === 'tool');

        if (toolMessages.length === 0) {
          return new Response(
            toolCallReply('call-async-cat', 'shell', { command: 'cat', isAsync: true }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          );
        }

        if (toolMessages.length === 1) {
          shellResult = JSON.parse(String(toolMessages[0]!.content)) as {
            processId: string;
            pid: number;
            logFilePath: string;
          };
          return new Response(
            toolCallReply('call-write-shell', 'shell', {
              command: 'hello from the model',
              processId: shellResult.processId,
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          );
        }

        return new Response(
          sse([{ choices: [{ delta: { content: 'sent' }, finish_reason: 'stop' }] }]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-write-shell',
      );
      agent.on(ContentType.permission, (permission: UserPermission) => {
        setTimeout(() => {
          void agent.setPermission(permission.toolCallId, true);
        }, 0);
      });

      await agent.message({ role: Role.user, content: 'talk to the background process' });

      expect(shellResult).toBeDefined();

      // The command reached the running process: `cat` writes it back out, so
      // it shows up in the log file of the background command.
      const log = await waitForLog(shellResult!.logFilePath, 'hello from the model');
      expect(log).toContain('hello from the model');

      // The write is reported as such, with the log file to read.
      const record = persistedMessages.find(
        (message) => message.role === Role.tool && message.content.includes('call-write-shell'),
      );
      expect(record).toBeDefined();
      const result = JSON.parse(record!.content) as { content: string; success: boolean };
      expect(result.success).toBe(true);
      const written = JSON.parse(result.content) as {
        processId: string;
        logFilePath: string;
        wrote: string;
      };
      expect(written.processId).toBe(shellResult!.processId);
      expect(written.logFilePath).toBe(shellResult!.logFilePath);
      // The command is written as a whole line.
      expect(written.wrote).toBe('hello from the model\n');

      // The process is still running: the write did not stop it.
      expect(() => process.kill(shellResult!.pid, 0)).not.toThrow();
      agent.killBackgroundShellProcess(shellResult!.processId);
    } finally {
      server.stop();
    }
  });

  test('bypass mode runs a background command and writes to it without asking', async () => {
    persistedMessages.length = 0;
    const permissions: UserPermission[] = [];
    let shellResult: { processId: string; pid: number; logFilePath: string } | undefined;

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as {
          messages?: { role?: string; content?: unknown }[];
        };
        const toolMessages = (body.messages ?? []).filter((message) => message.role === 'tool');

        if (toolMessages.length === 0) {
          return new Response(
            toolCallReply('call-async-bypass', 'shell', { command: 'cat', isAsync: true }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          );
        }

        if (toolMessages.length === 1) {
          shellResult = JSON.parse(String(toolMessages[0]!.content)) as {
            processId: string;
            pid: number;
            logFilePath: string;
          };
          return new Response(
            toolCallReply('call-write-bypass', 'shell', {
              command: 'hello in bypass mode',
              processId: shellResult.processId,
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          );
        }

        return new Response(
          sse([{ choices: [{ delta: { content: 'sent' }, finish_reason: 'stop' }] }]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-bypass-background',
      );
      // Bypass mode: shell commands run without asking. A permission event
      // would still be granted below, so a regression shows up as a failed
      // assertion instead of as a hanging test.
      agent.setBypassPermissions(true);
      agent.on(ContentType.permission, (permission: UserPermission) => {
        permissions.push(permission);
        setTimeout(() => {
          void agent.setPermission(permission.toolCallId, true);
        }, 0);
      });

      await agent.message({ role: Role.user, content: 'run it and talk to it' });

      expect(shellResult).toBeDefined();
      // Neither the background command nor the write to it asked: bypass
      // mode grants a shell command as it comes.
      expect(permissions).toHaveLength(0);

      // The command really started, and the write really reached it: `cat`
      // writes back what it receives, so it shows up in the log file.
      const log = await waitForLog(shellResult!.logFilePath, 'hello in bypass mode');
      expect(log).toContain('hello in bypass mode');

      agent.killBackgroundShellProcess(shellResult!.processId);
    } finally {
      server.stop();
    }
  });

  test('a shell call with an unknown process id is refused', async () => {
    persistedMessages.length = 0;
    const permissions: UserPermission[] = [];

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as { messages?: { role?: string }[] };
        const firstRequest = !(body.messages ?? []).some((message) => message.role === 'tool');
        const response = firstRequest
          ? toolCallReply('call-write-unknown', 'shell', {
              command: 'ls',
              processId: 'not-a-real-process',
            })
          : sse([{ choices: [{ delta: { content: 'nothing happened' }, finish_reason: 'stop' }] }]);
        return new Response(response, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    try {
      const agent = new BabyPandaAgent(
        { url: `http://127.0.0.1:${server.port}/v1/chat/completions`, apikey: 'test-key' },
        'test-session-write-unknown',
      );
      agent.on(ContentType.permission, (permission: UserPermission) => {
        permissions.push(permission);
      });

      await agent.message({ role: Role.user, content: 'talk to it' });

      const record = persistedMessages.find(
        (message) => message.role === Role.tool && message.content.includes('call-write-unknown'),
      );
      expect(record).toBeDefined();
      const result = JSON.parse(record!.content) as { content: string; success: boolean };
      expect(result.success).toBe(false);
      expect(result.content).toContain('No background shell process');
      expect(result.content).toContain('not-a-real-process');
      // The error says how to start a command, so a model that filled the
      // process id in with a made-up value recovers in one step.
      expect(result.content).toContain('Leave the process id out to start a new command');
      // There is nothing to approve: the process does not exist.
      expect(permissions).toHaveLength(0);
    } finally {
      server.stop();
    }
  });
});

describe('shell permission bypass', () => {
  type RequestToolPermission = (permission: UserPermission) => Promise<boolean>;
  const requestToolPermission = (agent: InstanceType<typeof BabyPandaAgent>): RequestToolPermission =>
    (
      agent as unknown as { requestToolPermission: RequestToolPermission }
    ).requestToolPermission.bind(agent);

  const permissionRequest = (toolCallId: string): UserPermission => ({
    toolCallId,
    permission: false,
    content: 'echo hi',
  });

  const waiterCount = (agent: InstanceType<typeof BabyPandaAgent>) =>
    (agent as unknown as { permissionWaiters: Map<string, unknown> }).permissionWaiters.size;

  const createSubAgentDouble = () => ({
    setPermission: mock(() => {}),
    setAllowAlwaysTrue: mock(() => {}),
    setBypassPermissions: mock(() => {}),
  });

  const newAgent = (sessionId: string): InstanceType<typeof BabyPandaAgent> =>
    new BabyPandaAgent(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      sessionId,
    );

  test('prompts by default: emits a permission event and waits', async () => {
    const agent = newAgent('test-session-bypass-default');
    const emitted: UserPermission[] = [];
    agent.on(ContentType.permission, (permission: UserPermission) => emitted.push(permission));

    const promise = requestToolPermission(agent)(permissionRequest('call-default'));

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.toolCallId).toBe('call-default');
    expect(waiterCount(agent)).toBe(1);

    agent.setPermission('call-default', true);
    await expect(promise).resolves.toBe(true);
    expect(waiterCount(agent)).toBe(0);
  });

  test('bypass on resolves immediately without emitting a permission event', async () => {
    const agent = newAgent('test-session-bypass-on');
    agent.setBypassPermissions(true);
    let emitted = false;
    agent.on(ContentType.permission, () => {
      emitted = true;
    });

    await expect(requestToolPermission(agent)(permissionRequest('call-bypass'))).resolves.toBe(
      true,
    );
    expect(emitted).toBe(false);
    expect(waiterCount(agent)).toBe(0);
  });

  test('enabling bypass resolves an already-pending waiter as granted', async () => {
    const agent = newAgent('test-session-bypass-enable');
    const promise = requestToolPermission(agent)(permissionRequest('call-pending'));
    expect(waiterCount(agent)).toBe(1);

    agent.setBypassPermissions(true);

    await expect(promise).resolves.toBe(true);
    expect(waiterCount(agent)).toBe(0);
  });

  test('disabling bypass restores prompting and leaves pending waiters alone', async () => {
    const agent = newAgent('test-session-bypass-off');
    agent.setBypassPermissions(true);
    agent.setBypassPermissions(false);

    let emitted: UserPermission | undefined;
    agent.on(ContentType.permission, (permission: UserPermission) => {
      emitted = permission;
    });
    const promise = requestToolPermission(agent)(permissionRequest('call-off'));

    expect(emitted?.toolCallId).toBe('call-off');
    // Toggling off must not resolve a pending waiter on its own.
    agent.setBypassPermissions(false);
    const settled = await Promise.race([
      promise.then(() => 'resolved' as const),
      Promise.resolve('pending' as const),
    ]);
    expect(settled).toBe('pending');

    agent.setPermission('call-off', false);
    await expect(promise).resolves.toBe(false);
  });

  test('propagating enable then disable reaches every active subagent', () => {
    const agent = newAgent('test-session-bypass-propagation');
    const subAgent = createSubAgentDouble();
    agent.registerActiveSubAgent(subAgent);
    // Registering while off replays the current (false) state.
    expect(subAgent.setBypassPermissions).toHaveBeenLastCalledWith(false);

    agent.setBypassPermissions(true);
    expect(subAgent.setBypassPermissions).toHaveBeenLastCalledWith(true);

    agent.setBypassPermissions(false);
    expect(subAgent.setBypassPermissions).toHaveBeenLastCalledWith(false);
  });

  test('a subagent registered after bypass was enabled immediately inherits it', () => {
    const agent = newAgent('test-session-bypass-late-register');
    agent.setBypassPermissions(true);

    const subAgent = createSubAgentDouble();
    agent.registerActiveSubAgent(subAgent);

    expect(subAgent.setBypassPermissions).toHaveBeenCalledTimes(1);
    expect(subAgent.setBypassPermissions).toHaveBeenCalledWith(true);
  });

  test('a subagent registered while bypass is off inherits false', () => {
    const agent = newAgent('test-session-bypass-register-off');
    const subAgent = createSubAgentDouble();
    agent.registerActiveSubAgent(subAgent);
    expect(subAgent.setBypassPermissions).toHaveBeenCalledWith(false);
  });

  test('getModelState reflects the bypass toggle', () => {
    const agent = newAgent('test-session-bypass-model-state');
    expect(agent.getModelState().bypassPermissions).toBe(false);

    agent.setBypassPermissions(true);
    expect(agent.getModelState().bypassPermissions).toBe(true);

    agent.setBypassPermissions(false);
    expect(agent.getModelState().bypassPermissions).toBe(false);
  });

  test('always allow still suppresses prompts and stays separate from bypass', async () => {
    const agent = newAgent('test-session-always-allow');
    let emitted = false;
    agent.on(ContentType.permission, () => {
      emitted = true;
    });

    // Toggling bypass off must not weaken a previous Always Allow.
    agent.setBypassPermissions(true);
    agent.setBypassPermissions(false);
    agent.setAllowAlwaysTrue();

    await expect(requestToolPermission(agent)(permissionRequest('call-always'))).resolves.toBe(
      true,
    );
    expect(emitted).toBe(false);
    expect(agent.getModelState().bypassPermissions).toBe(false);
  });
});
