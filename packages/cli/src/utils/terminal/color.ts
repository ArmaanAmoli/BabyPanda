const ESC = '\x1b';

export type TerminalColorKind = 'foreground' | 'background';

export interface RgbColor {
	r: number;
	g: number;
	b: number;
}

export interface TerminalColorResponse {
	/** Offset of the OSC response in the input buffer. */
	index: number;
	/** Number of characters occupied by the response. */
	length: number;
	kind: TerminalColorKind;
	/** Null when the terminal used a color format we do not understand. */
	color: RgbColor | null;
}

const FOREGROUND_PREFIX = `${ESC}]10;`;
const BACKGROUND_PREFIX = `${ESC}]11;`;
const TERMINAL_COLOR_PREFIXES = [FOREGROUND_PREFIX, BACKGROUND_PREFIX] as const;

export const TERMINAL_FOREGROUND_QUERY = `${FOREGROUND_PREFIX}?\x07`;
export const TERMINAL_BACKGROUND_QUERY = `${BACKGROUND_PREFIX}?\x07`;

function findTerminator(
	buffer: string,
	start: number,
): {index: number; length: number} | null {
	const bellIndex = buffer.indexOf('\x07', start);
	const stringTerminatorIndex = buffer.indexOf(`${ESC}\\`, start);

	if (bellIndex === -1 && stringTerminatorIndex === -1) return null;
	if (bellIndex === -1) {
		return {index: stringTerminatorIndex, length: 2};
	}
	if (stringTerminatorIndex === -1) {
		return {index: bellIndex, length: 1};
	}
	return bellIndex < stringTerminatorIndex
		? {index: bellIndex, length: 1}
		: {index: stringTerminatorIndex, length: 2};
}

function colorByte(hex: string): number {
	const value = Number.parseInt(hex, 16);
	switch (hex.length) {
		case 1:
			return value * 17;
		case 2:
			return value;
		case 3:
			return Math.round((value / 0xfff) * 255);
		default:
			return Math.round((value / 0xffff) * 255);
	}
}

function parseColorPayload(payload: string): RgbColor | null {
	const trimmed = payload.trim();
	const rgbMatch =
		/^(?:rgb|rgba):([\da-f]{1,4})\/([\da-f]{1,4})\/([\da-f]{1,4})(?:\/[\da-f]{1,4})?$/i.exec(
			trimmed,
		);
	if (rgbMatch) {
		return {
			r: colorByte(rgbMatch[1]!),
			g: colorByte(rgbMatch[2]!),
			b: colorByte(rgbMatch[3]!),
		};
	}

	const hexMatch = /^#([\da-f]{6})$/i.exec(trimmed);
	if (hexMatch) {
		return {
			r: Number.parseInt(hexMatch[1]!.slice(0, 2), 16),
			g: Number.parseInt(hexMatch[1]!.slice(2, 4), 16),
			b: Number.parseInt(hexMatch[1]!.slice(4, 6), 16),
		};
	}

	return null;
}

function earliestPrefix(
	buffer: string,
): {kind: TerminalColorKind; index: number; prefix: string} | null {
	const foregroundIndex = buffer.indexOf(FOREGROUND_PREFIX);
	const backgroundIndex = buffer.indexOf(BACKGROUND_PREFIX);

	if (foregroundIndex === -1 && backgroundIndex === -1) return null;
	if (backgroundIndex === -1) {
		return {
			kind: 'foreground',
			index: foregroundIndex,
			prefix: FOREGROUND_PREFIX,
		};
	}
	if (foregroundIndex === -1) {
		return {
			kind: 'background',
			index: backgroundIndex,
			prefix: BACKGROUND_PREFIX,
		};
	}
	return foregroundIndex < backgroundIndex
		? {
				kind: 'foreground',
				index: foregroundIndex,
				prefix: FOREGROUND_PREFIX,
			}
		: {
				kind: 'background',
				index: backgroundIndex,
				prefix: BACKGROUND_PREFIX,
			};
}

/** Find a complete OSC 10/11 color response in the input buffer. */
export function findTerminalColorResponse(
	buffer: string,
): TerminalColorResponse | null {
	const prefix = earliestPrefix(buffer);
	if (!prefix) return null;

	const terminator = findTerminator(
		buffer,
		prefix.index + prefix.prefix.length,
	);
	if (!terminator) return null;

	const payload = buffer.slice(
		prefix.index + prefix.prefix.length,
		terminator.index,
	);
	return {
		index: prefix.index,
		length: terminator.index + terminator.length - prefix.index,
		kind: prefix.kind,
		color: parseColorPayload(payload),
	};
}

/**
 * Offset of an OSC 10/11 response whose terminator has not arrived yet.
 * The caller must wait for more input instead of forwarding the partial
 * escape sequence to the keyboard handler.
 */
export function findIncompleteTerminalColorResponse(
	buffer: string,
): number | null {
	const prefix = earliestPrefix(buffer);
	if (prefix) {
		const terminator = findTerminator(
			buffer,
			prefix.index + prefix.prefix.length,
		);
		if (!terminator) return prefix.index;
	}

	// The response may have been split anywhere inside its prefix. In that
	// case the complete prefix is not present yet, so look for a proper
	// prefix at the end of the pending input and retain it for the next chunk.
	let incompleteIndex: number | null = null;
	for (const colorPrefix of TERMINAL_COLOR_PREFIXES) {
		for (let length = 1; length < colorPrefix.length; length++) {
			if (!buffer.endsWith(colorPrefix.slice(0, length))) continue;

			const index = buffer.length - length;
			if (incompleteIndex === null || index < incompleteIndex) {
				incompleteIndex = index;
			}
		}
	}

	return incompleteIndex;
}
