import {describe, expect, test} from 'bun:test';
import {getFocusedMessageBackground} from './terminalTheme';

describe('focused message background', () => {
	test('uses a subtle light tint on a dark terminal background', () => {
		expect(getFocusedMessageBackground({r: 20, g: 20, b: 20}, null)).toBe(
			'#272727',
		);
	});

	test('uses a subtle dark tint on a light terminal background', () => {
		expect(getFocusedMessageBackground({r: 246, g: 248, b: 250}, null)).toBe(
			'#e2e4e6',
		);
	});

	test('infers the theme from the foreground when background is unavailable', () => {
		expect(getFocusedMessageBackground(null, {r: 36, g: 41, b: 47})).toBe(
			'#ebebeb',
		);
		expect(getFocusedMessageBackground(null, {r: 255, g: 255, b: 255})).toBe(
			'#141414',
		);
	});

	test('does not guess when the terminal reports no colors', () => {
		const previous = process.env['COLORFGBG'];
		delete process.env['COLORFGBG'];
		try {
			expect(getFocusedMessageBackground(null, null)).toBeUndefined();
		} finally {
			if (previous === undefined) {
				delete process.env['COLORFGBG'];
			} else {
				process.env['COLORFGBG'] = previous;
			}
		}
	});
});
