import { type SubAgentArgs } from './main';
import { BabyPandaAgent, type PermissionAwareAgent } from '../../agent';
import z from 'zod';
import { ContentType, Role, WsEventTypes, type SubAgentEvent } from '@/packages/types/src';
import { isErrored } from 'node:stream';
import { createMessage } from '@/packages/db/src/methods';
import { error } from 'node:console';

export const MainToWorkerPayloadSchema = z.object({
  type: z.enum([
    'setup',
    'kill',
    'abort',
    'message',
    'setAlwaysAllowTrue',
    'setBypassPermission',
    'setPermission',
  ]),
  content: z.string().optional(),
  isError: z.boolean().optional(),
});
type MainToWorkerPayloadSchema = z.infer<typeof MainToWorkerPayloadSchema>;

export const WorkerToMainPayloadSchema = z.object({
  type: z.union([z.enum(ContentType), z.literal('end')]),
  payload: z.object(),
});
type WorkerToMainPayloadSchema = z.infer<typeof WorkerToMainPayloadSchema>;

export interface WorkerStore {
  worker: Worker;
  // notifyParent: (args: Notification) => void;
  parent: BabyPandaAgent;
  unregisterActiveSubAgent: () => void;
}
const activeSubAgents = new Map<string, WorkerStore>();

type BackgroundAgentEventAction = 'kill' | 'message' | 'create';
export interface BackgroundAgentActionResult {
  type: BackgroundAgentEventAction;
  payload?: string;
  isError?: boolean;
  error?: string;
}

export namespace BackgroundAgent {
  export function createBackgroundAgent(
    callId: string,
    // notifyParent: (args: Notification) => void,
    parent: BabyPandaAgent,
    subAgentConfig: SubAgentArgs,
    name: string,
  ): BackgroundAgentActionResult {
    if (activeSubAgents.get(callId) == undefined) {
      const worker = new Worker('./worker.ts');

      const emitSubAgent = (
        event: SubAgentEvent['event'],
        detail: Omit<SubAgentEvent, 'callId' | 'name' | 'purpose' | 'event'>,
      ) => {
        try {
          const payload: SubAgentEvent = {
            callId,
            name,
            purpose: subAgentConfig.purpose,
            event,
            ...detail,
            isBackground: true, // cli render background agents diffrently.
          };
          parent.emit(WsEventTypes.subagent, payload);
        } catch {}
      };

      // Worker -> Main Event Listner
      worker.onmessage = async function (message) {
        const { type, payload } = JSON.parse(message.data as string) as {
          type: SubAgentEvent['event'];
          payload: any;
        };

        if (!(type === 'end')) {
          emitSubAgent(type, payload);
        } else {
          const { content, error } = JSON.parse(payload) as { content: string; error: string };
          const baseMessage = `[SUBAGENT REPLY][ID: ${callId}]: `;
          await parent.message({
            role: Role.user,
            content: error.length == 0 ? content : `[ERROR]: ${error}`,
            isInjected: true,
          });
        }
        //required emitter function
        // parent.emit(WsEventTypes.subagent , JSON.parse(payload) );
        // notifyParent({ id, content });
      };

      // setting up Worker Subagent
      const setupPayload: MainToWorkerPayloadSchema = {
        type: 'setup',
        content: JSON.stringify(subAgentConfig),
      };
      worker.postMessage(JSON.stringify(setupPayload));

      // passing permission functions to parent agent
      const permissionAwareAgent: PermissionAwareAgent = {
        setAllowAlwaysTrue: () => {
          const alwaysAllow: MainToWorkerPayloadSchema = { type: 'setAlwaysAllowTrue' };
          worker.postMessage(JSON.stringify(alwaysAllow));
        },

        setBypassPermissions: (enabled: boolean) => {
          const setBypassPermission: MainToWorkerPayloadSchema = {
            type: 'setBypassPermission',
            content: enabled ? 'true' : 'false',
          };
          worker.postMessage(JSON.stringify(setBypassPermission));
        },

        setPermission: (toolCallId: string, granted: boolean) => {
          const permission = { toolCallId, granted };
          const setPermission: MainToWorkerPayloadSchema = {
            type: 'setPermission',
            content: JSON.stringify(permission),
          };
          worker.postMessage(JSON.stringify(setPermission));
        },
      };
      parent.registerActiveSubAgent(permissionAwareAgent); //
      const unregisterActiveSubAgent = () => {
        // store closure in workerStore
        parent.unregisterActiveSubAgent(permissionAwareAgent);
      };

      activeSubAgents.set(callId, { worker, parent, unregisterActiveSubAgent });
      return {
        type: 'create',
      };
    }
    return {
      type: 'create',
      isError: true,
      error: 'Subagent already exist',
    };
  }

  export function sendMessage(id: string, message: string): BackgroundAgentActionResult {
    if (activeSubAgents.get(id) == undefined) {
      // activeSubAgents.set(id , new Worker('./worker.ts'));
      return {
        type: 'message',
        isError: true,
        error: 'Agent do not exist',
      };
    }
    const worker = activeSubAgents.get(id)!;
    const payload: MainToWorkerPayloadSchema = {
      type: 'message',
      content: message,
    };
    worker.worker.postMessage(JSON.stringify(payload));

    return {
      type: 'message',
      payload: 'message sended successfully you will be notified when agent is done responding.',
    };
  }

  export function abortAgent(id: string) {
    if (activeSubAgents.get(id)) {
      const { worker, unregisterActiveSubAgent } = activeSubAgents.get(id)!;
      const payload: MainToWorkerPayloadSchema = {
        type: 'abort',
      };
      worker.postMessage(JSON.stringify(payload));
      return {
        type: 'abort',
      };
    }
    return {
      type: 'abort',
      isErrored: true,
      error: 'agent does not exist',
    };
  }

  export function killAgent(id: string) {
    if (activeSubAgents.get(id)) {
      const { worker, unregisterActiveSubAgent } = activeSubAgents.get(id)!;
      abortAgent(id);
      unregisterActiveSubAgent();
      worker.onmessage = null;
      worker.terminate();
      activeSubAgents.delete(id);
      return {
        type: 'kill',
      };
    }
    return {
      type: 'kill',
      isError: true,
      error: 'agent does not exist',
    };
  }
}
