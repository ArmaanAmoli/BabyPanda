/**
 * Terminal-native styling for the markdown renderer.
 *
 * The transcript inherits the user's terminal instead of overriding it: text
 * is drawn in the terminal's own foreground with SGR attributes, and the few
 * surfaces that need a tint are mixed from the terminal's real background
 * colour, queried once at startup. Nothing here emits a fixed hue, so a dark
 * theme, a light theme and an unusual palette each get a palette that belongs
 * to them.
 */

/** A colour in 8-bit sRGB. */
export interface Rgb {
	readonly r: number;
	readonly g: number;
	readonly b: number;
}

/** Surfaces the renderer tints behind text. */
export type SurfaceKind = 'chip' | 'band';

/** SGR attributes the renderer can apply to a run of text. */
export type MarkdownAttribute =
	'bold' | 'dim' | 'italic' | 'underline' | 'strike' | 'inverse';

/** How much styling the terminal accepts at all. */
export type StyleLevel = 'full' | 'attributes' | 'plain';

/** How many colours the terminal can address. */
export type ColorLevel = 'truecolor' | 'ansi256' | 'ansi16' | 'none';

/** Which background the surfaces should be mixed for. */
export type BackgroundChoice = 'auto' | 'dark' | 'light';

/**
 * Token classes the highlighter emits. Prose never carries a hue — only code
 * does, because there the hue distinguishes a keyword from a string rather
 * than decorating.
 */
export type TokenKind =
	| 'codespan'
	| 'keyword'
	| 'string'
	| 'comment'
	| 'number'
	| 'type'
	| 'function'
	| 'property'
	| 'tag'
	| 'attribute'
	| 'diffAdd'
	| 'diffRemove'
	| 'diffMeta';

/** The two colours a terminal reports about itself. */
export interface TerminalColors {
	readonly background: Rgb | null;
	readonly foreground: Rgb | null;
}

/**
 * A resolved styling vocabulary. Every member is an escape sequence or an
 * empty string, so a renderer can concatenate without branching on the
 * terminal's capabilities.
 */
export interface MarkdownTheme {
	/** Opening SGR code per attribute; empty when the level forbids it. */
	readonly attributes: Readonly<Record<MarkdownAttribute, string>>;
	/** Opening background code for a surface, or '' when unsupported. */
	surface(kind: SurfaceKind): string;
	/** Opening foreground code for a token class, or '' for default text. */
	token(kind: TokenKind): string;
	/** Resets every attribute and colour. */
	readonly reset: string;
	/**
	 * Returns text to the default foreground without touching the background,
	 * so highlighted code can sit on a tinted band without punching holes in
	 * it.
	 */
	readonly resetForeground: string;
	/** True when a tinted surface can be emitted rather than faked. */
	readonly hasSurfaces: boolean;
	/** The level this theme was resolved at, for diagnostics and tests. */
	readonly level: StyleLevel;
}

// ---------------------------------------------------------------------------
// Colour maths
//
// Mixing happens in linear light rather than in the encoded sRGB values.
// Blending encoded values understates the step: a half-and-half mix of a dark
// background and a light foreground lands mid-way through the encoded range,
// which reads as far too dark, and it shifts the hue on the way there. Linear
// light gives the perceptually even step a surface tint needs.
// ---------------------------------------------------------------------------

function toLinear(channel: number): number {
	const encoded = channel / 255;
	return encoded <= 0.040_45
		? encoded / 12.92
		: Math.pow((encoded + 0.055) / 1.055, 2.4);
}

function fromLinear(linear: number): number {
	const encoded =
		linear <= 0.003_130_8
			? linear * 12.92
			: 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
	return Math.round(Math.min(1, Math.max(0, encoded)) * 255);
}

/** Blends `b` into `a`; `ratio` is how much of `b` the result carries. */
export function mixRgb(a: Rgb, b: Rgb, ratio: number): Rgb {
	const t = Math.min(1, Math.max(0, ratio));
	return {
		r: fromLinear(toLinear(a.r) * (1 - t) + toLinear(b.r) * t),
		g: fromLinear(toLinear(a.g) * (1 - t) + toLinear(b.g) * t),
		b: fromLinear(toLinear(a.b) * (1 - t) + toLinear(b.b) * t),
	};
}

/** Relative luminance, used only to guess a foreground when none was probed. */
function luminance(color: Rgb): number {
	return (
		0.2126 * toLinear(color.r) +
		0.7152 * toLinear(color.g) +
		0.0722 * toLinear(color.b)
	);
}

/** Formats a colour as a `#rrggbb` literal, for logs and test failures. */
export function formatRgb(color: Rgb): string {
	const hex = (channel: number) =>
		Math.round(channel).toString(16).padStart(2, '0');
	return `#${hex(color.r)}${hex(color.g)}${hex(color.b)}`;
}

// ---------------------------------------------------------------------------
// Surface derivation
// ---------------------------------------------------------------------------

/** How much of the foreground each surface carries. */
const SURFACE_MIX: Record<SurfaceKind, number> = {
	// A chip has to read as an object at a glance, so it takes the most.
	chip: 0.12,
	// A code band sits behind many rows and must stay quieter than a chip.
	band: 0.06,
};

/**
 * Surfaces used when the terminal never answered the background query. They
 * are tuned for a dark background, which is the safer guess: a too-dark
 * surface on a light terminal is merely invisible, while a too-light one
 * washes the text out.
 */
const FALLBACK_SURFACES: Record<SurfaceKind, Rgb> = {
	chip: {r: 0x22, g: 0x27, b: 0x2e},
	band: {r: 0x1a, g: 0x1e, b: 0x24},
};

/** Foreground assumed when the terminal did not report one. */
function assumedForeground(background: Rgb): Rgb {
	return luminance(background) < 0.2
		? {r: 0xd4, g: 0xd8, b: 0xdd}
		: {r: 0x2a, g: 0x2f, b: 0x36};
}

/** The tint for a surface, derived from the terminal's own colours. */
export function deriveSurface(
	kind: SurfaceKind,
	background: Rgb,
	foreground: Rgb,
): Rgb {
	return mixRgb(background, foreground, SURFACE_MIX[kind]);
}

// ---------------------------------------------------------------------------
// Capability detection
// ---------------------------------------------------------------------------

/** How many colours the terminal can address, from the environment alone. */
export function detectColorLevel(
	env: NodeJS.ProcessEnv,
	isTTY: boolean,
): ColorLevel {
	if (!isTTY) return 'none';
	const colorterm = env['COLORTERM'] ?? '';
	if (colorterm === 'truecolor' || colorterm === '24bit') return 'truecolor';
	const term = env['TERM'] ?? '';
	if (term.includes('256color')) return 'ansi256';
	return 'ansi16';
}

/** How much styling the terminal accepts, from the environment alone. */
export function detectStyleLevel(
	env: NodeJS.ProcessEnv,
	isTTY: boolean,
): StyleLevel {
	// A pipe or a file has no theme to inherit and no reason to carry escapes.
	if (!isTTY) return 'plain';
	if (env['TERM'] === 'dumb') return 'plain';
	// NO_COLOR suppresses colour but not attributes: bold and underline still
	// carry meaning, and `inverse` is an attribute rather than a colour.
	if ('NO_COLOR' in env) return 'attributes';
	return 'full';
}

// ---------------------------------------------------------------------------
// Escape emission
// ---------------------------------------------------------------------------

const ATTRIBUTE_CODES: Record<MarkdownAttribute, string> = {
	bold: '1',
	dim: '2',
	italic: '3',
	underline: '4',
	strike: '9',
	inverse: '7',
};

/**
 * Quantises a colour to the xterm 256-colour palette. The 6x6x6 cube is
 * preferred over the greyscale ramp because it keeps the tint's hue, which
 * is the only thing distinguishing a chip from a band.
 */
export function rgbToAnsi256(color: Rgb): number {
	const cube = (channel: number) => {
		const levels = [0, 95, 135, 175, 215, 255];
		let best = 0;
		let bestDistance = Number.POSITIVE_INFINITY;
		for (const [index, level] of levels.entries()) {
			const distance = Math.abs(channel - level);
			if (distance < bestDistance) {
				bestDistance = distance;
				best = index;
			}
		}
		return best;
	};

	const r = cube(color.r);
	const g = cube(color.g);
	const b = cube(color.b);
	const cubeIndex = 16 + 36 * r + 6 * g + b;

	// A greyscale index is only better when the colour really is neutral.
	const average = (color.r + color.g + color.b) / 3;
	const greyIndex = 232 + Math.round(((average - 8) / 247) * 23);
	const spread = Math.max(
		Math.abs(color.r - color.g),
		Math.abs(color.g - color.b),
		Math.abs(color.r - color.b),
	);

	return spread <= 6 && greyIndex >= 232 && greyIndex <= 255
		? greyIndex
		: cubeIndex;
}

function backgroundCode(
	color: Rgb,
	level: ColorLevel,
	allowed: boolean,
): string {
	if (!allowed) return '';
	if (level === 'truecolor') {
		return `\u001B[48;2;${color.r};${color.g};${color.b}m`;
	}
	if (level === 'ansi256') {
		return `\u001B[48;5;${rgbToAnsi256(color)}m`;
	}
	return '';
}

function foregroundCode(color: Rgb, level: ColorLevel): string {
	if (level === 'truecolor') {
		return `\u001B[38;2;${color.r};${color.g};${color.b}m`;
	}
	if (level === 'ansi256') {
		return `\u001B[38;5;${rgbToAnsi256(color)}m`;
	}
	return '';
}

// ---------------------------------------------------------------------------
// Syntax palettes
//
// A hue palette cannot be derived from an arbitrary background the way a
// surface tint can, so there are exactly two, chosen by the luminance of the
// background the terminal reported. On a 16-colour terminal the classes fall
// back to the terminal's own palette, which is the only version of this that
// truly syncs.
// ---------------------------------------------------------------------------

const DARK_TOKENS: Record<TokenKind, Rgb> = {
	// Inline code is the one coloured thing in prose. It has to stand apart
	// from the terminal's foreground without becoming a highlight.
	codespan: {r: 0x56, g: 0xb6, b: 0xc2},
	keyword: {r: 0xc6, g: 0x78, b: 0xdd},
	string: {r: 0x98, g: 0xc3, b: 0x79},
	comment: {r: 0x7d, g: 0x85, b: 0x90},
	number: {r: 0xd1, g: 0x9a, b: 0x66},
	type: {r: 0xe5, g: 0xc0, b: 0x7b},
	function: {r: 0x61, g: 0xaf, b: 0xef},
	property: {r: 0xe0, g: 0x6c, b: 0x75},
	tag: {r: 0xe0, g: 0x6c, b: 0x75},
	attribute: {r: 0xd1, g: 0x9a, b: 0x66},
	diffAdd: {r: 0x98, g: 0xc3, b: 0x79},
	diffRemove: {r: 0xe0, g: 0x6c, b: 0x75},
	diffMeta: {r: 0x7d, g: 0x85, b: 0x90},
};

const LIGHT_TOKENS: Record<TokenKind, Rgb> = {
	codespan: {r: 0x0e, g: 0x74, b: 0x90},
	keyword: {r: 0x82, g: 0x50, b: 0xdf},
	string: {r: 0x11, g: 0x63, b: 0x29},
	comment: {r: 0x6e, g: 0x77, b: 0x81},
	number: {r: 0x95, g: 0x38, b: 0x00},
	type: {r: 0x8a, g: 0x5a, b: 0x00},
	function: {r: 0x09, g: 0x69, b: 0xda},
	property: {r: 0xcf, g: 0x22, b: 0x2e},
	tag: {r: 0xcf, g: 0x22, b: 0x2e},
	attribute: {r: 0x95, g: 0x38, b: 0x00},
	diffAdd: {r: 0x11, g: 0x63, b: 0x29},
	diffRemove: {r: 0xcf, g: 0x22, b: 0x2e},
	diffMeta: {r: 0x6e, g: 0x77, b: 0x81},
};

/** The 16-colour stand-in for each token class. */
const ANSI16_TOKENS: Record<TokenKind, string> = {
	codespan: '36',
	keyword: '35',
	string: '32',
	comment: '90',
	number: '33',
	type: '33',
	function: '34',
	property: '31',
	tag: '31',
	attribute: '33',
	diffAdd: '32',
	diffRemove: '31',
	diffMeta: '90',
};

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

export interface ResolveThemeOptions {
	readonly env?: NodeJS.ProcessEnv;
	readonly isTTY?: boolean;
	/** Colours reported by the terminal; missing members fall back. */
	readonly colors?: TerminalColors;
	/** Forces the palette direction, for `/theme` and for tests. */
	readonly background?: BackgroundChoice;
}

/**
 * Builds the styling vocabulary for one run. Pure: everything it needs is
 * passed in, so tests can resolve a theme for a terminal that does not exist.
 */
export function resolveMarkdownTheme(
	options: ResolveThemeOptions = {},
): MarkdownTheme {
	const env = options.env ?? process.env;
	const isTTY = options.isTTY ?? process.stdout.isTTY === true;
	const level = detectStyleLevel(env, isTTY);
	const colors = options.colors ?? {background: null, foreground: null};

	if (level === 'plain') {
		return {
			attributes: emptyAttributes(),
			surface: () => '',
			token: () => '',
			reset: '',
			resetForeground: '',
			hasSurfaces: false,
			level,
		};
	}

	const colorLevel = detectColorLevel(env, isTTY);
	const probed = colors.background;
	const background =
		probed ??
		(options.background === 'light'
			? {r: 0xf2, g: 0xf2, b: 0xf2}
			: {r: 0x12, g: 0x14, b: 0x18});
	const foreground = colors.foreground ?? assumedForeground(background);

	const attributes = {} as Record<MarkdownAttribute, string>;
	for (const attribute of Object.keys(ATTRIBUTE_CODES) as MarkdownAttribute[]) {
		attributes[attribute] = `\u001B[${ATTRIBUTE_CODES[attribute]}m`;
	}

	// NO_COLOR keeps attributes but takes the tinted surfaces away, so the
	// level gates surfaces as well as the colour depth.
	const hasSurfaces =
		level === 'full' &&
		(colorLevel === 'truecolor' || colorLevel === 'ansi256');
	const surfaces = new Map<SurfaceKind, string>();
	for (const kind of ['chip', 'band'] as const) {
		const color =
			probed == null && options.background !== 'auto'
				? FALLBACK_SURFACES[kind]
				: deriveSurface(kind, background, foreground);
		surfaces.set(kind, backgroundCode(color, colorLevel, hasSurfaces));
	}

	// The palette follows the background the terminal reported; without one it
	// follows the same dark guess the surfaces do.
	const isLight =
		options.background === 'light' ||
		(options.background !== 'dark' && luminance(background) >= 0.2);
	const tokens = new Map<TokenKind, string>();
	for (const kind of Object.keys(ANSI16_TOKENS) as TokenKind[]) {
		tokens.set(
			kind,
			colorLevel === 'ansi16'
				? `\u001B[${ANSI16_TOKENS[kind]}m`
				: foregroundCode(
						isLight ? LIGHT_TOKENS[kind] : DARK_TOKENS[kind],
						colorLevel,
					),
		);
	}

	return {
		attributes,
		surface: kind => surfaces.get(kind) ?? '',
		token: kind => tokens.get(kind) ?? '',
		reset: '\u001B[0m',
		resetForeground: '\u001B[39m',
		hasSurfaces,
		level,
	};
}

function emptyAttributes(): Record<MarkdownAttribute, string> {
	return {
		bold: '',
		dim: '',
		italic: '',
		underline: '',
		strike: '',
		inverse: '',
	};
}

// ---------------------------------------------------------------------------
// Terminal colour query
// ---------------------------------------------------------------------------

const QUERY_BACKGROUND = '\u001B]11;?\u0007';
const QUERY_FOREGROUND = '\u001B]10;?\u0007';

/** The default budget for the query: long enough for a local terminal. */
export const PROBE_TIMEOUT_MS = 100;

/**
 * Asks the terminal for its own background and foreground colours.
 *
 * Terminals answer an OSC query only while input is in raw mode, because the
 * reply carries no newline and a line-disciplined tty would hold it forever.
 * The query is therefore issued with raw mode on and restored afterwards, and
 * it never waits longer than the budget — a terminal that stays silent simply
 * gets the fallback palette.
 *
 * Bytes read while waiting are consumed. That is safe here because the query
 * runs before the UI takes over the keyboard, and the window is short.
 */
export function probeTerminalColors(
	timeoutMs: number = PROBE_TIMEOUT_MS,
	output: NodeJS.WriteStream = process.stdout,
	input: NodeJS.ReadStream = process.stdin,
): Promise<TerminalColors> {
	const silent: TerminalColors = {background: null, foreground: null};
	if (output.isTTY !== true || input.isTTY !== true) {
		return Promise.resolve(silent);
	}

	return new Promise<TerminalColors>(resolve => {
		let buffer = '';
		let settled = false;
		const wasRaw = input.isRaw === true;

		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			input.off('data', onData);
			if (!wasRaw) {
				try {
					input.setRawMode?.(false);
				} catch {
					// A stream that cannot leave raw mode is left as it was.
				}
			}
			resolve({
				background: parseOscColor(buffer, 11),
				foreground: parseOscColor(buffer, 10),
			});
		};

		function onData(chunk: Buffer | string) {
			buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
			if (buffer.includes('\u001B]11;') && buffer.includes('\u001B]10;')) {
				finish();
			}
		}

		const timer = setTimeout(finish, timeoutMs);
		input.on('data', onData);
		if (!wasRaw) {
			try {
				input.setRawMode?.(true);
			} catch {
				finish();
				return;
			}
		}
		input.resume();
		output.write(QUERY_BACKGROUND + QUERY_FOREGROUND);
	});
}

/** Reads one colour out of an OSC reply buffer. */
function parseOscColor(buffer: string, index: 10 | 11): Rgb | null {
	const reply = new RegExp(
		`\u001B]${index};([^\u0007\u001B]*)(?:\u0007|\u001B\\\\)`,
	).exec(buffer);
	if (reply == null) return null;

	const value = reply[1]!;
	const components = /^rgb:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)/i.exec(value);
	if (components != null) {
		return {
			r: scaleChannel(components[1]!),
			g: scaleChannel(components[2]!),
			b: scaleChannel(components[3]!),
		};
	}

	const hex = /^#([0-9a-f]{6})$/i.exec(value);
	if (hex != null) {
		const packed = Number.parseInt(hex[1]!, 16);
		return {
			r: (packed >> 16) & 0xff,
			g: (packed >> 8) & 0xff,
			b: packed & 0xff,
		};
	}

	return null;
}

/**
 * Scales one reported channel to 8 bits. The OSC spec allows any precision,
 * and terminals in practice report 16 bits, 8 bits, or 4.
 */
function scaleChannel(component: string): number {
	const value = Number.parseInt(component, 16);
	const bits = component.length * 4;
	return Math.round((value / (2 ** bits - 1)) * 255);
}
