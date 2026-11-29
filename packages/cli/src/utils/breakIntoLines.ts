import type {ChatMessage, MessageLine} from '../types';
import {ContentType} from '@baby-panda/types';
import {visibleWidth} from './markdown/ansi';
import {renderMarkdown} from './markdown/render';
import {splitSettledMarkdown} from './markdown/stream';
import type {MarkdownTheme} from './markdown/theme';

export type {MessageLine};

/**
 * Turns one chat message into the terminal rows the transcript draws.
 *
 * Rendering and wrapping both live in `utils/markdown`: the renderer knows the
 * block structure, which is what lets a code block be a continuous band and a
 * table wrap instead of being cut off. What is left here is splitting the
 * rendered rows into `MessageLine`s and measuring each one.
 *
 * Only the settled half of a streaming message is rendered, so a half-written
 * fence never appears as a code block that is about to become prose.
 */
export function breakMessageIntoLines(
	message: ChatMessage,
	maxWidth: number,
	theme: MarkdownTheme,
): MessageLine[] {
	const {content, role, createdAt} = message;

	// tool-call entries render as a component, not as text lines
	if (role === ContentType.tool_call) return [];

	const {settled} = splitSettledMarkdown(content);
	const rows = renderMarkdown(settled, {
		width: maxWidth,
		theme,
		// Reasoning reads as background rather than as content, which is what
		// the collapsed row's dim treatment already said.
		dim: role === ContentType.reasoning_content,
	});

	return rows.map((row, index) => ({
		content: row,
		role,
		createdAt,
		isFirstLine: index === 0,
		lineLength: visibleWidth(row),
	}));
}
