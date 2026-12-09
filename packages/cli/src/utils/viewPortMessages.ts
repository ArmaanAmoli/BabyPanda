import {ContentType} from '@baby-panda/types';
import type {ChatMessage, ViewPortMessage} from '../types';
import {breakMessageIntoLines} from './breakIntoLines';
import {PADDING_APP} from '../layout';

const PADDING_MESSAGE_BOX = 1;
const MARGIN_TOP_MESSAGE_BOX = 1;

/** Width available for wrapping a single message line. */
export function messageWrapWidth(columns: number): number {
	return (
		columns -
		(MARGIN_TOP_MESSAGE_BOX + 2 * PADDING_APP + 2 * PADDING_MESSAGE_BOX)
	);
}

/**
 * Wraps every message into the lines the transcript renders. Tool-call
 * entries carry no text: they render through ToolCallMessage instead.
 */
export function buildViewPortMessages(
	messages: ChatMessage[],
	columns: number,
): ViewPortMessage[] {
	const maxWidth = messageWrapWidth(columns);
	return messages.map(message => ({
		role: message.role,
		createdAt: message.createdAt,
		lines:
			message.role === ContentType.tool_call
				? []
				: breakMessageIntoLines(message, maxWidth),
	}));
}
