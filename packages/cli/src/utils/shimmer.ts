/**
 * The chrome glint that sweeps across the responding verb.
 *
 * The effect is a polished silver mirror (a fixed gradient spread evenly
 * across the word) under a sharp, diamond-like glint that travels one
 * character per frame: a white-hot peak, an ice-blue rim around it, and a
 * faint second facet trailing behind it. The mirror does not move — only the
 * glint does. After the glint leaves the word there is a short rest, so each
 * pass reads as a reflection catching the light.
 *
 * Everything here is pure so the animation can be reasoned about (and tested)
 * without a terminal: given a frame number and a word length, `shimmerPosition`
 * says where the glint's peak is, and `shimmerCharColor` says what colour a
 * single character gets. `shimmerBaseColor` is the unlit mirror.
 */

import {CHROME_STOPS, GLINT_ICE, GLINT_WHITE} from '../theme';

/** Frames the glint rests off-word before the first character is lit. */
export const SHIMMER_LEAD = 2;

/** Frames the glint takes to leave the word (the echo trails the peak). */
export const SHIMMER_ECHO_TAIL = 6;

/** Frames of stillness between two glints, so each pass reads as a reflection. */
export const SHIMMER_REST = 12;

/** Distance behind the peak where the echo (second facet) is centred. */
export const SHIMMER_ECHO_OFFSET = 4;

/** How lit the echo facet is at its own centre (0..1). */
export const SHIMMER_ECHO_STRENGTH = 0.4;

/** Half-width of the echo facet, in characters. */
export const SHIMMER_ECHO_RADIUS = 1.5;

/** Parse a `#rrggbb` colour into its channels. */
export function hexToRgb(hex: string): [number, number, number] {
	const value = hex.slice(1);
	return [
		parseInt(value.slice(0, 2), 16),
		parseInt(value.slice(2, 4), 16),
		parseInt(value.slice(4, 6), 16),
	];
}

/** Format channels back to a `#rrggbb` colour, clamped and zero-padded. */
export function rgbToHex(rgb: readonly number[]): string {
	return `#${rgb
		.map(channel =>
			Math.round(Math.max(0, Math.min(255, channel)))
				.toString(16)
				.padStart(2, '0'),
		)
		.join('')}`;
}

/** Linear blend from `base` toward `highlight`; `amount` is clamped to 0..1. */
export function mixHex(
	base: string,
	highlight: string,
	amount: number,
): string {
	const t = Math.max(0, Math.min(1, amount));
	const [br, bg, bb] = hexToRgb(base);
	const [hr, hg, hb] = hexToRgb(highlight);
	return rgbToHex([br + (hr - br) * t, bg + (hg - bg) * t, bb + (hb - bb) * t]);
}

/**
 * The mirror base at `index` of a word of `wordLength`: `CHROME_STOPS` spread
 * evenly across the word by `index / (length - 1)`, blending linearly between
 * neighbouring stops. The base does not move with the glint. A word of one
 * character gets the middle stop.
 */
export function shimmerBaseColor(index: number, wordLength: number): string {
	if (wordLength <= 1) {
		return CHROME_STOPS[Math.floor((CHROME_STOPS.length - 1) / 2)]!;
	}
	const span = (index / (wordLength - 1)) * (CHROME_STOPS.length - 1);
	const left = Math.floor(span);
	const right = Math.min(CHROME_STOPS.length - 1, left + 1);
	return mixHex(CHROME_STOPS[left]!, CHROME_STOPS[right]!, span - left);
}

/** Main facet of the glint: sharp, centered on `position`, radius two. */
function mainFacet(index: number, position: number): number {
	return Math.max(0, 1 - Math.abs(index - position) / 2);
}

/** Echo facet: faint, trailing `SHIMMER_ECHO_OFFSET` characters behind the peak. */
function echoFacet(index: number, position: number): number {
	return SHIMMER_ECHO_STRENGTH * Math.max(
		0,
		1 - Math.abs(index - position + SHIMMER_ECHO_OFFSET) / SHIMMER_ECHO_RADIUS,
	);
}

/**
 * Whether `index` sits exactly on the glint's peak for this frame. The peak
 * character is white-hot and drawn bold; `position` is integer-valued, so
 * `mainFacet === 1` can only happen at `index === position`.
 */
export function shimmerIsPeak(index: number, position: number): boolean {
	return index === position;
}

/**
 * The colour of the character at `index` for a word of `wordLength` glinted at
 * `position`: the mirror base, iced by the trailing echo, then whitened by
 * the main facet.
 */
export function shimmerCharColor(
	index: number,
	wordLength: number,
	position: number,
): string {
	const base = shimmerBaseColor(index, wordLength);
	const main = mainFacet(index, position);
	const echo = echoFacet(index, position);
	const iced = mixHex(base, GLINT_ICE, echo);
	return mixHex(iced, mixHex(GLINT_ICE, GLINT_WHITE, main), main);
}

/** Frames in one full glint-and-rest cycle for a word of `wordLength`. */
export function shimmerCycleLength(wordLength: number): number {
	return wordLength + SHIMMER_LEAD + SHIMMER_ECHO_TAIL + SHIMMER_REST;
}

/**
 * Where the glint's peak sits for a given frame, in character indices. It
 * starts `SHIMMER_LEAD` characters left of the word so the sweep enters from
 * off-word, and is `SHIMMER_ECHO_TAIL + SHIMMER_REST` frames past the end
 * before the next sweep begins.
 */
export function shimmerPosition(frame: number, wordLength: number): number {
	const cycle = shimmerCycleLength(wordLength);
	return (frame % cycle) - SHIMMER_LEAD;
}
