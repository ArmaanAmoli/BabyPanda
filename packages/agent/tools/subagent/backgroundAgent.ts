import { type SubAgentArgs } from './main';
import { BabyPandaAgent, type PermissionAwareAgent } from '../../agent';
import z from 'zod';
import { ContentType, Role, WsEventTypes, type SubAgentEvent } from '@/packages/types/src';
import { isErrored } from 'node:stream';
import { createMessage } from '@/packages/db/src/methods';
import { subAgentNameExists } from '@baby-panda/db';
import { DuplicateSubAgentNameError } from './main';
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
  export async function createBackgroundAgent(
    callId: string,
    // notifyParent: (args: Notification) => void,
    parent: BabyPandaAgent,
    subAgentConfig: SubAgentArgs,
    name: string,
    // Existing subagent session to resume. When present the worker reuses that
    // session instead of creating a new one and rehydrates its messages.
    sessionId?: string,
  ): Promise<BackgroundAgentActionResult> {
    if (activeSubAgents.get(callId) == undefined) {
      // Fail fast on a duplicate child name before any worker or session is
      // created. A resume (sessionId present) keeps the stored name untouched
      // and is not checked.
      if (!sessionId && (await subAgentNameExists(parent.sessionId, subAgentConfig.subagentName))) {
        throw new DuplicateSubAgentNameError(subAgentConfig.subagentName);
      }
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
      // When a sessionId is supplied the worker resumes that existing subagent
      // session (rehydrating its messages) instead of creating a fresh one.
      // Fresh subagents travel under the model-given name (subagentName);
      // uniqueness per parent was already enforced above and the
      // session_parent_name_unique index is the backstop. A resume leaves the
      // stored name untouched.
      const configToSend = sessionId ? { ...subAgentConfig, sessionId } : { ...subAgentConfig };
      const setupPayload: MainToWorkerPayloadSchema = {
        type: 'setup',
        content: JSON.stringify(configToSend),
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
