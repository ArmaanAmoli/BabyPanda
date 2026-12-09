import {
	type ServerStreamChunkSchemaType,
	type ContentType,
	type Role,
} from '@baby-panda/types';
import type {ChatMessage, MessagesContext} from '../types';

/** Pure variant: appends a stream chunk, merging with the trailing message. */
export function appendStreamChunk(
	messages: ChatMessage[],
	role: Role | ContentType,
	content: string,
): ChatMessage[] {
	const last = messages.at(-1);
	if (last == null || last.role !== role) {
		return [...messages, {role, content, createdAt: Date.now()}];
	}
	return [...messages.slice(0, -1), {...last, content: last.content + content}];
}

export async function appendMessageHistory(
	chunk: ServerStreamChunkSchemaType,
	messageContext: MessagesContext,
) {
	const {setMessageHistory, lastRole} = messageContext;
	if (lastRole.current == null || lastRole.current != chunk.role) {
		lastRole.current = chunk.role;
		setMessageHistory(prev =>
			appendStreamChunk(prev, chunk.role, chunk.content),
		);
	} else {
		setMessageHistory(prev =>
			appendStreamChunk(prev, chunk.role, chunk.content),
		);
	}
}
