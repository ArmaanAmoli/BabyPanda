/**
 * Width maths for strings that already carry ANSI escape sequences.
 *
 * Escape sequences occupy no terminal columns, so anything that measures or
 * cuts a styled string has to step over them. The renderer needs this for
 * code lines, which are highlighted before they are wrapped.
 */

import wcwidth from 'ts-wcwidth';

const ESC = 27;

/** True when the byte at `index` starts an escape sequence. */
function isEscape(text: string, index: number): boolean {
	return text.charCodeAt(index) === ESC && text[index + 1] === '[';
}

/** Index just past the escape sequence starting at `index`. */
function escapeEnd(text: string, index: number): number {
	let cursor = index + 2;
	while (cursor < text.length) {
		const code = text.charCodeAt(cursor);
		const isParameter = (code >= 48 && code <= 57) || code === 59;
		if (!isParameter) return cursor + 1;
		cursor += 1;
	}
	return cursor;
}

/** Visible width of a styled string, in terminal columns. */
export function visibleWidth(text: string): number {
	let width = 0;
	let index = 0;
	while (index < text.length) {
		if (isEscape(text, index)) {
			index = escapeEnd(text, index);
			continue;
		}
		// Surrogate pairs are one column, not two.
		const codePoint = text.codePointAt(index);
		const character = String.fromCodePoint(codePoint!);
		width += wcwidth(character);
		index += character.length;
	}
	return width;
}

/**
 * Splits a styled string into chunks of at most `width` visible columns.
 *
 * The split is deliberately character-exact rather than word-aware: this is
 * used for code, where breaking a token in half is honest and breaking a line
 * at a space would silently change what the code says. Escape sequences are
 * carried onto the chunk that needs them and closed at the end of each chunk,
 * so no chunk leaks styling into the next.
 */
export function chunkByWidth(text: string, width: number): string[] {
	if (width <= 0) return [text];

	const chunks: string[] = [];
	let current = '';
	let currentWidth = 0;
	let index = 0;

	const closeChunk = () => {
		chunks.push(current);
		current = '';
		currentWidth = 0;
	};

	while (index < text.length) {
		if (isEscape(text, index)) {
			const end = escapeEnd(text, index);
			current += text.slice(index, end);
			index = end;
			continue;
		}

		const codePoint = text.codePointAt(index);
		const character = String.fromCodePoint(codePoint!);
		const characterWidth = wcwidth(character);

		if (currentWidth + characterWidth > width) {
			closeChunk();
			continue;
		}

		current += character;
		currentWidth += characterWidth;
		index += character.length;
	}

	if (current !== '') closeChunk();
	if (chunks.length === 0) chunks.push('');
	return chunks;
}

/**
 * Wraps a styled code line, preferring to break at a space.
 *
 * Breaking "as Token" into "as To" and "ken," is what makes a wrapped code
 * block look broken rather than merely long. A space is a free place to break
 * — no character is dropped either way — so the last one that fits is used.
 * A line with no space in reach, a long string literal or a URL, falls back to
 * the character-exact split.
 */
export function wrapCodeLine(text: string, width: number): string[] {
	if (width <= 0) return [text];
	if (visibleWidth(text) <= width) return [text];

	const chunks: string[] = [];
	let remaining = text;

	while (visibleWidth(remaining) > width) {
		const spaceEnd = lastSpaceWithin(remaining, width);
		if (spaceEnd <= 0) {
			chunks.push(...chunkByWidth(remaining, width));
			return chunks;
		}
		chunks.push(remaining.slice(0, spaceEnd));
		remaining = remaining.slice(spaceEnd);
	}

	if (remaining.length > 0) chunks.push(remaining);
	return chunks;
}

/**
 * Byte index just past the last space that fits in `width`, or -1 when there
 * is none. Leading indentation is not a break candidate: breaking there would
 * hand back a row of nothing but the indent.
 */
function lastSpaceWithin(text: string, width: number): number {
	let index = 0;
	let used = 0;
	let lastSpaceEnd = -1;
	let seenContent = false;

	while (index < text.length) {
		if (isEscape(text, index)) {
			index = escapeEnd(text, index);
			continue;
		}

		const codePoint = text.codePointAt(index);
		const character = String.fromCodePoint(codePoint!);
		const characterWidth = wcwidth(character);
		if (used + characterWidth > width) break;

		used += characterWidth;
		index += character.length;

		if (character === ' ' && seenContent) lastSpaceEnd = index;
		if (character !== ' ') seenContent = true;
	}

	return lastSpaceEnd;
}
