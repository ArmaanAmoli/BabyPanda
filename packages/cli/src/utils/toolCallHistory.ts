import {ContentType} from '@baby-panda/types';
import type {WsToolCallRequest, WsToolResultEvent} from '@baby-panda/types';
import type {
	ChatMessage,
	MessagesContext,
	ToolCallBatch,
	ToolCallEntry,
} from '../types';
import {decodeToolCallBatch, encodeToolCallBatch} from '../types';

let batchCounter = 0;

function nextBatchId(): string {
	batchCounter += 1;
	return `toolcall-${Date.now()}-${batchCounter}`;
}

/** Pure variant of {@link appendToolCallBatch} for callers holding an array. */
export function appendToolCallBatchTo(
	messages: ChatMessage[],
	requests: WsToolCallRequest[],
): ChatMessage[] {
	if (requests.length === 0) return messages;
	const batch: ToolCallBatch = {
		id: nextBatchId(),
		createdAt: Date.now(),
		calls: requests.map(request => ({
			id: request.id,
			name: request.name,
			arguments: request.arguments,
			status: 'running',
		})),
	};
	return [
		...messages,
		{
			role: ContentType.tool_call,
			content: encodeToolCallBatch(batch),
			createdAt: batch.createdAt,
		},
	];
}

/** Appends one tool-call batch as a new `tool_call` history entry. */
export function appendToolCallBatch(
	messageContext: MessagesContext,
	requests: WsToolCallRequest[],
): void {
	if (requests.length === 0) return;
	messageContext.lastRole.current = ContentType.tool_call;
	messageContext.setMessageHistory(previous =>
		appendToolCallBatchTo(previous, requests),
	);
}

/** Pure variant of {@link applyToolResult} for callers holding an array. */
export function applyToolResultTo(
	messages: ChatMessage[],
	event: WsToolResultEvent,
): ChatMessage[] {
	// update the last tool_call entry that contains this call id
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index]!;
		if (message.role !== ContentType.tool_call) continue;
		const batch = decodeToolCallBatch(message.content);
		if (batch == null || !batch.calls.some(call => call.id === event.id)) {
			continue;
		}
		const calls: ToolCallEntry[] = batch.calls.map(call =>
			call.id === event.id
				? {
						...call,
						status: event.success ? 'done' : 'failed',
						error: event.error,
						before: event.before,
						stats: event.stats,
						pages: event.pages,
					}
				: call,
		);
		const next = [...messages];
		next[index] = {
			...message,
			content: encodeToolCallBatch({...batch, calls}),
		};
		return next;
	}
	return messages;
}

/** Applies a tool_result event to the batch entry that contains the call id. */
export function applyToolResult(
	messageContext: MessagesContext,
	event: WsToolResultEvent,
): void {
	messageContext.setMessageHistory(previous =>
		applyToolResultTo(previous, event),
	);
}

/** Pure variant of {@link failRunningToolCalls} for callers holding an array. */
export function failRunningToolCallsIn(messages: ChatMessage[]): ChatMessage[] {
	let changed = false;
	const next = messages.map(message => {
		if (message.role !== ContentType.tool_call) return message;
		const batch = decodeToolCallBatch(message.content);
		if (batch == null) return message;
		if (!batch.calls.some(call => call.status === 'running')) return message;
		changed = true;
		return {
			...message,
			content: encodeToolCallBatch({
				...batch,
				calls: batch.calls.map(call =>
					call.status === 'running'
						? {
								...call,
								status: 'failed',
								error: call.error ?? 'no result recorded',
							}
						: call,
				),
			}),
		};
	});
	return changed ? next : messages;
}

/**
 * When the response ends, any call still marked running never got a result
 * event (crash / abort): mark it failed so history reflects what happened.
 */
export function failRunningToolCalls(messageContext: MessagesContext): void {
	messageContext.setMessageHistory(previous =>
		failRunningToolCallsIn(previous),
	);
}
