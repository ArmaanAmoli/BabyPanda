/* eslint-disable no-control-regex -- these assertions are about the
   escape sequences the renderer emits, so the patterns name them. */
import {describe, expect, test} from 'bun:test';
import {
	detectColorLevel,
	detectStyleLevel,
	mixRgb,
	probeTerminalColors,
	resolveMarkdownTheme,
	rgbToAnsi256,
	type Rgb,
} from './theme';

const ESC = '\u001B';

const DARK = {r: 0x14, g: 0x16, b: 0x1a};
const LIGHT = {r: 0xf5, g: 0xf5, b: 0xf5};

function fullTheme(background: Rgb | null = DARK) {
	return resolveMarkdownTheme({
		env: {TERM: 'xterm-256color', COLORTERM: 'truecolor'},
		isTTY: true,
		colors: {background, foreground: {r: 0xd4, g: 0xd8, b: 0xdd}},
	});
}

describe('detectStyleLevel', () => {
	test('a pipe has no theme to inherit', () => {
		expect(detectStyleLevel({TERM: 'xterm-256color'}, false)).toBe('plain');
	});

	test('a dumb terminal gets plain text', () => {
		expect(detectStyleLevel({TERM: 'dumb'}, true)).toBe('plain');
	});

	test('NO_COLOR keeps attributes but takes the surfaces away', () => {
		expect(detectStyleLevel({TERM: 'xterm', NO_COLOR: '1'}, true)).toBe(
			'attributes',
		);
	});

	test('a colour terminal gets the full vocabulary', () => {
		expect(detectStyleLevel({TERM: 'xterm-256color'}, true)).toBe('full');
	});
});

describe('detectColorLevel', () => {
	test('COLORTERM advertises truecolor', () => {
		expect(detectColorLevel({COLORTERM: 'truecolor'}, true)).toBe('truecolor');
	});

	test('a 256-colour TERM without COLORTERM is still 256', () => {
		expect(detectColorLevel({TERM: 'xterm-256color'}, true)).toBe('ansi256');
	});

	test('a bare TERM is 16 colours', () => {
		expect(detectColorLevel({TERM: 'xterm'}, true)).toBe('ansi16');
	});
});

describe('mixRgb', () => {
	test('a zero ratio leaves the base alone', () => {
		expect(mixRgb(DARK, LIGHT, 0)).toEqual(DARK);
	});

	test('a full ratio reaches the target', () => {
		expect(mixRgb(DARK, LIGHT, 1)).toEqual(LIGHT);
	});

	test('the ratio is clamped', () => {
		expect(mixRgb(DARK, LIGHT, 5)).toEqual(LIGHT);
		expect(mixRgb(DARK, LIGHT, -5)).toEqual(DARK);
	});

	test('mixing happens in linear light, not in the encoded values', () => {
		// Half of each in encoded sRGB would be 132, which reads as far too
		// dark for a half-and-half mix of near-black and near-white.
		expect(mixRgb(DARK, LIGHT, 0.5).r).toBeGreaterThan(170);
	});
});

describe('rgbToAnsi256', () => {
	test('every channel lands inside the palette', () => {
		for (const channel of [0, 1, 47, 95, 134, 175, 214, 254, 255]) {
			const index = rgbToAnsi256({r: channel, g: channel, b: channel});
			expect(index).toBeGreaterThanOrEqual(16);
			expect(index).toBeLessThanOrEqual(255);
		}
	});

	test('a neutral colour may use the greyscale ramp', () => {
		expect(rgbToAnsi256({r: 128, g: 128, b: 128})).toBeGreaterThanOrEqual(232);
	});

	test('a saturated colour stays in the cube', () => {
		expect(rgbToAnsi256({r: 198, g: 120, b: 221})).toBeLessThan(232);
	});
});

describe('resolveMarkdownTheme', () => {
	test('the plain level emits nothing at all', () => {
		const theme = resolveMarkdownTheme({env: {TERM: 'dumb'}, isTTY: true});
		expect(theme.level).toBe('plain');
		expect(theme.attributes.bold).toBe('');
		expect(theme.surface('chip')).toBe('');
		expect(theme.token('keyword')).toBe('');
		expect(theme.reset).toBe('');
		expect(theme.hasSurfaces).toBe(false);
	});

	test('the attributes level keeps attributes but no surfaces', () => {
		const theme = resolveMarkdownTheme({
			env: {TERM: 'xterm-256color', NO_COLOR: '1'},
			isTTY: true,
		});
		expect(theme.level).toBe('attributes');
		expect(theme.attributes.bold).toBe(`${ESC}[1m`);
		expect(theme.surface('chip')).toBe('');
		expect(theme.hasSurfaces).toBe(false);
	});

	test('a 16-colour terminal highlights from its own palette', () => {
		const theme = resolveMarkdownTheme({env: {TERM: 'xterm'}, isTTY: true});
		expect(theme.token('keyword')).toBe(`${ESC}[35m`);
		expect(theme.hasSurfaces).toBe(false);
	});

	test('surfaces are derived from the background the terminal reported', () => {
		const dark = fullTheme(DARK).surface('chip');
		const light = fullTheme(LIGHT).surface('chip');
		expect(dark).not.toBe(light);
		expect(dark).toMatch(/^\u001B\[48;2;\d+;\d+;\d+m$/);
	});

	test('a chip carries more of the foreground than a band', () => {
		const theme = fullTheme();
		const chip = theme.surface('chip');
		const band = theme.surface('band');
		const channels = (code: string) =>
			code
				.replace(/^\u001B\[48;2|m$/g, '')
				.split(';')
				.map(Number);
		const distance = (code: string) =>
			channels(code).reduce((sum, value) => sum + Math.abs(value - 0x14), 0);
		expect(distance(chip)).toBeGreaterThan(distance(band));
	});

	test('a silent terminal falls back to the dark surfaces', () => {
		const theme = resolveMarkdownTheme({
			env: {TERM: 'xterm-256color', COLORTERM: 'truecolor'},
			isTTY: true,
			colors: {background: null, foreground: null},
		});
		expect(theme.surface('chip')).toBe(`${ESC}[48;2;34;39;46m`);
		expect(theme.surface('band')).toBe(`${ESC}[48;2;26;30;36m`);
	});

	test('the light override picks the light palette', () => {
		const dark = fullTheme().token('keyword');
		const light = resolveMarkdownTheme({
			env: {TERM: 'xterm-256color', COLORTERM: 'truecolor'},
			isTTY: true,
			colors: {background: null, foreground: null},
			background: 'light',
		}).token('keyword');
		expect(dark).not.toBe(light);
	});

	test('the foreground reset leaves the background alone', () => {
		expect(fullTheme().resetForeground).toBe(`${ESC}[39m`);
	});
});

describe('probeTerminalColors', () => {
	function fakeStreams() {
		const listeners: ((chunk: string) => void)[] = [];
		const written: string[] = [];
		const output = {
			isTTY: true,
			write(chunk: string) {
				written.push(chunk);
				return true;
			},
		} as unknown as NodeJS.WriteStream;
		const input = {
			isTTY: true,
			isRaw: false,
			setRawMode(mode: boolean) {
				input.isRaw = mode;
			},
			resume() {},
			on(event: string, listener: (chunk: string) => void) {
				if (event === 'data') listeners.push(listener);
				return input;
			},
			off() {
				return input;
			},
		} as unknown as NodeJS.ReadStream;
		return {
			output,
			input,
			written,
			emit(chunk: string) {
				for (const listener of listeners) listener(chunk);
			},
		};
	}

	test('a terminal that answers is parsed', async () => {
		const streams = fakeStreams();
		const pending = probeTerminalColors(1000, streams.output, streams.input);
		streams.emit('\u001B]11;rgb:1414/1616/1a1a\u001B\\');
		streams.emit('\u001B]10;rgb:d4d4/d8d8/dddd\u001B\\');
		expect(await pending).toEqual({
			background: {r: 0x14, g: 0x16, b: 0x1a},
			foreground: {r: 0xd4, g: 0xd8, b: 0xdd},
		});
	});

	test('raw mode is restored afterwards', async () => {
		const streams = fakeStreams();
		const pending = probeTerminalColors(1000, streams.output, streams.input);
		expect(streams.input.isRaw).toBe(true);
		streams.emit('\u001B]11;rgb:0000/0000/0000\u0007');
		streams.emit('\u001B]10;rgb:ffff/ffff/ffff\u0007');
		await pending;
		expect(streams.input.isRaw).toBe(false);
	});

	test('a silent terminal resolves with no colours', async () => {
		const streams = fakeStreams();
		expect(await probeTerminalColors(1, streams.output, streams.input)).toEqual(
			{
				background: null,
				foreground: null,
			},
		);
	});

	test('a non-tty stream never queries', async () => {
		const streams = fakeStreams();
		(streams.output as {isTTY: boolean}).isTTY = false;
		expect(await probeTerminalColors(1, streams.output, streams.input)).toEqual(
			{
				background: null,
				foreground: null,
			},
		);
		expect(streams.written).toEqual([]);
	});
});
