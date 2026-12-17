import {ContentType, Role} from '@baby-panda/types';
import {decodeToolCallBatch, type ChatMessage} from '../types';

/**
 * A short key that names the agent's current activity, derived from the message
 * array. It is the single signal the responding verb rotates on.
 *
 * The key changes exactly when the run moves to a new kind of work:
 *
 * - the stream switches between prose (`content`) and thinking
 *   (`reasoning_content`), in either direction;
 * - a new tool-call batch is appended — each batch carries its own id, so two
 *   back-to-back tool calls still read as two different activities.
 *
 * Streaming further chunks of the same kind leaves the key untouched, so the
 * verb holds still while one phase streams and only changes when the phase
 * does. Messages that are not the agent's work (the user's own prompt, skill
 * notices) are skipped, so they never rotate the verb on their own.
 */
export function activitySignature(messages: readonly ChatMessage[]): string {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index]!;
		if (message.role === ContentType.tool_call) {
			const batch = decodeToolCallBatch(message.content);
			return `tool:${batch?.id ?? index}`;
		}
		if (message.role === ContentType.reasoning_content) {
			return 'reasoning';
		}
		if (
			message.role === ContentType.content ||
			message.role === Role.assistant
		) {
			return 'content';
		}
	}
	return 'none';
}
