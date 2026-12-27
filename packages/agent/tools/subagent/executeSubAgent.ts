import {
  ContentType,
  ReasoningEffort,
  Role,
  SubAgentSchema,
  type WsEventTypes,
  type SubAgentEvent,
  type SubAgentResult,
  type UserPermission,
  type WsToolCallRequest,
  type WsToolCallStats,
  type WsToolPageResult,
  type WsToolResultEvent,
} from '@baby-panda/types';
import { createSession, deleteSession } from '@baby-panda/db';
import type { BabyPandaAgent } from '../../agent';
import { Models } from '../../config/models';
import type { Tool } from '../../types';
import type { BabyPandaSubAgent } from './main';

/** Persists a tool result and emits the CLI event for it. */
export type PersistToolResult = (
  call: Tool,
  content: string,
  success: boolean,
  error: string | undefined,
  before: string | null | undefined,
  stats: WsToolCallStats | undefined,
  pages: WsToolPageResult[] | undefined,
) => Promise<void>;

export interface ExecuteSubAgentCallOptions {
  apikey: string;
  url: string;
  call: Tool;
  sessionId: string;
  onPermission: (permission: UserPermission) => void;
  emit: (contentType: WsEventTypes, payload: any) => void;
  persistAndEmitResult: PersistToolResult; // parent agent function
  registerSubAgent: (subagent: BabyPandaSubAgent) => void;
  unRegisterSubAgent: (subagent: BabyPandaSubAgent) => void;
}

/** Renders any thrown value as a one-line message for the transcript. */
function errorToString(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * Executes one `sub_agent` tool call.
 *
 * This is a standalone async function so several subagent calls from the same
 * assistant message can be started together with `Promise.all`.
 */
export async function executeSubAgentCall({
  // parent,
  url,
  apikey,
  call,
  sessionId,
  emit,
  onPermission,
  persistAndEmitResult,
  registerSubAgent,
  unRegisterSubAgent,
}: ExecuteSubAgentCallOptions): Promise<void> {
  const args = SubAgentSchema.safeParse(call.arguments);
  if (!args.success) {
    const errorMessage = `Invalid sub_agent arguments: ${args.error.message}`;
    await persistAndEmitResult(
      call,
      errorMessage,
      false,
      errorMessage,
      undefined,
      undefined,
      undefined,
    );
    return;
  }

  // Every subagent emits a namespaced stream of events on the parent agent so
  // the CLI can render the run live. The parent forwards them to the websocket
  // untouched; a listener throwing must never break the run, so guards wraps
  // every emit. `end` is guaranteed to fire exactly once (see `finish`).
  const emitSubAgent = (
    event: SubAgentEvent['event'],
    detail: Omit<SubAgentEvent, 'callId' | 'name' | 'purpose' | 'event'> = {},
  ) => {
    try {
      const payload: SubAgentEvent = {
        callId: call.id,
        name: args.data.name,
        purpose: args.data.purpose,
        event,
        ...detail,
      };

      emit('subagent', payload);
    } catch {
      // Swallow: the UI view is best-effort, the tool result is not.
    }
  };

  let endEmitted = false;
  const finish = (success: boolean, error?: string) => {
    if (endEmitted) return;
    endEmitted = true;
    emitSubAgent('end', { success, ...(error ? { error } : {}) });
  };

  // Announce the run before any await that can fail, so the CLI always sees a
  // matching pair of start/end events. Carry the model and effort so the
  // frontend can label the run.
  emitSubAgent('start', {
    prompt: args.data.prompt,
    model: args.data.model,
    reasoningEffort: args.data.reasoningEffort,
  });
  try {
    // Import lazily: the subagent extends the base agent, so a static import
    // would evaluate the subclass before the base class binding is initialized.
    const { BabyPandaSubAgent } = await import('./main');
    const selectedModel = args.data.model;
    const selectedEffort = args.data.reasoningEffort;

    // The model’s own effort list is the contract: reject an effort the
    // selected model does not accept before the subagent ever starts.
    const modelDetails = Models.Nvidia.models[selectedModel];
    if (!modelDetails) {
      const errorMessage = `Unknown sub-agent model: ${selectedModel}`;
      await persistAndEmitResult(
        call,
        errorMessage,
        false,
        errorMessage,
        undefined,
        undefined,
        undefined,
      );
      return;
    }
    if (!modelDetails.reasoningEfforts.includes(selectedEffort)) {
      const errorMessage = `Model "${selectedModel}" does not accept reasoning effort "${selectedEffort}". Accepted: ${modelDetails.reasoningEfforts.join(', ')}.`;
      await persistAndEmitResult(
        call,
        errorMessage,
        false,
        errorMessage,
        undefined,
        undefined,
        undefined,
      );
      return;
    }

    // A subagent owns its session row, with this agent's session stored as its
    // parent. Created only after model validation passes so a failed validation
    // never leaks a session row.
    const subAgentSessionId = await createSession(sessionId);
    const subagent = new BabyPandaSubAgent({
      // parent,
      url,
      apikey,
      purpose: args.data.purpose,
      sessionId: subAgentSessionId,
      model: selectedModel,
      reasoningEffort: selectedEffort,
    });
    const result: SubAgentResult = {
      name: args.data.name,
      purpose: args.data.purpose,
      prompt: args.data.prompt,
      model: subagent.model,
      reasoningEffort: selectedEffort,
      content: '',
      reasoning: '',
      toolCalls: [],
      toolResults: [],
      errors: [],
      completed: false,
      success: false,
    };

    subagent.on(ContentType.content, (chunk: string) => {
      result.content += chunk;
      emitSubAgent('content', { content: chunk });
    });
    subagent.on(ContentType.reasoning_content, (chunk: string) => {
      result.reasoning += chunk;
      emitSubAgent('reasoning_content', { content: chunk });
    });
    subagent.on(ContentType.tool_call, (calls: WsToolCallRequest[]) => {
      result.toolCalls.push(...calls);
      emitSubAgent('tool_call', { toolCalls: calls });
    });
    subagent.on(ContentType.tool_result, (event: WsToolResultEvent) => {
      result.toolResults.push(event);
      emitSubAgent('tool_result', { toolResult: event });
    });
    subagent.on(ContentType.error, (error: string) => {
      const message = typeof error === 'string' ? error : String(error);
      result.errors.push(message);
      emitSubAgent('error', { content: message });
    });
    subagent.on('end', () => {
      result.completed = true;
    });
    // Permission prompts are answered through the parent agent, so relay the
    // request and forward the user's decision to the subagent below.
    subagent.on(ContentType.permission, (permission: UserPermission) => {
      onPermission(permission);
    });

    registerSubAgent(subagent);
    try {
      await subagent.init();
      await subagent.message({
        role: Role.user,
        content: args.data.prompt,
      });
    } catch (error) {
      result.errors.push(errorToString(error));
    } finally {
      unRegisterSubAgent(subagent);
      // Subagents are use-and-throw: drop their session row and messages as soon
      // as their run finishes. Message rows cascade from the session row.
      try {
        await deleteSession(subAgentSessionId);
      } catch (error) {
        result.errors.push(
          `Subagent finished, but its session could not be deleted: ${errorToString(error)}`,
        );
      }
    }

    if (!result.completed && result.errors.length === 0) {
      result.errors.push('Subagent ended without producing a complete result.');
    }
    result.success = result.completed && result.errors.length === 0;
    const resultContent = JSON.stringify(result.content);
    const resultError = result.success ? undefined : result.errors.join('\n') || 'Subagent failed.';
    finish(
      result.success,
      result.success ? undefined : result.errors.join('\n') || 'Subagent failed.',
    );
    await persistAndEmitResult(
      call,
      resultContent,
      result.success,
      resultError,
      undefined,
      undefined,
      undefined,
    );
  } catch (error) {
    // Anything that escapes (session creation, listener setup, persisting the
    // tool result) still gets a matching `end` so the CLI never shows a
    // subagent as running forever. The executor turns the rethrow into a
    // failed tool result for the parent transcript.
    finish(false, errorToString(error));
    throw error;
  }
}
