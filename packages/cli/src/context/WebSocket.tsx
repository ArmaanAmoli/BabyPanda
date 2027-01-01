import React, {useEffect, createContext, useRef, useState} from 'react';
import {ReactChildPropInterface} from '../types';
import {useSession} from '../hooks/useSession';
import {logError, getProjectName} from '@baby-panda/utils';
import {
	ReasoningEffort,
	LogType,
	Role,
	WsCommonMessageSchema,
	WsEventTypes,
} from '@baby-panda/types';
import {
	UserPermissionSchema,
	ServerStreamChunkSchema,
	SkillEventPayloadSchema,
	CompactionEventPayloadSchema,
	SubAgentEventSchema,
	McpStatusPayloadSchema,
	BackgroundProcessListPayloadSchema,
	WsToolCallRequestSchema,
	WsToolResultEventSchema,
} from '@baby-panda/types';
import {z} from 'zod';
import {useMcp} from './McpContext';
import {useBackgroundProcesses} from './BackgroundProcessContext';
import usePendingPermissionMessages from '../hooks/usePendingPermissionMessages';
import {useToolCalls} from '../hooks/useToolCalls';
import {takePendingSkillMessage} from '../utils/pendingSkillMessages';
import {userContentToDisplay} from '../utils/userContent';
import {setTimeout} from 'node:timers';
import {useMessageHistory} from '../hooks/useMessageHistroy';
import {appendMessageHistory} from '../utils/appendMessageHistory';
import {
	appendToolCallBatch,
	applyToolResult,
	failRunningToolCalls,
} from '../utils/toolCallHistory';
import {useSettings} from '../hooks/useSettings';
import {useSubAgents} from './SubAgents';
import {getServerPort} from '@baby-panda/server';

const ReasoningEndPayloadSchema = z.object({
	durationMs: z.number().int().nonnegative(),
});

const TokenUsagePayloadSchema = z.object({
	outputTokens: z.number().int().nonnegative(),
});

export const SocketContext = createContext<WebSocket | null>(null);

const projectName = getProjectName();

export function SocketProvider({children}: ReactChildPropInterface) {
	const {sessionId} = useSession();
	const messageContext = useMessageHistory();
	const [socket, setSocket] = useState<WebSocket | null>(null);
	const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
	const reconnectDelayRef = useRef(1000);
	const setting = useSettings();
	const permissions = usePendingPermissionMessages();
	const {clearToolCalls} = useToolCalls();
	const {ingest: ingestSubAgentEvent} = useSubAgents();
	const mcp = useMcp();
	const backgroundProcesses = useBackgroundProcesses();
	useEffect(() => {
		let isMounted = true;
		const url = new URL(`ws://localhost:${getServerPort()}/ws`);

		function connect() {
			if (!sessionId) return;
			url.searchParams.set('sessionId', sessionId);
			const socketInstance: WebSocket = new WebSocket(url.toString());
			setSocket(socketInstance);

			socketInstance.onmessage = async event => {
				const data = event.data;
				// a single malformed message must never reject unhandled (that
				// would shut the CLI down) or drop a pending permission request
				// silently, so parse/dispatch errors are logged and swallowed
				try {
					const parsed = WsCommonMessageSchema.parse(JSON.parse(data));
					const {payload} = parsed;
					switch (parsed.eventType) {
						case WsEventTypes.message: {
							const chunk = ServerStreamChunkSchema.parse(payload);
							await appendMessageHistory(chunk, messageContext);
							break;
						}
						case WsEventTypes.permission: {
							const permission = UserPermissionSchema.parse(payload);
							permissions?.setPendingPermissionMessages(prev => [
								...prev,
								permission,
							]);
							break;
						}
						case WsEventTypes.setting: {
							const SettingSchema = z.object({
								end: z.boolean().optional(),
								provider: z.string().optional(),
								model: z.string().optional(),
								reasoningEffort: z.enum(ReasoningEffort).optional(),
								reasoningEfforts: z.array(z.enum(ReasoningEffort)).optional(),
								contextWindow: z.number().optional(),
								contextWindowUsed: z.number().optional(),
								bypassPermissions: z.boolean().optional(),
							});
							const chunk = SettingSchema.parse(payload);
							if (
								chunk.provider ||
								chunk.model ||
								chunk.contextWindow ||
								chunk.contextWindowUsed !== undefined
							) {
								const state: Partial<{
									provider: string;
									model: string;
									reasoningEffort: ReasoningEffort;
									reasoningEfforts: ReasoningEffort[];
									contextWindow: number;
									contextWindowUsed: number;
								}> = {};
								if (chunk.provider !== undefined)
									state.provider = chunk.provider;
								if (chunk.model !== undefined) state.model = chunk.model;
								if (chunk.reasoningEffort !== undefined)
									state.reasoningEffort = chunk.reasoningEffort;
								if (chunk.reasoningEfforts !== undefined)
									state.reasoningEfforts = chunk.reasoningEfforts;
								if (chunk.contextWindow !== undefined)
									state.contextWindow = chunk.contextWindow;
								if (chunk.contextWindowUsed !== undefined)
									state.contextWindowUsed = chunk.contextWindowUsed;
								setting.model.setModelState(state);
							}
							if (chunk.bypassPermissions !== undefined) {
								setting.bypass.setBypassPermissions(chunk.bypassPermissions);
								if (chunk.bypassPermissions) {
									// Enabling resolves every pending permission waiter on
									// the server, so any prompt still on screen is stale.
									// Return the previous array when already empty so a
									// redundant true payload does not force a re-render.
									permissions?.setPendingPermissionMessages(prev =>
										prev.length === 0 ? prev : [],
									);
								}
							}
							if (chunk.end === true) {
								failRunningToolCalls(messageContext);
								setting.responding.setResponding(false);
							}
							break;
						}
						case WsEventTypes.skill: {
							// the server confirms the skill was loaded into context
							// (or failed); only then is the notice shown
							const skillPayload = SkillEventPayloadSchema.parse(payload);
							// The `⚡` glyph is drawn by the row itself, so it is not in the text.
							const content = skillPayload.ok
								? `skill loaded: ${skillPayload.name}`
								: `skill failed to load: ${skillPayload.name}${
										skillPayload.error ? ` (${skillPayload.error})` : ''
								  }`;
							messageContext.lastRole.current = Role.skill;
							messageContext.setMessageHistory(prev => [
								...prev,
								{role: Role.skill, content, createdAt: Date.now()},
							]);
							// the message typed after the skill's arguments was parked
							// until this confirmation: a successful load sends it, a
							// failed one discards it
							const pendingMessage = takePendingSkillMessage(skillPayload.name);
							if (skillPayload.ok && pendingMessage) {
								messageContext.lastRole.current = Role.user;
								messageContext.setMessageHistory(prev => [
									...prev,
									{
										role: Role.user,
										content: userContentToDisplay(pendingMessage),
										createdAt: Date.now(),
									},
								]);
								setting.responding.setResponding(true);
								clearToolCalls();
								socketInstance.send(
									JSON.stringify({
										eventType: WsEventTypes.message,
										role: Role.user,
										content: pendingMessage,
									}),
								);
							}
							break;
						}
						case WsEventTypes.compaction: {
							const compactionEvent =
								CompactionEventPayloadSchema.parse(payload);
							setting.compaction.setCompacting(compactionEvent.compacting);
							break;
						}
						case WsEventTypes.tool: {
							const parsedToolCalls = z
								.array(WsToolCallRequestSchema)
								.safeParse(payload);
							if (parsedToolCalls.success) {
								setting.responding.setResponding(true);
								appendToolCallBatch(messageContext, parsedToolCalls.data);
							} else {
								await logError(
									LogType.cli,
									projectName,
									sessionId,
									`invalid tool payload: ${JSON.stringify(payload)}`,
									parsedToolCalls.error,
								);
							}
							break;
						}
						case WsEventTypes.tool_result: {
							const parsedResult = WsToolResultEventSchema.safeParse(payload);
							if (parsedResult.success) {
								applyToolResult(messageContext, parsedResult.data);
							} else {
								await logError(
									LogType.cli,
									projectName,
									sessionId,
									`invalid tool_result payload: ${JSON.stringify(payload)}`,
									parsedResult.error,
								);
							}
							break;
						}
						case WsEventTypes.subagent: {
							// A subagent's private transcript, streamed by the
							// parent agent. It is kept apart from the session
							// history: the parent only stores the aggregate
							// result, so this is the only record of the run.
							const parsedSubAgent = SubAgentEventSchema.safeParse(payload);
							if (parsedSubAgent.success) {
								ingestSubAgentEvent(parsedSubAgent.data);
							} else {
								await logError(
									LogType.cli,
									projectName,
									sessionId,
									`invalid subagent payload: ${JSON.stringify(payload)}`,
									parsedSubAgent.error,
								);
							}
							break;
						}
						case WsEventTypes.mcp: {
							// The full MCP status list, pushed on open and after
							// every connect/disconnect/config change: the /mcp
							// menu renders exactly this.
							const parsedStatus = McpStatusPayloadSchema.safeParse(payload);
							if (parsedStatus.success) {
								mcp.setServers(parsedStatus.data.servers);
							} else {
								await logError(
									LogType.cli,
									projectName,
									sessionId,
									`invalid mcp payload: ${JSON.stringify(payload)}`,
									parsedStatus.error,
								);
							}
							break;
						}
						case WsEventTypes.background: {
							// The full background-process list, pushed on open
							// and after every register/unregister/kill: the
							// /background-process menu renders exactly this.
							const parsedProcesses =
								BackgroundProcessListPayloadSchema.safeParse(payload);
							if (parsedProcesses.success) {
								backgroundProcesses.setProcesses(
									parsedProcesses.data.processes,
								);
							} else {
								await logError(
									LogType.cli,
									projectName,
									sessionId,
									`invalid background payload: ${JSON.stringify(payload)}`,
									parsedProcesses.error,
								);
							}
							break;
						}
						case WsEventTypes.reasoning_end: {
							const parsed = ReasoningEndPayloadSchema.safeParse(payload);
							if (parsed.success) {
								messageContext.setMessageHistory(prev => {
									// Find the last reasoning_content entry (may not be the last message)
									let lastReasoningIndex = -1;
									for (let i = prev.length - 1; i >= 0; i--) {
										if (prev[i]?.role === 'reasoning_content') {
											lastReasoningIndex = i;
											break;
										}
									}
									if (lastReasoningIndex === -1) return prev;
									const next = [...prev];
									const msg = next[lastReasoningIndex]!;
									next[lastReasoningIndex] = {
										...msg,
										reasoningDone: true,
										durationMs: (msg.durationMs ?? 0) + parsed.data.durationMs,
									};
									return next;
								});
							}
							break;
						}
						case WsEventTypes.token_usage: {
							const parsed = TokenUsagePayloadSchema.safeParse(payload);
							if (parsed.success) {
								setting.model.setModelState({turnOutputTokens: parsed.data.outputTokens});
							}
							break;
						}
					}
				} catch (error) {
					await logError(
						LogType.cli,
						projectName,
						sessionId,
						'failed to handle incoming message',
						error,
					);
				}
			};

			socketInstance.onerror = async event => {
				await logError(
					LogType.cli,
					projectName,
					sessionId,
					`socket error: ${event.type}`,
				);
				socketInstance.close();
			};

			socketInstance.onclose = async () => {
				if (isMounted) {
					socketInstance.close();
					reconnectTimeoutRef.current = setTimeout(() => {
						connect();
					}, reconnectDelayRef.current);
					isMounted = false;
				}
			};
		}

		connect();

		return () => {
			isMounted = false;
			if (reconnectTimeoutRef.current) {
				clearTimeout(reconnectTimeoutRef.current);
			}
			if (socket) {
				socket.close();
			}
		};
	}, [sessionId]);

	return (
		<SocketContext.Provider value={socket}>{children}</SocketContext.Provider>
	);
}