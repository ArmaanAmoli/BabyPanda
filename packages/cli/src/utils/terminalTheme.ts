import type {RgbColor} from './terminal/color';

const BLACK: RgbColor = {r: 0, g: 0, b: 0};
const WHITE: RgbColor = {r: 255, g: 255, b: 255};

/** A small tint is enough to identify the selection without becoming a band. */
const BACKGROUND_BLEND = 0.08;

const ANSI_COLORS = [
	'#000000',
	'#800000',
	'#008000',
	'#808000',
	'#000080',
	'#800080',
	'#008080',
	'#c0c0c0',
	'#808080',
	'#ff0000',
	'#00ff00',
	'#ffff00',
	'#0000ff',
	'#ff00ff',
	'#00ffff',
	'#ffffff',
] as const;

function channel(value: number): number {
	return Math.max(0, Math.min(255, Math.round(value)));
}

function hexChannel(value: number): string {
	return channel(value).toString(16).padStart(2, '0');
}

export function formatRgbColor(color: RgbColor): string {
	return `#${hexChannel(color.r)}${hexChannel(color.g)}${hexChannel(color.b)}`;
}

export function colorLuminance(color: RgbColor): number {
	return (0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b) / 255;
}

function blendColor(background: RgbColor, target: RgbColor): string {
	return formatRgbColor({
		r: background.r + (target.r - background.r) * BACKGROUND_BLEND,
		g: background.g + (target.g - background.g) * BACKGROUND_BLEND,
		b: background.b + (target.b - background.b) * BACKGROUND_BLEND,
	});
}

function environmentBackground(): RgbColor | null {
	const colorScheme = process.env['COLORFGBG'];
	if (!colorScheme) return null;
	const backgroundIndex = Number.parseInt(
		colorScheme.split(';').at(-1) ?? '',
		10,
	);
	const hex = ANSI_COLORS[backgroundIndex];
	if (!hex) return null;
	return {
		r: Number.parseInt(hex.slice(1, 3), 16),
		g: Number.parseInt(hex.slice(3, 5), 16),
		b: Number.parseInt(hex.slice(5, 7), 16),
	};
}

/**
 * Build a selection fill from the terminal's own background color.
 *
 * The exact OSC 11 color is preferred. A foreground response is enough to
 * infer the broad theme when the terminal does not answer background queries,
 * and COLORFGBG is the final fallback for terminals that support neither.
 */
export function getFocusedMessageBackground(
	background: RgbColor | null,
	foreground: RgbColor | null,
): string | undefined {
	let effectiveBackground = background;
	if (!effectiveBackground && foreground) {
		effectiveBackground = colorLuminance(foreground) < 0.5 ? WHITE : BLACK;
	}
	effectiveBackground ??= environmentBackground();
	if (!effectiveBackground) return undefined;

	const target = colorLuminance(effectiveBackground) < 0.5 ? WHITE : BLACK;
	return blendColor(effectiveBackground, target);
}
