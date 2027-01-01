import {
	type ServerStreamChunkSchemaType,
	ContentType,
	type Role,
} from '@baby-panda/types';
import type {ChatMessage, MessagesContext} from '../types';

/**
 * Index of the entry a chunk of `role` merges into, searching backwards and
 * skipping only `content` / `reasoning_content` entries. Anything else (user,
 * tool call, skill, error, …) is a real boundary and stops the search.
 *
 * Merging by iteration — not by adjacency — is what keeps an interleaved
 * `content, reasoning, content` stream into one content entry and one
 * reasoning entry instead of splitting the reply across entries.
 */
function findMergeIndex(messages: ChatMessage[], role: Role | ContentType): number {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index]!;
		if (message.role === role) return index;
		if (
			message.role === ContentType.content ||
			message.role === ContentType.reasoning_content
		) {
			continue;
		}
		return -1;
	}
	return -1;
}

function mergeInto(
	messages: ChatMessage[],
	index: number,
	content: string,
): ChatMessage[] {
	const entry = messages[index]!;
	const merged: ChatMessage = {
		...entry,
		content: entry.content + content,
	};
	// A reasoning chunk merged into an entry whose segment was already closed
	// by `reasoning_end` (a late chunk after content started) is appended but
	// must not reopen the live state: keep `reasoningDone` and the accumulated
	// duration untouched. A chunk arriving while the segment is still open
	// resets `reasoningDone` to false as before.
	if (entry.role === ContentType.reasoning_content && entry.reasoningDone !== true) {
		merged.reasoningDone = false;
	}
	return [...messages.slice(0, index), merged, ...messages.slice(index + 1)];
}

/** Pure variant: appends a stream chunk, merging with the same-iteration entry. */
export function appendStreamChunk(
	messages: ChatMessage[],
	role: Role | ContentType,
	content: string,
): ChatMessage[] {
	const mergeIndex = findMergeIndex(messages, role);
	if (mergeIndex === -1) {
		return [...messages, {role, content, createdAt: Date.now()}];
	}
	return mergeInto(messages, mergeIndex, content);
}

export async function appendMessageHistory(
	chunk: ServerStreamChunkSchemaType,
	messageContext: MessagesContext,
) {
	const {setMessageHistory, lastRole} = messageContext;
	lastRole.current = chunk.role;
	setMessageHistory(prev => appendStreamChunk(prev, chunk.role, chunk.content));
}
