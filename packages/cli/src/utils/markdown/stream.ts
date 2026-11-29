/**
 * Splitting a streaming markdown message into what is safe to draw.
 *
 * A message arrives one chunk at a time, and the renderer is pure: whatever
 * text it is given, it draws. Drawing a half-written construct is what makes a
 * transcript flicker, because the construct changes representation the moment
 * it completes — an open fence is a growing code block until the closing
 * fence arrives, and then the whole thing becomes prose.
 *
 * So the trailing block is held back until it closes. Everything before it is
 * settled and never reflows.
 */

/** A fence marker: three or more backticks or tildes. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Inline delimiters that flip representation when they close.
 *
 * `__` is deliberately absent: it is far more often a snake_case identifier
 * than an emphasis marker, and holding a line back for one would delay real
 * content for nothing.
 */
const INLINE_DELIMITERS = ['**', '~~'] as const;

export interface SettledMarkdown {
	/** Markdown that can be rendered now without changing shape later. */
	readonly settled: string;
	/** The trailing block that is still being written. */
	readonly pending: string;
}

/** Splits a partially-received markdown message at its last settled block. */
export function splitSettledMarkdown(source: string): SettledMarkdown {
	const lines = source.split('\n');
	let settledLines = lines.length;

	const fence = findOpenFence(lines);
	if (fence != null) {
		settledLines = fence;
	} else {
		// A line that ends mid-delimiter is about to become styled text;
		// drawing the literal asterisks first would show them and then take
		// them away.
		const lastContent = lastNonEmptyLine(lines);
		if (lastContent >= 0 && hasUnclosedInline(lines[lastContent]!)) {
			settledLines = lastContent;
		}
	}

	// Trailing blank lines belong to the pending half: they are the gap the
	// next block has not arrived into yet.
	while (settledLines > 0 && lines[settledLines - 1]!.trim() === '') {
		settledLines -= 1;
	}

	const settled = lines.slice(0, settledLines).join('\n');
	return {settled, pending: source.slice(settled.length)};
}

/** True when a line opens a delimiter it never closes. */
function hasUnclosedInline(line: string): boolean {
	return INLINE_DELIMITERS.some(
		delimiter => line.split(delimiter).length % 2 === 0,
	);
}

/** The line an unclosed fence opens on, or null when every fence is closed. */
function findOpenFence(lines: readonly string[]): number | null {
	let marker: string | null = null;
	let openedAt = -1;

	for (const [index, line] of lines.entries()) {
		const fence = FENCE.exec(line);
		if (fence == null) continue;

		if (marker == null) {
			// An info string may not contain the marker's own character, or the
			// line is a closing fence rather than an opening one.
			if (fence[1]!.startsWith('`') && fence[2]!.includes('`')) continue;
			marker = fence[1]!;
			openedAt = index;
			continue;
		}

		const closes =
			fence[1]![0] === marker[0] && fence[1]!.length >= marker.length;
		if (closes && fence[2]!.trim() === '') {
			marker = null;
			openedAt = -1;
		}
	}

	return marker == null ? null : openedAt;
}

function lastNonEmptyLine(lines: readonly string[]): number {
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		if (lines[index]!.trim() !== '') return index;
	}
	return -1;
}
