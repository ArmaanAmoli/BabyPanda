import { upgradeWebSocket } from '@hono/bun';
import { agentStore, wsCollection } from './index';
import type { Context, Next } from 'hono';
import { logError } from '@baby-panda/utils';
import { LogType, PermissionsEnums, WsEventMessageSchema, WsEventTypes } from '@baby-panda/types';
import { BabyPandaAgent } from '@baby-panda/agent';
import { getProviders } from '@baby-panda/db';
import { buildContextUpdatePayload } from './contextUpdate';
import { Models, ProvidersEnum } from '@agent/config/models';
import { ContentType, Role } from '@baby-panda/types';
import type {
  UserPermission,
  WsCommonMessage,
  WsToolCallRequest,
  WsToolResultEvent,
  ServerStreamChunkSchemaType,
  SkillEventPayload,
  CompactionEventPayload,
  SubAgentEvent,
} from '@baby-panda/types';

const cwd = process.cwd().replaceAll('/', '-').replace('-', '');

function errorToString(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
const websocketHandler = (c: Context, next: Next) => {
  const sessionId = c.req.query('sessionId');
  if (!sessionId) {
    return c.text('session id not provided');
  }
  const handler = upgradeWebSocket(() => {
    let cleanup: () => void;
    return {
      async onOpen(_event, ws) {
        wsCollection.set(sessionId, ws);
        let initPromise: Promise<void> | undefined;
        if (agentStore.get(sessionId) == undefined) {
          const configured = (await getProviders()).find(
            (provider) => provider.provider?.toLowerCase() === ProvidersEnum.Nvidia.toLowerCase(),
          );
          const url = configured?.endpoint ?? `${Models.Nvidia.url}`;
          const apikey = configured?.hasKey ?? '';
          const agent = new BabyPandaAgent({ url, apikey }, sessionId);
          initPromise = agent.init().catch((err) => {
            void logError(LogType.agent, cwd, sessionId, 'agent initialization failed', err);
          });
          agentStore.set(sessionId, agent);
        }
        //attach event listners
        const babyPanda = agentStore.get(sessionId)!;

        const onAskForPermission = (permissionObject: UserPermission) => {
          const ws = wsCollection.get(sessionId);

          /*
          just keep the permission event within that event payload define if ts a alwas , deny , allow once
          send all objects with eventType labels to prepare a clean switch case in frontend ws handler
          */

          ws?.send(
            JSON.stringify({
              eventType: WsEventTypes.permission,
              payload: permissionObject,
            } as WsCommonMessage),
          );
        };

        const onToolData = async (data: WsToolCallRequest[]) => {
          const msg: WsCommonMessage = { eventType: WsEventTypes.tool, payload: data };
          ws.send(JSON.stringify(msg));
        };

        const onToolResult = async (event: WsToolResultEvent) => {
          const msg: WsCommonMessage = { eventType: WsEventTypes.tool_result, payload: event };
          ws.send(JSON.stringify(msg));
        };

        const handlers: Record<string, (data: string) => void> = {};
        const onData = async (eventName: ContentType, data: string) => {
          const chunk: ServerStreamChunkSchemaType = {
            role: eventName,
            content: data,
          };
          const msg: WsCommonMessage = { eventType: WsEventTypes.message, payload: chunk };
          ws.send(JSON.stringify(msg));
        };

        const onError = async (err: Error) => {
          await logError(LogType.server, cwd, sessionId, 'agent stream error', err);
        };

        const onLoopEnd = () => {
          ws.send(JSON.stringify({ eventType: WsEventTypes.setting, payload: { end: true } }));
        };
        const onSkillEvent = (payload: SkillEventPayload) => {
          const msg: WsCommonMessage = { eventType: WsEventTypes.skill, payload };
          wsCollection.get(sessionId)?.send(JSON.stringify(msg));
        };
        const onCompactionEvent = (payload: CompactionEventPayload) => {
          const msg: WsCommonMessage = { eventType: WsEventTypes.compaction, payload };
          wsCollection.get(sessionId)?.send(JSON.stringify(msg));
        };
        // MCP status pushes: the full state of every configured server, sent
        // after any connect/disconnect/config change and once on open.
        const onMcpStatus = (payload: unknown) => {
          const msg: WsCommonMessage = { eventType: WsEventTypes.mcp, payload };
          ws.send(JSON.stringify(msg));
        };
        // Background shell process list pushes: emitted by the agent whenever
        // a process is registered, unregistered or killed, plus once on open.
        const onBackgroundProcesses = (event: unknown) => {
          const msg: WsCommonMessage = { eventType: WsEventTypes.background, payload: event };
          ws.send(JSON.stringify(msg));
        };
        // Context updates may be stale relative to a bypass toggle, so the
        // payload drops bypassPermissions; bypass state is synchronized
        // only on connect and on explicit toggle acks.
        const onContextUpdate = (state: ReturnType<BabyPandaAgent['getModelState']>) => {
          ws.send(
            JSON.stringify({
              eventType: WsEventTypes.setting,
              payload: buildContextUpdatePayload(state),
            }),
          );
        };
        const onSubAgentEvent = (event: SubAgentEvent) => {
          const msg: WsCommonMessage = { eventType: WsEventTypes.subagent, payload: event };
          ws.send(JSON.stringify(msg));
        };
        const onReasoningEnd = (payload: { durationMs: number }) => {
          const msg: WsCommonMessage = { eventType: WsEventTypes.reasoning_end, payload };
          ws.send(JSON.stringify(msg));
        };
        const onTokenUsage = (payload: { outputTokens: number }) => {
          const msg: WsCommonMessage = { eventType: WsEventTypes.token_usage, payload };
          ws.send(JSON.stringify(msg));
        };

        cleanup = async () => {
          Object.entries(handlers).forEach(([eventName, handler]) => {
            babyPanda.off(eventName, handler);
          });
          babyPanda.off(ContentType.permission, onAskForPermission);
          babyPanda.off(ContentType.tool_call, onToolData);
          babyPanda.off(ContentType.tool_result, onToolResult);
          babyPanda.off('skill', onSkillEvent);
          babyPanda.off('compaction', onCompactionEvent);
          babyPanda.off('mcp', onMcpStatus);
          babyPanda.off('end', onLoopEnd);
          babyPanda.off('error', onError);
          babyPanda.off('context-update', onContextUpdate);
          babyPanda.off(WsEventTypes.subagent, onSubAgentEvent);
          babyPanda.off(WsEventTypes.background, onBackgroundProcesses);
          babyPanda.off(WsEventTypes.reasoning_end, onReasoningEnd);
          babyPanda.off(WsEventTypes.token_usage, onTokenUsage);
        };

        // content, reasoning and the dedicated error stream all travel as
        // `message` events whose payload role is the ContentType itself
        const streamedContentTypes = [
          ContentType.content,
          ContentType.reasoning_content,
          ContentType.error,
        ];
        streamedContentTypes.forEach((eventName) => {
          handlers[eventName] = (data: string) => {
            void onData(eventName, data);
          };
          babyPanda.on(eventName, handlers[eventName]);
        });
        babyPanda.on(ContentType.tool_call, onToolData);
        babyPanda.on(ContentType.tool_result, onToolResult);
        babyPanda.on(ContentType.permission, onAskForPermission);
        babyPanda.on('skill', onSkillEvent);
        babyPanda.on('compaction', onCompactionEvent);
        babyPanda.on('mcp', onMcpStatus);
        babyPanda.on('end', onLoopEnd);
        babyPanda.on('error', onError);
        babyPanda.on('context-update', onContextUpdate);
        babyPanda.on(WsEventTypes.subagent, onSubAgentEvent);
        babyPanda.on(WsEventTypes.background, onBackgroundProcesses);
        babyPanda.on(WsEventTypes.reasoning_end, onReasoningEnd);
        babyPanda.on(WsEventTypes.token_usage, onTokenUsage);

        // init() restores the model settings persisted on the session row;
        // wait for it so the initial setting payload carries the restored
        // values instead of the hard-coded defaults.
        if (initPromise) await initPromise;
        wsCollection.get(sessionId)?.send(
          JSON.stringify({
            eventType: WsEventTypes.setting,
            payload: babyPanda.getModelState(),
          }),
        );
        // The /mcp menu renders from this push; it is re-sent after every
        // connect/disconnect/config change.
        ws.send(
          JSON.stringify({
            eventType: WsEventTypes.mcp,
            payload: { servers: babyPanda.getMcpStatuses() },
          }),
        );
        ws.send(
          JSON.stringify({
            eventType: WsEventTypes.background,
            payload: { processes: babyPanda.getBackgroundShellProcesses() },
          }),
        );
      },

      async onMessage(event) {
        const agent = agentStore.get(sessionId);
        const payload = JSON.parse(event.data.toString());
        const parse = WsEventMessageSchema.parse(payload);
        switch (parse.eventType) {
          case WsEventTypes.permission: {
            switch (parse.permission) {
              case PermissionsEnums.allowAlways: {
                agent?.setAllowAlwaysTrue();
                break;
              }
              case PermissionsEnums.allowOnce: {
                const { permissionGranted, toolCallId } = parse;
                agent?.setPermission(toolCallId, permissionGranted);
                break;
              }
            }
            break;
          }
          case WsEventTypes.message: {
            const agent = agentStore.get(sessionId);
            agent?.message({ content: parse.content, role: Role.user });
            break;
          }
          case WsEventTypes.skill: {
            const agent = agentStore.get(sessionId);
            // injectSkill persists the skill row, notifies the CLI itself and
            // only starts the loop when leftover args form a user message
            void agent?.injectSkill(parse.name, parse.args);
            break;
          }
          case WsEventTypes.mcp: {
            const agent = agentStore.get(sessionId);
            // Every action either succeeds (the agent pushes the refreshed
            // status list itself) or fails; a failure is reported on the
            // dedicated error stream so the CLI renders it like any other
            // error message.
            const fail = (error: unknown) => {
              void logError(LogType.server, cwd, sessionId, 'mcp action failed', error);
              wsCollection.get(sessionId)?.send(
                JSON.stringify({
                  eventType: WsEventTypes.message,
                  payload: {
                    role: ContentType.error,
                    content: `\n[MCP: ${errorToString(error)}]\n`,
                  },
                }),
              );
            };
            try {
              switch (parse.action) {
                case 'connect': {
                  await agent!.connectMcpServer(parse.name);
                  break;
                }
                case 'disconnect': {
                  await agent!.disconnectMcpServer(parse.name);
                  break;
                }
                case 'add': {
                  if (parse.config === undefined || parse.scope === undefined) {
                    throw new Error('mcp add needs a scope and a server config');
                  }
                  await agent!.addMcpServerConfig({
                    name: parse.name,
                    scope: parse.scope,
                    config: parse.config,
                    force: parse.force,
                  });
                  break;
                }
                case 'remove': {
                  await agent!.removeMcpServerConfig(parse.name, parse.scope);
                  break;
                }
              }
            } catch (error) {
              fail(error);
            }
            break;
          }
          case WsEventTypes.setting: {
            const agent = agentStore.get(sessionId);
            const setting = parse.setting;
            if (setting.apiKey !== undefined) {
              agent?.client.setApiKey(setting.apiKey);
            }
            if (setting.reasoningEffort !== undefined) {
              const modelDetails = agent && Models[agent.provider].models[agent.model];
              if (agent && modelDetails?.reasoningEfforts.includes(setting.reasoningEffort)) {
                agent.setReasoningEffort(setting.reasoningEffort);
              }
            }
            if (setting.provider !== undefined && setting.model !== undefined) {
              const provider = setting.provider as ProvidersEnum;
              if (provider in Models && setting.model in Models[provider].models) {
                const configured = (await getProviders()).find(
                  (item) => item.provider === provider,
                );
                if (configured?.endpoint) agent?.client.setEndpoint(configured.endpoint);
                if (configured?.hasKey) agent?.client.setApiKey(configured.hasKey);
                await agent?.setModel(setting.model, provider);
                wsCollection.get(sessionId)?.send(
                  JSON.stringify({
                    eventType: WsEventTypes.setting,
                    payload: agent?.getModelState(),
                  }),
                );
              }
            }
            if (setting.bypassPermissions !== undefined && agent) {
              agent.setBypassPermissions(setting.bypassPermissions);
              // Authoritative acknowledgement, mirroring the model-setting
              // push: the CLI re-syncs its badge from getModelState().
              wsCollection.get(sessionId)?.send(
                JSON.stringify({
                  eventType: WsEventTypes.setting,
                  payload: agent.getModelState(),
                }),
              );
            }
          }
          break;
          case WsEventTypes.background: {
            const agent = agentStore.get(sessionId);
            switch (parse.action) {
              case 'list': {
                wsCollection.get(sessionId)?.send(
                  JSON.stringify({
                    eventType: WsEventTypes.background,
                    payload: { processes: agent?.getBackgroundShellProcesses() ?? [] },
                  }),
                );
                break;
              }
              case 'kill': {
                if (parse.processId !== undefined) {
                  agent?.killBackgroundShellProcess(parse.processId);
                }
                break;
              }
              case 'killAll': {
                agent?.killAllBackgroundShellProcesses();
                break;
              }
            }
            break;
          }
        }
      },

      onClose(_event, ws) {
        ws.send('closed');
        cleanup();
        wsCollection.delete(sessionId);
      },
    };
  });
  return handler(c, next);
};

export { websocketHandler };
