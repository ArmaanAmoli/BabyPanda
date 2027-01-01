import {ContentType, Role} from '@baby-panda/types';
import type {SubAgentEvent} from '@baby-panda/types';
import type {ChatMessage} from '../types';
import {appendStreamChunk} from './appendMessageHistory';
import {
	appendToolCallBatchTo,
	applyToolResultTo,
	failRunningToolCallsIn,
} from './toolCallHistory';

export type SubAgentStatus = 'running' | 'done' | 'failed';

/**
 * One spawned subagent and its private transcript, as shown by the SubAgent
 * view. The parent session only keeps the aggregate result, so this state is
 * the only live record of what the subagent is doing; it is fed by the
 * `subagent` WebSocket events and discarded when the CLI exits.
 */
export interface SubAgentState {
	callId: string;
	name: string;
	purpose: string;
	model: string;
	reasoningEffort: string;
	prompt: string;
	status: SubAgentStatus;
	messages: ChatMessage[];
	startedAt: number;
	endedAt: number | null;
}

/**
 * An entry synthesized from an event that arrived before its `start`, which
 * the socket can reorder. It carries everything the event itself knows, so
 * the run is never dropped for want of a header.
 */
function placeholder(event: SubAgentEvent): SubAgentState {
	return {
		callId: event.callId,
		name: event.name,
		purpose: event.purpose,
		model: event.model ?? '',
		reasoningEffort: event.reasoningEffort ?? '',
		prompt: event.prompt ?? '',
		status: 'running',
		messages: [],
		startedAt: Date.now(),
		endedAt: null,
	};
}

function updateEntry(
	state: SubAgentState[],
	event: SubAgentEvent,
	update: (entry: SubAgentState) => SubAgentState,
): SubAgentState[] {
	const index = state.findIndex(entry => entry.callId === event.callId);
	if (index === -1) {
		return [...state, update(placeholder(event))];
	}
	const next = [...state];
	next[index] = update(next[index]!);
	return next;
}

/** Applies one `subagent` WebSocket event to the tracked subagents. */
export function applySubAgentEvent(
	state: SubAgentState[],
	event: SubAgentEvent,
): SubAgentState[] {
	switch (event.event) {
		case 'start': {
			// A repeated `start` is the same run announced twice; the first
			// entry owns the transcript, so the second is ignored.
			if (state.some(entry => entry.callId === event.callId)) return state;
			const entry = placeholder(event);
			// The prompt is the subagent's own user message: it leads the
			// transcript exactly as a user message leads the parent's.
			entry.messages = event.prompt
				? [
						{
							role: Role.user,
							content: event.prompt,
							createdAt: Date.now(),
						},
					]
				: [];
			return [...state, entry];
		}
		case 'content':
		case 'reasoning_content': {
			if (!event.content) return state;
			const role =
				event.event === 'content'
					? ContentType.content
					: ContentType.reasoning_content;
			const chunk = event.content;
			return updateEntry(state, event, entry => ({
				...entry,
				messages: appendStreamChunk(entry.messages, role, chunk),
			}));
		}
		case 'tool_call': {
			if (!event.toolCalls) return state;
			const toolCalls = event.toolCalls;
			return updateEntry(state, event, entry => ({
				...entry,
				messages: appendToolCallBatchTo(entry.messages, toolCalls),
			}));
		}
		case 'tool_result': {
			if (!event.toolResult) return state;
			const toolResult = event.toolResult;
			return updateEntry(state, event, entry => ({
				...entry,
				messages: applyToolResultTo(entry.messages, toolResult),
			}));
		}
		case 'error': {
			if (!event.content && !event.error) return state;
			const message = event.content ?? event.error ?? 'Subagent error';
			return updateEntry(state, event, entry => ({
				...entry,
				messages: [
					...entry.messages,
					{
						role: ContentType.error,
						content: message,
						createdAt: Date.now(),
					},
				],
			}));
		}
		case 'reasoning_end': {
			if (event.durationMs == null) return state;
			return updateEntry(state, event, entry => {
				// Find the index of the last reasoning_content message
				let lastReasoningIdx = -1;
				for (let i = entry.messages.length - 1; i >= 0; i--) {
					if (entry.messages[i]?.role === ContentType.reasoning_content) {
						lastReasoningIdx = i;
						break;
					}
				}
				if (lastReasoningIdx === -1) return entry;
				const newMessages = [...entry.messages];
				const msg = newMessages[lastReasoningIdx]!;
				newMessages[lastReasoningIdx] = {
					...msg,
					reasoningDone: true,
					durationMs: (msg.durationMs ?? 0) + event.durationMs!,
				};
				return { ...entry, messages: newMessages };
			});
		}
		case 'end':
			return updateEntry(state, event, entry => ({
				...entry,
				status: event.success === false ? 'failed' : 'done',
				endedAt: Date.now(),
				// A run that ended without a result for a call leaves it
				// running forever otherwise; the parent transcript does the
				// same on a crash.
				messages: failRunningToolCallsIn(entry.messages),
			}));
		default:
			return state;
	}
}
