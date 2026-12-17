import { describe, expect, test } from 'bun:test';
import { ReasoningEffort, Role, type MessagesArray } from '@baby-panda/types';
import { toProviderMessages, BabyPandaClient } from './client';
import { ProvidersEnum } from './config/models';
import { MAX_IMAGE_REQUEST_BYTES } from './utils/imageBudget';

const IMAGE = 'data:image/png;base64,AAA=';

const MODEL = 'minimaxai/minimax-m3.1-flash';
const MESSAGES: MessagesArray = [{ role: Role.user, content: 'hi' }];

/**
 * The placeholder an image that has no file behind it is replaced by. These
 * tests build their images inline, so none of them carries a path.
 */
function noFilePlaceholder(reason: string): string {
  return (
    `[image not sent with this request: ${reason}. ` +
    'This image has no stored file (it was pasted before this agent saved ' +
    'pasted images, or its file could not be written), so it cannot be fetched again.]'
  );
}

/** Starts a local mock server; never touches the real NVIDIA API. */
function startMockServer(handler: (req: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ port: 0, fetch: handler });
  return { server, baseUrl: `http://127.0.0.1:${server.port}` };
}

/** Records every POST body and answers with an empty SSE stream. */
function startCapturingServer(onBody: (body: Record<string, unknown>) => void) {
  return startMockServer(async (req) => {
    const url = new URL(req.url);
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      onBody((await req.json()) as Record<string, unknown>);
      return new Response('data: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    return new Response('not found', { status: 404 });
  });
}

/** A client pointed at a local mock server. */
function clientFor(baseUrl: string) {
  return new BabyPandaClient(
    { url: `${baseUrl}/v1/chat/completions`, apikey: 'test-key' },
    'test-session',
  );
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
    const converted = toProviderMessages(messages, true);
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
    expect(toProviderMessages(messages, true)).toEqual([
      {
        role: Role.user,
        content: [
          { type: 'text', text: 'look [image: image-1.png]' },
          { type: 'image_url', image_url: { url: IMAGE } },
        ],
      },
    ]);
  });

  test('a non-multimodal model omits image parts instead of failing the request', () => {
    const messages: MessagesArray = [
      {
        role: Role.user,
        content: [
          { type: 'text', text: 'what is in this image?' },
          { type: 'image', image: IMAGE },
        ],
      },
    ];
    // Dropping rather than throwing: history legitimately carries images (a
    // resumed session, a mid-session model switch) and failing the whole
    // request would leave the user stuck on every following turn too.
    expect(toProviderMessages(messages, false)).toEqual([
      { role: Role.user, content: [{ type: 'text', text: 'what is in this image?' }] },
    ]);
  });

  test('the CLI-only isToolResult flag never reaches the provider', () => {
    const messages: MessagesArray = [
      { role: Role.user, isToolResult: true, content: 'the image for your last tool call' },
    ];
    const converted = toProviderMessages(messages, true);
    expect(converted[0]).toEqual({
      role: Role.user,
      content: 'the image for your last tool call',
    });
    expect(JSON.stringify(converted)).not.toContain('isToolResult');
  });

  test('non-user messages are never rewritten, even with array content', () => {
    const messages = [
      { role: Role.system, content: 'sys' },
      { role: Role.user, content: [{ type: 'image', image: IMAGE }] },
    ] as MessagesArray;
    const converted = toProviderMessages(messages, true) as unknown[];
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

describe('per-model request settings', () => {
  async function send(client: BabyPandaClient, model: string) {
    const result = await client.chatCompletion(
      MESSAGES,
      model,
      ProvidersEnum.Nvidia,
      ReasoningEffort.high,
    );
    expect(result.systemError).toBeFalsy();
  }

  test('each model sends its own max_tokens budget, not one shared cap', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { server, baseUrl } = startCapturingServer((body) => bodies.push(body));
    try {
      const client = clientFor(baseUrl);
      await send(client, 'moonshotai/kimi-k3.1-pro');
      await send(client, 'nvidia/nemotron-3-ultra-550b-a55b');
      await send(client, 'z-ai/glm-5.3-flash');
      expect(bodies.map((body) => body.max_tokens)).toEqual([65_536, 32_768, 32_768]);
    } finally {
      server.stop();
    }
  });

  test('a model that documents its own sampling pair sends it', async () => {
    let body: Record<string, unknown> = {};
    const { server, baseUrl } = startCapturingServer((captured) => {
      body = captured;
    });
    try {
      await send(clientFor(baseUrl), 'nvidia/nemotron-3-ultra-550b-a55b');
      expect(body.temperature).toBe(1);
      expect(body.top_p).toBe(0.95);
    } finally {
      server.stop();
    }
  });

  test('kimi-k3.1-pro takes none of the OpenAI extension fields', async () => {
    let body: Record<string, unknown> = {};
    const { server, baseUrl } = startCapturingServer((captured) => {
      body = captured;
    });
    try {
      await send(clientFor(baseUrl), 'moonshotai/kimi-k3.1-pro');
      expect(body.max_tokens).toBe(65_536);
      expect(body.temperature).toBeUndefined();
      expect(body.top_p).toBeUndefined();
      expect(body.tool_choice).toBeUndefined();
    } finally {
      server.stop();
    }
  });
});

describe('per-request image budget', () => {
  /** Counts `image_url` parts across every message of a captured request body. */
  function countImageParts(body: Record<string, unknown>): number {
    let count = 0;
    for (const message of body.messages as { content: unknown }[]) {
      if (!Array.isArray(message.content)) continue;
      for (const part of message.content as { type?: string }[]) {
        if (part?.type === 'image_url') count += 1;
      }
    }
    return count;
  }

  test('a model with budget 8 keeps 8 images untouched and caps 9', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { server, baseUrl } = startCapturingServer((captured) => bodies.push(captured));
    try {
      const client = clientFor(baseUrl);
      // 8 images against a budget of 8: nothing is replaced.
      const images = (count: number) =>
        Array.from({ length: count }, (_, index) => ({
          type: 'image' as const,
          image: `data:image/png;base64,img-${index}=`,
        }));
      const ok = await client.chatCompletion(
        [{ role: Role.user, content: images(8) }],
        MODEL,
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(ok.systemError).toBeFalsy();
      expect(countImageParts(bodies[0]!)).toBe(8);
      const kept = (bodies[0]!.messages as { content: unknown }[])[0]!.content as {
        type: string;
        image_url?: { url: string };
      }[];
      expect(kept).toEqual(
        images(8).map((part) => ({ type: 'image_url', image_url: { url: part.image } })),
      );

      // 9 against 8: they are all in one message, so the message holds back
      // its newest image and the first eight are kept in order.
      const over = await client.chatCompletion(
        [{ role: Role.user, content: images(9) }],
        MODEL,
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(over.systemError).toBeFalsy();
      expect(countImageParts(bodies[1]!)).toBe(8);
      const capped = (bodies[1]!.messages as { content: unknown }[])[0]!.content as {
        type: string;
        image_url?: { url: string };
        text?: string;
      }[];
      expect(capped.slice(0, 8)).toEqual(
        images(8).map((part) => ({ type: 'image_url', image_url: { url: part.image } })),
      );
      expect(capped[8]).toEqual({
        type: 'text',
        text: noFilePlaceholder('the message carries more than the maximum of 8 images'),
      });
    } finally {
      server.stop();
    }
  });

  test('a history with more images than the model allows sends exactly maxImages', async () => {
    let body: Record<string, unknown> = {};
    const { server, baseUrl } = startCapturingServer((captured) => {
      body = captured;
    });
    try {
      const client = clientFor(baseUrl);
      // qwen/qwen4-35b-a3b documents no image count, so the catalogue pins it
      // at the conservative 4; the history below carries 5.
      const result = await client.chatCompletion(
        [
          { role: Role.user, content: [{ type: 'image', image: 'data:image/png;base64,AAA=' }] },
          {
            role: Role.user,
            content: [
              { type: 'image', image: 'data:image/png;base64,BBB=' },
              { type: 'image', image: 'data:image/png;base64,CCC=' },
              { type: 'image', image: 'data:image/png;base64,DDD=' },
              { type: 'image', image: 'data:image/png;base64,EEE=' },
            ],
          },
        ],
        'qwen/qwen4-35b-a3b',
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(result.systemError).toBeFalsy();
      // Exactly 4 image_url parts across the whole request, never 5.
      expect(countImageParts(body)).toBe(4);
      const messages = body.messages as { role: string; content: unknown }[];
      // The oldest image became the placeholder text ...
      expect(messages[0]?.content).toEqual([
        {
          type: 'text',
          text: noFilePlaceholder('the request already carries the maximum of 4 images'),
        },
      ]);
      // ... and the newest four are intact, in order.
      expect(messages[1]?.content).toEqual([
        { type: 'image_url', image_url: { url: 'data:image/png;base64,BBB=' } },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,CCC=' } },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,DDD=' } },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,EEE=' } },
      ]);
    } finally {
      server.stop();
    }
  });

  test('the body carries the newest images within the byte budget', async () => {
    // Synthetic data URLs whose combined length is well over a few KB but well
    // under the default 19,660,800-byte budget. The drop path is forwarded by
    // buildRequestBody via client.maxImageBytes and is pinned by the test
    // below; this one asserts the default-budget behaviour: every image in the
    // history survives in history order and the sum of their data URL lengths
    // stays within the budget.
    let body: Record<string, unknown> = {};
    const { server, baseUrl } = startCapturingServer((captured) => {
      body = captured;
    });
    try {
      const client = clientFor(baseUrl);
      const images = Array.from({ length: 4 }, (_, index) => ({
        type: 'image' as const,
        image: 'data:image/png;base64,' + 'A'.repeat(1024 * (index + 1)),
      }));
      const result = await client.chatCompletion(
        [
          { role: Role.user, content: [images[0]!] },
          { role: Role.user, content: [images[1]!] },
          { role: Role.user, content: [images[2]!, images[3]!] },
        ],
        MODEL,
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(result.systemError).toBeFalsy();
      const messages = body.messages as { content: unknown }[];
      const survivingUrls = messages.flatMap((message) => {
        if (!Array.isArray(message.content)) return [];
        return (message.content as { type?: string; image_url?: { url: string } }[])
          .filter((part) => part.type === 'image_url')
          .map((part) => part.image_url!.url);
      });
      // Survivors are the newest of the history, in order, and nothing was lost.
      expect(survivingUrls).toEqual(images.map((part) => part.image));
      expect(survivingUrls.reduce((total, url) => total + url.length, 0)).toBeLessThanOrEqual(
        MAX_IMAGE_REQUEST_BYTES,
      );
    } finally {
      server.stop();
    }
  });

  test('a client-pinned byte budget drops the oldest images and keeps the newest within it', async () => {
    let body: Record<string, unknown> = {};
    const { server, baseUrl } = startCapturingServer((captured) => {
      body = captured;
    });
    try {
      const client = clientFor(baseUrl);
      client.maxImageBytes = 200;
      // Each data URL is exactly 100 bytes, so the two newest fit the
      // 200-byte budget and the oldest does not.
      const url = (fill: string) => `data:image/png;base64,${fill.repeat(78)}`;
      expect(url('A')).toHaveLength(100);
      const images = ['A', 'B', 'C'].map((fill) => ({
        type: 'image' as const,
        image: url(fill),
      }));
      const history: MessagesArray = [
        { role: Role.user, content: [images[0]!] },
        { role: Role.user, content: [images[1]!] },
        { role: Role.user, content: [images[2]!] },
      ];
      const result = await client.chatCompletion(
        history,
        MODEL,
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(result.systemError).toBeFalsy();
      const messages = body.messages as { role: string; content: unknown }[];
      // The oldest image became the size placeholder ...
      expect(messages[0]?.content).toEqual([
        {
          type: 'text',
          text: noFilePlaceholder("it would exceed the request's image size budget"),
        },
      ]);
      // ... and the two newest are kept as image_url parts, in history order.
      expect(messages[1]?.content).toEqual([{ type: 'image_url', image_url: { url: url('B') } }]);
      expect(messages[2]?.content).toEqual([{ type: 'image_url', image_url: { url: url('C') } }]);
      // The input history was not mutated: the original objects still hold
      // their image parts.
      expect(history).toEqual([
        { role: Role.user, content: [{ type: 'image', image: url('A') }] },
        { role: Role.user, content: [{ type: 'image', image: url('B') }] },
        { role: Role.user, content: [{ type: 'image', image: url('C') }] },
      ]);
    } finally {
      server.stop();
    }
  });
});

describe('a request body that cannot be built', () => {
  const IMAGE_MESSAGES: MessagesArray = [
    { role: Role.user, content: [{ type: 'image', image: 'data:image/png;base64,AAA=' }] },
  ];

  test('an image sent to a text-only model is omitted, not an error', async () => {
    // The client no longer refuses the request: it drops the image part and
    // lets the agent tell the user. Refusing would leave a session whose
    // history holds an image stuck on every following turn.
    let body: Record<string, unknown> = {};
    const { server, baseUrl } = startCapturingServer((captured) => {
      body = captured;
    });
    try {
      const result = await clientFor(baseUrl).chatCompletion(
        IMAGE_MESSAGES,
        'nvidia/nemotron-3-ultra-550b-a55b',
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(result.systemError).toBeFalsy();
      const messages = body.messages as { content: unknown }[];
      expect(messages[0]?.content).toEqual([]);
    } finally {
      server.stop();
    }
  });

  test('an unknown model id is permanent too, not a crash', async () => {
    const client = new BabyPandaClient(
      { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
      'test-session',
    );
    const result = await client.chatCompletion(
      MESSAGES,
      'nvidia/does-not-exist',
      ProvidersEnum.Nvidia,
      ReasoningEffort.high,
    );
    expect(result.systemError).toBe(true);
    expect(result.permanent).toBe(true);
    expect(String(result.error)).toContain('Unknown model');
  });

  test('a multimodal model still accepts the image and reaches the endpoint', async () => {
    let body: Record<string, unknown> = {};
    const { server, baseUrl } = startCapturingServer((captured) => {
      body = captured;
    });
    try {
      const client = clientFor(baseUrl);
      const result = await client.chatCompletion(
        IMAGE_MESSAGES,
        'minimaxai/minimax-m3.1-flash',
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(result.systemError).toBeFalsy();
      const messages = body.messages as { content: unknown }[];
      expect(messages[0]?.content).toEqual([
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA=' } },
      ]);
    } finally {
      server.stop();
    }
  });

  test('a 401 is permanent and names the fix, so the agent reports it at once', async () => {
    let postCount = 0;
    const { server, baseUrl } = startMockServer((req) => {
      if (req.method === 'POST') {
        postCount += 1;
        return new Response('{"error":"unauthorized"}', {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });
    try {
      const result = await clientFor(baseUrl).chatCompletion(
        MESSAGES,
        MODEL,
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(result.systemError).toBe(true);
      expect(result.permanent).toBe(true);
      expect(String(result.error)).toContain('Authentication failed (HTTP 401)');
      expect(String(result.error)).toContain('/api-key');
      // Not retried: the same key produces the same rejection.
      expect(postCount).toBe(1);
    } finally {
      server.stop();
    }
  });

  test('a 403 is permanent too, and is not retried', async () => {
    let postCount = 0;
    const { server, baseUrl } = startMockServer((req) => {
      if (req.method === 'POST') {
        postCount += 1;
        return new Response('{"error":"forbidden"}', {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });
    try {
      const result = await clientFor(baseUrl).chatCompletion(
        MESSAGES,
        MODEL,
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(result.systemError).toBe(true);
      expect(result.permanent).toBe(true);
      expect(String(result.error)).toContain('Authentication failed (HTTP 403)');
      expect(postCount).toBe(1);
    } finally {
      server.stop();
    }
  });

  test('a 429 backs off from one minute and stops after three retries', async () => {
    let postCount = 0;
    const { server, baseUrl } = startMockServer((req) => {
      if (req.method === 'POST') {
        postCount += 1;
        return new Response('{"error":"rate limited"}', {
          status: 429,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });
    try {
      const client = clientFor(baseUrl);
      // Production backoff is 1/2/3 minutes; shrink it for the test.
      client.rateLimitRetryBaseDelayMs = 1;
      const result = await client.chatCompletion(
        MESSAGES,
        MODEL,
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(result.systemError).toBe(true);
      expect(result.permanent).toBeUndefined();
      // Initial POST + three retries, then the error is surfaced.
      expect(postCount).toBe(4);
      expect(String(result.error)).toContain('429');
    } finally {
      server.stop();
    }
  });

  test('the production 429 backoff starts at one minute', () => {
    expect(clientFor('http://127.0.0.1:1').rateLimitRetryBaseDelayMs).toBe(60_000);
  });

  test('a 4xx validation error is permanent, so the agent will not retry it', async () => {
    const { server, baseUrl } = startMockServer((req) => {
      if (req.method === 'POST') {
        return new Response('{"error":"bad request"}', {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });
    try {
      const result = await clientFor(baseUrl).chatCompletion(
        MESSAGES,
        MODEL,
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(result.systemError).toBe(true);
      expect(result.permanent).toBe(true);
      expect(String(result.error)).toContain('bad request');
    } finally {
      server.stop();
    }
  });

  test('a transient failure is still retried and is not permanent', async () => {
    // A queued 202 whose result cannot be fetched is the client's transient
    // path: it re-POSTs until the retry budget runs out. That outcome must
    // stay retriable at the agent level, so `permanent` has to be absent.
    let postCount = 0;
    const { server, baseUrl } = startMockServer((req) => {
      const url = new URL(req.url);
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        postCount += 1;
        return queued202('req-retry', 'queued-in-progress');
      }
      return new Response('404 page not found', {
        status: 404,
        headers: { 'content-type': 'text/plain' },
      });
    });
    try {
      const client = clientFor(baseUrl);
      client.queuedRetryDelayMs = 1;
      client.statusPollInitialDelayMs = 1;
      const result = await client.chatCompletion(
        MESSAGES,
        MODEL,
        ProvidersEnum.Nvidia,
        ReasoningEffort.high,
      );
      expect(result.systemError).toBe(true);
      expect(result.permanent).toBeUndefined();
      // maxRetrys (3) retries + the initial POST: the retry path is intact.
      expect(postCount).toBe(4);
    } finally {
      server.stop();
    }
  });
});
