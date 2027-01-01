declare var self: Worker;
import {
  ContentType,
  LogType,
  Role,
  type UserPermission,
  type WsToolCallRequest,
  type WsToolResultEvent,
} from '@/packages/types/src';
// import { BabyPandaAgent } from '../../agent';
import { MainToWorkerPayloadSchema } from './backgroundAgent';
import { BabyPandaSubAgent, type SubAgentArgs } from './main';
import { ProvidersEnum } from '../../config/models';
import { createSession, deleteSession } from '@/packages/db/src/methods';
import { logError, getProjectName } from '@baby-panda/utils';
let agent: undefined | BabyPandaSubAgent;
/*
The setup event will send URL API key model name. After that, We just have to insert that inside the agent Constructor.
*/
self.onmessage = async (event: MessageEvent) => {
  try {
    const data = event.data as string;
    const parsed = MainToWorkerPayloadSchema.parse(JSON.parse(data));

    switch (parsed.type) {
      case 'setup': {
        const setupObject = JSON.parse(parsed.content!) as SubAgentArgs;
        // Resume an existing subagent session when one is supplied; otherwise
        // create a fresh session under the parent session, storing the run's
        // metadata (name, purpose, model, effort) on the row. The parent
        // already resolved a unique-per-parent name and passes it as
        // subagentName, so it is used verbatim here. The resolved id is
        // folded back into setupObject so BabyPandaSubAgent always sees it.
        const resolvedSessionId =
          setupObject.sessionId ??
          (await createSession(setupObject.parentSessionId, {
            name: setupObject.subagentName,
            purpose: setupObject.purpose,
            provider: ProvidersEnum.Nvidia,
            model: setupObject.model,
            reasoningEffort: setupObject.reasoningEffort,
          }));
        setupObject.sessionId = resolvedSessionId;
        agent = new BabyPandaSubAgent(setupObject);
        await agent.init();
        let content: string = '';
        let error = '';

        const emitSubAgent = (type: ContentType | 'end', obj: any) => {
          self.postMessage(JSON.stringify({ type, payload: obj }));
        };

        agent.on(ContentType.content, (chunk: string) => {
          content += chunk;
          emitSubAgent(ContentType.content, { content: chunk });
        });

        agent.on(ContentType.reasoning_content, (chunk: string) => {
          emitSubAgent(ContentType.reasoning_content, { content: chunk });
        });

        agent.on(ContentType.tool_call, (calls: WsToolCallRequest[]) => {
          emitSubAgent(ContentType.tool_call, { toolCalls: calls });
        });

        agent.on(ContentType.tool_result, (event: WsToolResultEvent) => {
          emitSubAgent(ContentType.tool_result, { toolResult: event });
        });

        agent.on(ContentType.error, (error: string) => {
          const message = typeof error === 'string' ? error : String(error);
          // result.errors.push(message);
          emitSubAgent(ContentType.error, { content: message });
          error = error;
        });
        agent.on('end', () => {
          // result.completed = true;
          emitSubAgent('end', JSON.stringify({ content, error }));
          content = '';
          error = '';
        });
        // Permission prompts are answered through the parent agent, so relay the
        // request and forward the user's decision to the subagent below.
        agent.on(ContentType.permission, (permission: UserPermission) => {
          // onPermission(permission);
        });
        break;
      }
      case 'message': {
        await agent!.message({ role: Role.user, content: parsed.content! });
        break;
      }
      case 'setAlwaysAllowTrue': {
        agent!.setAllowAlwaysTrue();
        break;
      }
      case 'setBypassPermission': {
        agent!.setBypassPermissions(parsed.content! === 'true' ? true : false);
        break;
      }
      case 'setPermission': {
        const { toolCallId, granted } = JSON.parse(parsed.content!) as {
          toolCallId: string;
          granted: boolean;
        };
        agent!.setPermission(toolCallId, granted);
        break;
      }
      case 'kill': {
        await deleteSession(agent!.sessionId);
        agent!.abortController.abort();
        break;
      }
      case 'abort': {
        agent!.abortController.abort();
        break;
      }
    }
  } catch (error) {
    try {
      await logError(
        LogType.agent,
        getProjectName(),
        agent?.sessionId ?? '',
        '[subagent worker] unhandled error:',
        error,
      );
    } catch {
      // Logging must never throw; swallow failures and keep posting the
      // terminal end message so the parent is still notified.
    }
    try {
      self.postMessage(
        JSON.stringify({
          type: 'end',
          payload: JSON.stringify({
            content: '',
            error: error instanceof Error ? error.message : String(error),
          }),
        }),
      );
    } catch {
      // Last resort: posting to the parent is impossible. Do not throw, so a
      // failed run never becomes an unhandled Worker rejection.
      try {
        await logError(
          LogType.agent,
          getProjectName(),
          agent?.sessionId ?? '',
          '[subagent worker] failed to post terminal end message',
        );
      } catch {
        // Do not throw; keep the handler rejection-free.
      }
    }
  }
};
