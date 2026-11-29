import { describe, expect, test } from 'bun:test';
import { ReasoningEffort, Role, type MessagesArray } from '@baby-panda/types';
import { toProviderMessages, BabyPandaClient } from './client';
import { ProvidersEnum } from './config/models';

const IMAGE = 'data:image/png;base64,AAA=';

const MODEL = 'minimaxai/minimax-m3.1-flash';
const MESSAGES: MessagesArray = [{ role: Role.user, content: 'hi' }];

/** Starts a local mock server; never touches the real NVIDIA API. */
function startMockServer(handler: (req: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ port: 0, fetch: handler });
  return { server, baseUrl: `http://127.0.0.1:${server.port}` };
}

/** Collects a response stream and parses its `data:` SSE lines like the agent does. */
async function readSseReply(
  stream: unknown,
): Promise<{ content: string; finishReason: string | null }> {
  const body = await new Promise<string>((resolve, reject) => {
    let text = '';
    const readable = stream as NodeJS.ReadableStream;
    readable.on('data', (chunk: Buffer | string) => {
      text += typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
    });
    readable.on('end', () => resolve(text));
    readable.on('error', reject);
  });
  let content = '';
  let finishReason: string | null = null;
  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') continue;
    const json = JSON.parse(payload) as {
      choices?: { delta?: { content?: string }; finish_reason?: string | null }[];
    };
    const choice = json.choices?.[0];
    if (typeof choice?.delta?.content === 'string') content += choice.delta.content;
    if (choice?.finish_reason != null) finishReason = choice.finish_reason;
  }
  return { content, finishReason };
}

function queued202(requestId: string, status: string): Response {
  return new Response('{}', {
    status: 202,
    headers: {
      'content-type': 'application/json',
      'nvcf-reqid': requestId,
      'nvcf-status': status,
    },
  });
}

describe('toProviderMessages', () => {
  test('text-only messages pass through unchanged', () => {
    const messages: MessagesArray = [
      { role: Role.system, content: 'sys' },
      { role: Role.user, content: 'hello' },
    ];
    const converted = toProviderMessages(messages, true, 'm');
    expect(converted).toHaveLength(2);
    expect(converted[0]).toEqual({ role: Role.system, content: 'sys' });
    expect(converted[1]).toEqual({ role: Role.user, content: 'hello' });
  });

  test('image parts become OpenAI image_url parts for multimodal models', () => {
    const messages: MessagesArray = [
      {
        role: Role.user,
        content: [
          { type: 'text', text: 'look [image: image-1.png]' },
          { type: 'image', image: IMAGE },
        ],
      },
    ];
    expect(toProviderMessages(messages, true, 'm')).toEqual([
      {
        role: Role.user,
        content: [
          { type: 'text', text: 'look [image: image-1.png]' },
          { type: 'image_url', image_url: { url: IMAGE } },
        ],
      },
    ]);
  });

  test('a non-multimodal model rejects images with a readable error', () => {
    const messages: MessagesArray = [
      { role: Role.user, content: [{ type: 'image', image: IMAGE }] },
    ];
    expect(() => toProviderMessages(messages, false, 'text-only-model')).toThrow(
      /text-only-model does not support image input/,
    );
  });

  test('non-user messages are never rewritten, even with array content', () => {
    const messages = [
      { role: Role.system, content: 'sys' },
      { role: Role.user, content: [{ type: 'image', image: IMAGE }] },
    ] as MessagesArray;
    const converted = toProviderMessages(messages, true, 'm') as unknown[];
    expect(converted[0]).toEqual({ role: Role.system, content: 'sys' });
  });
});

describe('BabyPandaClient HTTP 202 (queued) handling', () => {
  function chatCompletion(client: BabyPandaClient) {
    return client.chatCompletion(MESSAGES, MODEL, ProvidersEnum.Nvidia, ReasoningEffort.low);
  }

  test('polls /v1/status/{id} until fulfilled and returns the SSE-normalized reply', async () => {
    let postCount = 0;
    let pollCount = 0;
    const { server, baseUrl } = startMockServer((req) => {
      const url = new URL(req.url);
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        postCount += 1;
        return queued202('req-abc', 'pending');
      }
      if (req.method === 'GET' && url.pathname === '/v1/status/req-abc') {
        pollCount += 1;
        if (pollCount < 3) return queued202('req-abc', 'pending');
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-1',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'hello from the queue' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json', 'nvcf-status': 'fulfilled' },
          },
        );
      }
      return new Response('not found', { status: 404 });
    });
    try {
      const client = new BabyPandaClient(
        { url: `${baseUrl}/v1/chat/completions`, apikey: 'test-key' },
        'test-session',
      );
      client.statusPollInitialDelayMs = 1;
      client.statusPollMaxDelayMs = 2;
      const result = await chatCompletion(client);
      expect(result.systemError).toBeFalsy();
      expect(postCount).toBe(1);
      expect(pollCount).toBe(3);
      const reply = await readSseReply(result.response?.data);
      expect(reply.content).toBe('hello from the queue');
      expect(reply.finishReason).toBe('stop');
    } finally {
      server.stop();
    }
  });

  test('a router-level 404 on the status route means bounded re-POSTs and an honest error', async () => {
    let postCount = 0;
    let pollCount = 0;
    const { server, baseUrl } = startMockServer((req) => {
      const url = new URL(req.url);
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        postCount += 1;
        return queued202('req-xyz', 'queued-in-progress');
      }
      if (req.method === 'GET' && url.pathname.startsWith('/v1/status/')) {
        pollCount += 1;
        // router-level miss, byte-identical to any unknown route (Go router)
        return new Response('404 page not found', {
          status: 404,
          headers: { 'content-type': 'text/plain' },
        });
      }
      return new Response('not found', { status: 404 });
    });
    try {
      const client = new BabyPandaClient(
        { url: `${baseUrl}/v1/chat/completions`, apikey: 'test-key' },
        'test-session',
      );
      client.queuedRetryDelayMs = 1;
      client.statusPollInitialDelayMs = 1;
      const result = await chatCompletion(client);
      expect(result.systemError).toBe(true);
      // maxRetrys (3) retries + the initial POST: bounded, never infinite
      expect(postCount).toBe(4);
      // the route was probed once and the verdict cached for this client
      expect(pollCount).toBe(1);
      const message = String(result.error);
      expect(message).toContain('queued-in-progress');
      expect(message).toContain('/v1/status/');
      expect(message).toContain('req-xyz');
    } finally {
      server.stop();
    }
  });

  test('a queued request that ends with HTTP 422 surfaces as a system error', async () => {
    let postCount = 0;
    const { server, baseUrl } = startMockServer((req) => {
      const url = new URL(req.url);
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        postCount += 1;
        return queued202('req-422', 'pending');
      }
      if (req.method === 'GET' && url.pathname === '/v1/status/req-422') {
        return new Response(JSON.stringify({ error: 'invocation failed' }), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });
    try {
      const client = new BabyPandaClient(
        { url: `${baseUrl}/v1/chat/completions`, apikey: 'test-key' },
        'test-session',
      );
      client.statusPollInitialDelayMs = 1;
      const result = await chatCompletion(client);
      expect(result.systemError).toBe(true);
      expect(postCount).toBe(1);
      expect(String(result.error)).toContain('HTTP 422');
    } finally {
      server.stop();
    }
  });

  test('a normal 200 SSE stream parses exactly as before (no polling)', async () => {
    let postCount = 0;
    let pollCount = 0;
    const sse =
      'data: {"choices":[{"delta":{"content":"he"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"llo"},"finish_reason":"stop"}]}\n\n' +
      'data: [DONE]\n\n';
    const { server, baseUrl } = startMockServer((req) => {
      const url = new URL(req.url);
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        postCount += 1;
        return new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream', 'nvcf-status': 'fulfilled' },
        });
      }
      if (req.method === 'GET') {
        pollCount += 1;
        return new Response('{}', { status: 202 });
      }
      return new Response('not found', { status: 404 });
    });
    try {
      const client = new BabyPandaClient(
        { url: `${baseUrl}/v1/chat/completions`, apikey: 'test-key' },
        'test-session',
      );
      const result = await chatCompletion(client);
      expect(result.systemError).toBeFalsy();
      expect(postCount).toBe(1);
      expect(pollCount).toBe(0);
      const reply = await readSseReply(result.response?.data);
      expect(reply.content).toBe('hello');
      expect(reply.finishReason).toBe('stop');
    } finally {
      server.stop();
    }
  });
});
