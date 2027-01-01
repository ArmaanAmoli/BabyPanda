import axios, { type AxiosResponse } from 'axios';
import { setTimeout } from 'node:timers/promises';
import { Readable } from 'node:stream';
// import type { Message } from '@baby-panda/types';
import {
  Role,
  type AssistantMessage,
  type MessagesArray,
  type ReasoningEffort,
  type SystemMessage,
  type ToolMessage,
} from '@baby-panda/types';
import type { UrlApi } from './types'; // verbatimModuleSyntax
import { baseTools, type ModelTool } from './config/tools';
import { DEFAULT_TEMPERATURE, DEFAULT_TOP_P, type ProvidersEnum } from './config/models';
import getModelDetails from './services/getModelDetails';
import { toApiMessages } from './utils/cleanMessages';

/** One text part of a multimodal `content` array. */
// type TextPart = { type: 'text'; text: string };

/** A user message whose `content` is the parts array kimi-k3.1-pro expects. */
// type TextPartMessage = { role: Role.user; content: TextPart[] };

/**
 * Rewrites user messages into the `[{ type: 'text', text }]` parts form.
 *
 * Only `user` messages are converted: NVIDIA's kimi-k3.1-pro schema states the
 * object list format is not supported for `system` and `assistant` roles, and
 * tool results stay plain text. Image parts are deliberately not produced --
 * image support is not wired up yet.
 */
// function toTextPartMessages(messages: MessagesArray): (MessagesArray[number] | TextPartMessage)[] {
//   return messages.map((message) => {
//     if (message.role !== Role.user) return message;
//     const parts: TextPart[] = [{ type: 'text', text: message.content }];
//     return { role: Role.user, content: parts };
//   });
// }

/** One part of a provider-facing user `content` array. */
type ProviderContentPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

/** A user message as the provider sees it: text or OpenAI-style parts. */
type ProviderUserMessage = {
  role: Role.user;
  content: string | ProviderContentPart[];
};

/** The request's message list with user content in the provider's shape. */
export type ProviderMessagesArray = (
  AssistantMessage | ToolMessage | SystemMessage | ProviderUserMessage
)[];

/**
 * Converts internal message content to the provider's wire shape.
 *
 * Internally (WebSocket + DB) an image part is `{type:'image', image}` with a
 * data URL; OpenAI-compatible endpoints, NVIDIA's included, expect
 * `{type:'image_url', image_url:{url}}`. Text-only messages pass through
 * untouched.
 *
 * A model whose details do not mark it multimodal cannot receive image parts.
 * They are dropped from the outgoing request rather than failing it: history
 * legitimately carries images (a session resumed after a multimodal model, or
 * a mid-session switch), and rejecting the whole request would leave the user
 * stuck on every following turn too. The in-memory history is left untouched,
 * so switching back to a multimodal model still sends them. The agent warns
 * when this happens -- see `countImageParts` in agent.ts.
 */
export function toProviderMessages(
  messages: MessagesArray,
  multimodal: boolean,
): ProviderMessagesArray {
  return messages.map((message): ProviderMessagesArray[number] => {
    if (message.role !== Role.user) return message;
    if (typeof message.content === 'string') {
      return { role: Role.user, content: message.content };
    }

    const parts: ProviderContentPart[] = [];
    for (const part of message.content) {
      if (part.type === 'text') {
        parts.push({ type: 'text', text: part.text });
      } else if (multimodal && part.image) {
        // A hash-only image part has no data URL yet (blob resolution is
        // handled by a later work package); there is nothing to send here.
        parts.push({ type: 'image_url', image_url: { url: part.image } });
      }
      // else: an image part for a text-only model -- omitted, see above.
    }

    return { role: Role.user, content: parts };
  });
}

/**
 * Builds the body of one chat-completion request.
 *
 * The output budget and the sampling values come from the model's own
 * `setting` entry, so a model that documents a larger `max_tokens` ceiling is
 * not held back by a cap shared with the rest. kimi-k3.1-pro is the one model
 * that takes none of the OpenAI extension fields: NVIDIA pins its temperature
 * at 0.95 server-side and its schema sets `additionalProperties: false`, so
 * sending them would fail the whole request.
 */
function buildRequestBody(
  messages: MessagesArray,
  model: string,
  provider: ProvidersEnum,
  reasoningEffort: ReasoningEffort,
  requestTools: ModelTool[],
): Record<string, unknown> {
  const modelDetails = getModelDetails(provider, model);
  const data: Record<string, unknown> = {
    model,
    // Every message is first reduced to the fields its role's schema defines
    // (the live loop holds rich tool records — success, before, stats, ... —
    // and some endpoints reject messages with extra keys), then image parts
    // are converted to the provider's image_url shape.
    messages: toProviderMessages(toApiMessages(messages), modelDetails.multimodal),
    tools: requestTools,
    // Per-model budget. Reasoning tokens count against `max_tokens` on every
    // model here, so this ceiling has to cover the trace, the answer and the
    // tool calls together; one hard-coded 8192 starved the models that
    // document far larger budgets.
    max_tokens: modelDetails.setting.maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    reasoning_effort: reasoningEffort,
  };
  if (modelDetails.supportsOpenAiExtensions) {
    data.temperature = modelDetails.setting.temperature ?? DEFAULT_TEMPERATURE;
    data.top_p = modelDetails.setting.topP ?? DEFAULT_TOP_P;
    data.frequency_penalty = 0;
    data.presence_penalty = 0;
    data.tool_choice = 'auto';
  }
  return data;
}

interface ChatCompletionArgs {
  response?: AxiosResponse;
  systemError?: boolean;
  error?: unknown;
  /**
   * True when the failure is deterministic: another attempt sends the same
   * request and gets the same answer. Set when the request body could not be
   * built at all (an image sent to a text-only model, an unknown model id) and
   * for the 4xx validation errors this client already declines to retry. The
   * agent surfaces these immediately instead of spending its retry budget on
   * identical attempts.
   */
  permanent?: boolean;
}

/** Suffix of the chat-completions endpoint the status route is derived from. */
const CHAT_COMPLETIONS_SUFFIX = '/chat/completions';
/** First wait before polling a queued invocation's status route. */
const STATUS_POLL_INITIAL_DELAY_MS = 2_000;
/** Upper bound for the exponential backoff between status polls. */
const STATUS_POLL_MAX_DELAY_MS = 15_000;
/** Overall deadline for polling one queued invocation; matches the axios timeout. */
const STATUS_POLL_DEADLINE_MS = 600_000;
/** Base cool-down for a 429 retry: 1 minute, then 2 minutes, then 3 minutes. */
const RATE_LIMIT_RETRY_BASE_DELAY_MS = 60_000;

/** Outcome of trying to resolve a queued (HTTP 202) response. */
type QueuedResolution =
  | { kind: 'resolved'; response: AxiosResponse }
  | { kind: 'poll-unavailable' }
  | { kind: 'failed'; error: string };

class BabyPandaClient {
  url: string;
  apikey: string;
  token: string;
  sessionId: string;
  private maxRetrys: number;
  /**
   * Cool-down before re-POSTing a queued (HTTP 202) request when the queued
   * result cannot be fetched. Public so tests can shrink it.
   */
  queuedRetryDelayMs = 5_000;
  /**
   * Cached verdict on whether `GET /v1/status/{requestId}` is routed on this
   * endpoint (the hosted NVIDIA gateway answers a router-level 404 with a
   * text/plain body). Null until the first queued request probes it.
   */
  private statusRouteAvailable: boolean | null = null;
  /** Polling pacing for queued invocations; public so tests can shrink it. */
  statusPollInitialDelayMs = STATUS_POLL_INITIAL_DELAY_MS;
  statusPollMaxDelayMs = STATUS_POLL_MAX_DELAY_MS;
  statusPollDeadlineMs = STATUS_POLL_DEADLINE_MS;
  /**
   * Cool-down before the first 429 retry. The wait grows linearly with the
   * retry attempt: 1 minute, 2 minutes, 3 minutes. Public so tests can shrink
   * it without changing the production backoff.
   */
  rateLimitRetryBaseDelayMs = RATE_LIMIT_RETRY_BASE_DELAY_MS;
  /**
   * Cool-down before the first transient (5xx/408) retry: 5s, 10s, 15s,
   * capped at 30s. Public so tests can shrink it without changing the
   * production backoff.
   */
  transientRetryDelayMs = 5_000;
  private options = {};
  constructor({ url, apikey }: UrlApi, sessionId: string) {
    this.url = url;
    this.apikey = apikey;
    this.sessionId = sessionId;
    this.token = 'Bearer ' + apikey;
    this.maxRetrys = 3;
  }
  setApiKey(apikey: string) {
    this.apikey = apikey;
    this.token = 'Bearer ' + apikey;
  }
  setEndpoint(url: string) {
    this.url = url;
  }
  private async _attempt(
    messages: MessagesArray,
    model: string,
    provider: ProvidersEnum,
    reasoningEffort: ReasoningEffort,
    isRetrying: boolean,
    retrysDone: number,
    requestTools: ModelTool[] = baseTools,
    signal?: AbortSignal,
  ): Promise<ChatCompletionArgs> {
    signal?.throwIfAborted();
    const attempt = retrysDone + 1;
    try {
      if (isRetrying) retrysDone += 1;
      const options = {
        signal,
        method: 'POST' as const,
        url: this.url,
        responseType: 'stream' as const,
        headers: {
          accept: 'text/event-stream',
          'content-type': 'application/json',
          authorization: this.token,
        },
        // Axios `timeout` only bounds the wait for response headers, which is
        // exactly what busy inference queues hold for minutes. Once the stream
        // starts flowing, inactivity is guarded separately in the agent loop.
        timeout: 600_000,
        // Built inside the try on purpose. `buildRequestBody` validates the
        // request and throws -- an image sent to a text-only model, an unknown
        // model id. Evaluated out here it would escape this method's error
        // handling entirely and surface as an unhandled rejection in the
        // agent loop, killing the session with a stack trace instead of a
        // readable message.
        data: buildRequestBody(messages, model, provider, reasoningEffort, requestTools),
      };
      const response = await axios(options); // find a way to pass abort controller.
      if (response.status === 202) {
        // HTTP 202 means "accepted, result pending" (NVIDIA NIM queue): the
        // body is `{}` and must never be treated as a streamed reply, or the
        // agent classifies it as an empty reply and loops forever.
        response.data?.destroy?.();
        const resolution = await this.resolveQueuedResponse(response);
        if (resolution.kind === 'resolved') {
          return { response: resolution.response, systemError: false };
        }
        if (resolution.kind === 'failed') {
          return { systemError: true, error: resolution.error };
        }
        // Polling unavailable: the only way to obtain an answer is to
        // re-POST the original body -- bounded by the retry budget exactly
        // like a 429, never unbounded.
        await setTimeout(retryAfterDelayMs(response.headers) ?? this.queuedRetryDelayMs);
        return await this.retryOrGiveUp(
          messages,
          model,
          provider,
          reasoningEffort,
          isRetrying,
          retrysDone,
          requestTools,
          queuedErrorMessage(response),
        );
      }
      return { response, systemError: false };
    } catch (error: unknown) {
      const details = await getErrorDetails(error);
      let reportedError: unknown;
      if (axios.isAxiosError(error)) {
        if (error.code === 'ERR_NETWORK') {
          return { systemError: true, error: 'No internet' };
        }
        const status = error.response?.status;
        // 401 and 403 both mean the credential is wrong or lacks access to
        // this model, and the provider answers identically on every attempt.
        // Flagging them permanent makes the agent surface the failure at once
        // -- error message plus an `end` event, so the CLI's spinner clears --
        // instead of spending its retry budget on the same rejection.
        if (status === 401 || status === 403) {
          return {
            systemError: true,
            permanent: true,
            error:
              `Authentication failed (HTTP ${status}): the API key is invalid or does not ` +
              'have access to this model. Update it with /api-key.',
          };
        }
        // No response at all (timeouts, ECONNRESET, aborted streams), rate
        // limits, request timeouts and server-side (5xx) errors are transient,
        // especially when the inference queue is busy. Everything else
        // (4xx validation errors like 400/404, auth) is deterministic and
        // must not be retried.
        const retriable = status == null || status === 429 || status === 408 || status >= 500;
        if (!retriable) {
          // Deterministic: a 4xx validation error is reproduced exactly by
          // another attempt, so it is flagged permanent for the agent to
          // surface immediately rather than after its retry budget.
          return { systemError: true, permanent: true, error: details.responseBody };
        }
        // Rate limits back off linearly with the retry attempt: 1 minute,
        // 2 minutes, 3 minutes. A provider-supplied `Retry-After` longer than
        // that is honored; every other transient failure keeps the shorter
        // linear backoff (5s, 10s, 15s, capped at 30s) so retries do not
        // hammer a queue that is already congested.
        const retryAfter = error.response ? retryAfterDelayMs(error.response.headers) : undefined;
        const delayMs =
          status === 429
            ? Math.max(this.rateLimitRetryBaseDelayMs * attempt, retryAfter ?? 0)
            : Math.min(30_000, this.transientRetryDelayMs * attempt);
        await setTimeout(delayMs);
        // Surface the provider's own error body (not just the status code)
        // when the retry budget is exhausted: e.g.
        // "HTTP 503: content safety screening is temporarily unavailable".
        reportedError = httpErrorMessage(error.response?.status, details.responseBody ?? '');
      } else {
        // Not a transport failure at all: the request body could not be built
        // (an image sent to a text-only model, an unknown model id). Nothing
        // about the network is wrong, so retrying reproduces the identical
        // rejection -- report it as permanent so the agent can surface it
        // immediately instead of burning its retry budget.
        return { systemError: true, permanent: true, error: details.message };
      }
      return await this.retryOrGiveUp(
        messages,
        model,
        provider,
        reasoningEffort,
        isRetrying,
        retrysDone,
        requestTools,
        reportedError,
      );
    }
  }

  /**
   * Shared tail of every retriable failure (network error, 429, 5xx, queued
   * 202 whose result cannot be fetched): recurse once more while the retry
   * budget lasts, otherwise report a system error. The budget is what keeps
   * a persistently failing provider from looping forever.
   */
  private async retryOrGiveUp(
    messages: MessagesArray,
    model: string,
    provider: ProvidersEnum,
    reasoningEffort: ReasoningEffort,
    isRetrying: boolean,
    retrysDone: number,
    requestTools: ModelTool[],
    error: unknown,
    signal?: AbortSignal,
  ): Promise<ChatCompletionArgs> {
    signal?.throwIfAborted();
    if (!isRetrying && retrysDone === 0) {
      isRetrying = true;
    }
    if (isRetrying && retrysDone < this.maxRetrys) {
      return await this._attempt(
        messages,
        model,
        provider,
        reasoningEffort,
        true,
        retrysDone,
        requestTools,
      );
    }
    return { systemError: true, error };
  }

  /**
   * Derives the documented poll URL for a queued request:
   * `.../v1/chat/completions` -> `.../v1/status/{requestId}`.
   * Returns null when the endpoint is not a chat-completions endpoint, in
   * which case polling is skipped.
   */
  private deriveStatusUrl(requestId: string): string | null {
    if (!this.url.endsWith(CHAT_COMPLETIONS_SUFFIX)) return null;
    const base = this.url.slice(0, this.url.length - CHAT_COMPLETIONS_SUFFIX.length);
    return `${base}/status/${encodeURIComponent(requestId)}`;
  }

  /**
   * Resolves a queued (HTTP 202) response by polling the documented status
   * route until the invocation is fulfilled (200), fails (422/500), or the
   * deadline passes. The first poll doubles as a capability probe: a
   * router-level 404 (text/plain body, e.g. Go's "404 page not found") means
   * the route is not deployed on this gateway, and the verdict is cached for
   * the lifetime of this client.
   *
   * A fulfilled 200 with a JSON body is normalized into SSE chunks so the
   * agent's existing stream reader works unchanged; a 200 that is already
   * `text/event-stream` is passed through as-is.
   */
  private async resolveQueuedResponse(response: AxiosResponse): Promise<QueuedResolution> {
    const requestId = getHeaderValue(response.headers, 'nvcf-reqid');
    const nvcfStatus = getHeaderValue(response.headers, 'nvcf-status') ?? 'unknown';
    const statusUrl = requestId != null ? this.deriveStatusUrl(requestId) : null;
    if (statusUrl == null || this.statusRouteAvailable === false) {
      return { kind: 'poll-unavailable' };
    }
    const deadline = Date.now() + this.statusPollDeadlineMs;
    let delayMs = this.statusPollInitialDelayMs;
    while (Date.now() < deadline) {
      await setTimeout(delayMs);
      delayMs = Math.min(this.statusPollMaxDelayMs, delayMs * 2);
      let poll: AxiosResponse;
      try {
        poll = await axios({
          method: 'GET',
          url: statusUrl,
          responseType: 'stream',
          timeout: this.statusPollDeadlineMs,
          // 202 (still pending), 422 and 500 (invocation errored) are
          // expected poll outcomes, not axios errors.
          validateStatus: () => true,
          headers: {
            authorization: this.token,
            accept: 'application/json, text/event-stream',
          },
        });
      } catch (err) {
        // A failed poll request (reset, timeout) is transient: keep polling
        // until the overall deadline.
        if (axios.isAxiosError(err)) err.response?.data?.destroy?.();
        continue;
      }
      const contentType = getHeaderValue(poll.headers, 'content-type') ?? '';
      if (poll.status === 404 && contentType.startsWith('text/plain')) {
        // Router-level miss: the status route never reaches the NIM worker.
        this.statusRouteAvailable = false;
        return { kind: 'poll-unavailable' };
      }
      this.statusRouteAvailable = true;
      if (poll.status === 202) continue; // still queued
      if (poll.status === 200) {
        if (contentType.includes('text/event-stream')) {
          return { kind: 'resolved', response: poll };
        }
        const body = await streamToString(poll.data);
        try {
          return { kind: 'resolved', response: chatCompletionToSseResponse(poll, body) };
        } catch {
          return {
            kind: 'failed',
            error: `queued request ${requestId} (nvcf-status: ${nvcfStatus}) returned an unparseable body: ${body.slice(0, 500)}`,
          };
        }
      }
      // 422/500 (or anything else): the queued invocation ended with an error.
      const body = await streamToString(poll.data);
      return {
        kind: 'failed',
        error: `queued request ${requestId} (nvcf-status: ${nvcfStatus}) ended with HTTP ${poll.status}: ${body.slice(0, 500)}`,
      };
    }
    return {
      kind: 'failed',
      error: `queued request ${requestId} (nvcf-status: ${nvcfStatus}) was still pending after ${this.statusPollDeadlineMs / 1000}s of polling`,
    };
  }

  async chatCompletion(
    messages: MessagesArray,
    model: string,
    provider: ProvidersEnum,
    reasoningEffort: ReasoningEffort,
    requestTools: ModelTool[] = baseTools,
    signal?: AbortSignal,
  ): Promise<ChatCompletionArgs> {
    return await this._attempt(
      messages,
      model,
      provider,
      reasoningEffort,
      false,
      0,
      requestTools,
      signal,
    );
  }
}

function getHeaderValue(headers: AxiosResponse['headers'], name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
}

/** `Retry-After` header converted to milliseconds; supports delta-seconds and HTTP-date. */
function retryAfterDelayMs(headers: AxiosResponse['headers']): number | undefined {
  const raw = getHeaderValue(headers, 'retry-after');
  if (raw == null) return undefined;
  // delta-seconds form (RFC 9110): `Retry-After: 120` means 120 seconds
  const deltaSeconds = Number(raw);
  if (Number.isFinite(deltaSeconds) && deltaSeconds >= 0) {
    return deltaSeconds * 1_000; // seconds -> milliseconds
  }
  // HTTP-date form: an absolute point in time
  const at = Date.parse(raw);
  if (!Number.isNaN(at)) return Math.max(0, at - Date.now());
  return undefined;
}

/**
 * Error for a queued (HTTP 202) request whose result could not be retrieved.
 * Names the provider's own tracking headers so the failure is debuggable,
 * and never lets a 202 masquerade as an "empty reply".
 */
function queuedErrorMessage(response: AxiosResponse): string {
  const requestId = getHeaderValue(response.headers, 'nvcf-reqid') ?? 'unknown';
  const status = getHeaderValue(response.headers, 'nvcf-status') ?? 'unknown';
  return (
    `request was accepted and queued by the provider (nvcf-reqid: ${requestId}, nvcf-status: ${status}) ` +
    'but the result could not be retrieved because GET /v1/status/{requestId} is not routed on this endpoint. ' +
    'Retry the request later.'
  );
}

/** Reads a response body stream (or plain value) into a single string. */
async function streamToString(data: unknown): Promise<string> {
  if (typeof data === 'string') return data;
  if (!isReadableResponse(data)) return data == null ? '' : JSON.stringify(data);
  return await new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    data.on('data', (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    data.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    data.on('error', () => resolve(Buffer.concat(chunks).toString('utf-8')));
  });
}

/**
 * Normalizes a non-streaming `ChatCompletionResponse` (the body a fulfilled
 * queued request returns) into SSE chunks: one `data:` line carrying
 * `choices[0].message` as a `delta` (content / reasoning_content /
 * tool_calls) plus `finish_reason` and `usage`, then `data: [DONE]`. The
 * agent's existing stream reader consumes the result unchanged.
 */
function chatCompletionToSseResponse(response: AxiosResponse, body: string): AxiosResponse {
  const completion = JSON.parse(body) as {
    choices?: { message?: Record<string, unknown>; finish_reason?: string | null }[];
    usage?: Record<string, unknown>;
  };
  const choice = completion.choices?.[0] ?? {};
  const message = choice.message ?? {};
  const delta: Record<string, unknown> = {};
  if (message.content !== undefined) delta.content = message.content;
  if (message.reasoning_content !== undefined) delta.reasoning_content = message.reasoning_content;
  if (Array.isArray(message.tool_calls)) delta.tool_calls = message.tool_calls;
  const chunk = {
    choices: [{ delta, finish_reason: choice.finish_reason ?? null }],
    ...(completion.usage !== undefined ? { usage: completion.usage } : {}),
  };
  const sse = `data: ${JSON.stringify(chunk)}\ndata: [DONE]\n`;
  return { ...response, data: Readable.from([sse]) };
}

/**
 * Turns a transient axios error's status + body into one human-readable
 * string, e.g. "HTTP 503: content safety screening is temporarily
 * unavailable". The response body is parsed as JSON and the provider's own
 * error message is preferred over the raw body; anything unparsable falls
 * back to the raw body text (truncated to 500 chars). When there is no
 * status (timeouts, reset connections), only the detail is returned.
 */
function httpErrorMessage(status: number | undefined, responseBody: string): string {
  let detail: string;
  try {
    const parsed = JSON.parse(responseBody);
    detail =
      typeof parsed?.error?.message === 'string'
        ? parsed.error.message
        : typeof parsed?.error?.type === 'string'
          ? parsed.error.type
          : typeof parsed?.error === 'string'
            ? parsed.error
            : typeof parsed?.message === 'string'
              ? parsed.message
              : responseBody.slice(0, 500);
  } catch {
    detail = responseBody.slice(0, 500);
  }
  return status == null ? detail : `HTTP ${status}: ${detail}`;
}

const getErrorDetails = async (error: unknown) => {
  if (!axios.isAxiosError(error)) {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  const responseBody = await getResponseBody(error);
  return {
    code: error.code,
    message: error.message,
    status: error.response?.status,
    statusText: error.response?.statusText,
    responseHeaders: error.response?.headers,
    responseBody,
  };
};

const getResponseBody = async (error: import('axios').AxiosError): Promise<string> => {
  const response = error.response;
  if (!response) return error.message;
  return await streamToString(response.data);
};

function isReadableResponse(value: unknown): value is {
  on(event: 'data' | 'end' | 'error', listener: (...args: never[]) => void): void;
} {
  return (
    typeof value === 'object' && value !== null && 'on' in value && typeof value.on === 'function'
  );
}

export { BabyPandaClient };
