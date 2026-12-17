import {describe, expect, test} from 'bun:test';
import {
	SHIMMER_FALLOFF,
	SHIMMER_PAUSE,
	SHIMMER_PEAK,
	hexToRgb,
	mixHex,
	rgbToHex,
	shimmerCharColor,
	shimmerCycleLength,
	shimmerIntensity,
	shimmerPosition,
} from './shimmer';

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

describe('shimmerIntensity', () => {
	test('peaks at the highlight position', () => {
		expect(shimmerIntensity(4, 4)).toBe(1);
	});

	test('falls to zero at the falloff distance', () => {
		expect(shimmerIntensity(4 + SHIMMER_FALLOFF, 4)).toBe(0);
		expect(shimmerIntensity(4 - SHIMMER_FALLOFF, 4)).toBe(0);
	});

	test('never goes negative beyond the falloff', () => {
		expect(shimmerIntensity(20, 0)).toBe(0);
		expect(shimmerIntensity(0, 20)).toBe(0);
	});
});

describe('shimmerPosition', () => {
	test('starts the highlight off the left edge of the word', () => {
		expect(shimmerPosition(0, 10)).toBe(-SHIMMER_FALLOFF);
	});

	test('reaches the first character after the falloff frames', () => {
		expect(shimmerPosition(SHIMMER_FALLOFF, 10)).toBe(0);
	});

	test('repeats after a full cycle', () => {
		const cycle = shimmerCycleLength(10);
		expect(shimmerPosition(cycle, 10)).toBe(shimmerPosition(0, 10));
	});

	test('the cycle covers the word, both falloffs and the pause', () => {
		expect(shimmerCycleLength(7)).toBe(7 + 2 * SHIMMER_FALLOFF + SHIMMER_PAUSE);
	});
});

describe('shimmerCharColor', () => {
	test('leaves a far character in the base colour', () => {
		expect(shimmerCharColor('#51cf66', 10, 0)).toBe('#51cf66');
	});

	test('brightens the peak character toward white', () => {
		const peak = shimmerCharColor('#000000', 0, 0);
		// 0 blended SHIMMER_PEAK of the way to white.
		expect(peak).toBe(mixHex('#000000', '#ffffff', SHIMMER_PEAK));
		expect(peak).not.toBe('#000000');
	});

	test('the peak is brighter than a character one falloff away', () => {
		const base = '#fd7e14';
		const peak = shimmerCharColor(base, 3, 3);
		const edge = shimmerCharColor(base, 3 + SHIMMER_FALLOFF, 3);
		expect(
			hexToRgb(peak).every((channel, i) => channel >= hexToRgb(base)[i]!),
		).toBe(true);
		expect(edge).toBe(base);
	});
});
