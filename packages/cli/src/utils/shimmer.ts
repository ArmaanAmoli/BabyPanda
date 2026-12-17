/**
 * The gloss ("shimmer") that sweeps across the responding verb.
 *
 * The effect is a bright highlight that travels across the characters of the
 * word one frame at a time: each character is drawn in the verb's base colour
 * blended toward white by how close it is to the highlight's current position.
 * The highlight enters from the left, crosses the word, rests for a few frames
 * and starts again — the same character-by-character colour sweep Claude Code
 * runs over its spinner verbs.
 *
 * Everything here is pure so the animation can be reasoned about (and tested)
 * without a terminal: given a frame number and a word length, `shimmerPosition`
 * says where the highlight is, and `shimmerCharColor` says what colour a single
 * character gets.
 */

/** Characters of fade on each side of the highlight's peak. */
export const SHIMMER_FALLOFF = 3;

/** Frames the highlight rests off-word between two sweeps. */
export const SHIMMER_PAUSE = 4;

/** How far the peak character is blended toward white (0..1). */
export const SHIMMER_PEAK = 0.85;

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
 * How lit a character is, from 0 (base colour) to 1 (peak of the highlight).
 * Falls off linearly with the character's distance from the highlight.
 */
export function shimmerIntensity(
	index: number,
	position: number,
	falloff: number = SHIMMER_FALLOFF,
): number {
	return Math.max(0, 1 - Math.abs(index - position) / falloff);
}

/** Frames in one full sweep-and-rest cycle for a word of `wordLength`. */
export function shimmerCycleLength(
	wordLength: number,
	falloff: number = SHIMMER_FALLOFF,
	pause: number = SHIMMER_PAUSE,
): number {
	return wordLength + 2 * falloff + pause;
}

/**
 * Where the highlight's peak sits for a given frame, in character indices.
 * It starts `falloff` characters left of the word so the sweep enters from
 * off-word, crosses to `falloff` past the last character, then rests.
 */
export function shimmerPosition(
	frame: number,
	wordLength: number,
	falloff: number = SHIMMER_FALLOFF,
	pause: number = SHIMMER_PAUSE,
): number {
	const cycle = shimmerCycleLength(wordLength, falloff, pause);
	return (frame % cycle) - falloff;
}

/**
 * The colour of the character at `index` for a base colour and a highlight
 * position: the base blended toward white by the character's shimmer intensity.
 */
export function shimmerCharColor(
	base: string,
	index: number,
	position: number,
	falloff: number = SHIMMER_FALLOFF,
): string {
	return mixHex(
		base,
		'#ffffff',
		shimmerIntensity(index, position, falloff) * SHIMMER_PEAK,
	);
}
