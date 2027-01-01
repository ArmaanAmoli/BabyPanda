import {describe, expect, test} from 'bun:test';
import {CHROME_STOPS, GLINT_ICE, GLINT_WHITE} from '../theme';
import {
	SHIMMER_ECHO_TAIL,
	SHIMMER_LEAD,
	SHIMMER_REST,
	hexToRgb,
	mixHex,
	rgbToHex,
	shimmerBaseColor,
	shimmerCharColor,
	shimmerCycleLength,
	shimmerIsPeak,
	shimmerPosition,
} from './shimmer';

const WIDE_WORD = 'Photosynthesizing';
const WORD_LENGTH = WIDE_WORD.length;

describe('hexToRgb / rgbToHex', () => {
	test('parses a six-digit hex into channels', () => {
		expect(hexToRgb('#ff8000')).toEqual([255, 128, 0]);
		expect(hexToRgb('#000000')).toEqual([0, 0, 0]);
		expect(hexToRgb('#ffffff')).toEqual([255, 255, 255]);
	});

	test('formats channels back to a zero-padded hex', () => {
		expect(rgbToHex([255, 128, 0])).toBe('#ff8000');
		expect(rgbToHex([0, 0, 0])).toBe('#000000');
	});

	test('clamps out-of-range channels', () => {
		expect(rgbToHex([-10, 300, 127.6])).toBe('#00ff80');
	});
});

describe('mixHex', () => {
	test('returns the base at amount 0 and the highlight at amount 1', () => {
		expect(mixHex('#000000', '#ffffff', 0)).toBe('#000000');
		expect(mixHex('#000000', '#ffffff', 1)).toBe('#ffffff');
	});

	test('blends linearly halfway', () => {
		expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
	});

	test('clamps the amount', () => {
		expect(mixHex('#000000', '#ffffff', -1)).toBe('#000000');
		expect(mixHex('#000000', '#ffffff', 2)).toBe('#ffffff');
	});
});

describe('shimmerBaseColor', () => {
	test('the gradient ends with the first and last stops', () => {
		expect(shimmerBaseColor(0, WORD_LENGTH)).toBe(CHROME_STOPS[0]);
		expect(shimmerBaseColor(WORD_LENGTH - 1, WORD_LENGTH)).toBe(
			CHROME_STOPS[CHROME_STOPS.length - 1]!,
		);
	});

	test('a five-character word lands exactly on the five stops', () => {
		for (let index = 0; index < CHROME_STOPS.length; index++) {
			expect(shimmerBaseColor(index, CHROME_STOPS.length)).toBe(CHROME_STOPS[index]);
		}
	});

	test('intermediate characters blend between their neighbouring stops', () => {
		// 9 characters spread 4 stop steps: index 1 sits halfway between stops 0 and 1
		expect(shimmerBaseColor(1, 9)).toBe(mixHex(CHROME_STOPS[0]!, CHROME_STOPS[1]!, 0.5));
		expect(shimmerBaseColor(3, 9)).toBe(mixHex(CHROME_STOPS[1]!, CHROME_STOPS[2]!, 0.5));
	});

	test('a word of one character does not divide by zero', () => {
		expect(shimmerBaseColor(0, 1)).toBe(CHROME_STOPS[Math.floor((CHROME_STOPS.length - 1) / 2)]!);
	});
});

describe('shimmerPosition', () => {
	test('starts the glint off the left edge of the word', () => {
		expect(shimmerPosition(0, 10)).toBe(-SHIMMER_LEAD);
	});

	test('reaches the first character after the lead frames', () => {
		expect(shimmerPosition(SHIMMER_LEAD, 10)).toBe(0);
	});

	test('repeats after a full cycle', () => {
		const cycle = shimmerCycleLength(10);
		expect(shimmerPosition(cycle, 10)).toBe(shimmerPosition(0, 10));
	});

	test('the cycle covers the word, the lead, the echo tail and the rest', () => {
		expect(shimmerCycleLength(7)).toBe(7 + SHIMMER_LEAD + SHIMMER_ECHO_TAIL + SHIMMER_REST);
	});
});

describe('shimmerCharColor', () => {
	test('leaves a far character in the mirror base', () => {
		expect(shimmerCharColor(0, 10, 10)).toBe(shimmerBaseColor(0, 10));
	});

	test('the peak character is white-hot', () => {
		expect(shimmerCharColor(3, 10, 3)).toBe(GLINT_WHITE);
		expect(shimmerIsPeak(3, 3)).toBe(true);
		expect(shimmerIsPeak(3, 2)).toBe(false);
		expect(shimmerIsPeak(3, 4)).toBe(false);
	});

	test('the echo sits four characters behind the peak, iced but not white', () => {
		const base = shimmerBaseColor(1, 10);
		expect(shimmerCharColor(1, 10, 5)).toBe(mixHex(base, GLINT_ICE, 0.4));
	});

	test('the main facet whitens a character one away from the peak', () => {
		const base = shimmerBaseColor(2, 10);
		const neighbour = shimmerCharColor(2, 10, 3);
		expect(neighbour).not.toBe(base);
		expect(neighbour).not.toBe(GLINT_WHITE);
	});

	test('the echo is gone before the cycle restarts', () => {
		const cycle = shimmerCycleLength(WORD_LENGTH);
		const lastFrame = cycle - 1;
		for (let index = 0; index < WORD_LENGTH; index++) {
			expect(shimmerCharColor(index, WORD_LENGTH, shimmerPosition(lastFrame, WORD_LENGTH))).toBe(
				shimmerBaseColor(index, WORD_LENGTH),
			);
		}
		// Well before the restart: the sweep and its echo have both left the word
		for (let index = 0; index < WORD_LENGTH; index++) {
			expect(
				shimmerCharColor(
					index,
					WORD_LENGTH,
					shimmerPosition(WORD_LENGTH + SHIMMER_ECHO_TAIL + 1, WORD_LENGTH),
				),
			).toBe(shimmerBaseColor(index, WORD_LENGTH));
		}
	});

	test('a one-character word can still glint to white and rest', () => {
		expect(shimmerCharColor(0, 1, 0)).toBe(GLINT_WHITE);
		expect(shimmerCharColor(0, 1, -2)).toBe(shimmerBaseColor(0, 1));
		expect(shimmerCycleLength(1)).toBe(1 + SHIMMER_LEAD + SHIMMER_ECHO_TAIL + SHIMMER_REST);
	});
});
