declare var self: Worker;
import {
  ContentType,
  Role,
  type UserPermission,
  type WsToolCallRequest,
  type WsToolResultEvent,
} from '@/packages/types/src';
// import { BabyPandaAgent } from '../../agent';
import { MainToWorkerPayloadSchema } from './backgroundAgent';
import { BabyPandaSubAgent, type SubAgentArgs } from './main';
import { createSession, deleteSession } from '@/packages/db/src/methods';
let agent: undefined | BabyPandaSubAgent;
/*
The setup event will send URL API key model name. After that, We just have to insert that inside the agent Constructor.
*/
self.onmessage = async (event: MessageEvent) => {
  const data = event.data as string;
  const parsed = MainToWorkerPayloadSchema.parse(data);

  switch (parsed.type) {
    case 'setup': {
      const setupObject = JSON.parse(parsed.content!) as SubAgentArgs;
      const subAgentSession = await createSession(setupObject.sessionId);
      setupObject.sessionId = subAgentSession;
      agent = new BabyPandaSubAgent(setupObject);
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
        content = ''; error = '';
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
};
