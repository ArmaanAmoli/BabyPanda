import {describe, expect, test} from 'bun:test';
import {
	findIncompleteTerminalColorResponse,
	findTerminalColorResponse,
} from './color';

describe('terminal color responses', () => {
	test('parses a 16-bit OSC background response', () => {
		const response = findTerminalColorResponse(
			'\x1b]11;rgb:f6f6/f8f8/fafa\x1b\\',
		);

		expect(response).not.toBeNull();
		expect(response?.kind).toBe('background');
		expect(response?.color).toEqual({r: 246, g: 248, b: 250});
	});

	test('parses an 8-bit OSC foreground response', () => {
		const response = findTerminalColorResponse('\x1b]10;rgb:18/34/56\x07');

		expect(response?.kind).toBe('foreground');
		expect(response?.color).toEqual({r: 24, g: 52, b: 86});
	});

	test('finds a response after ordinary input', () => {
		const response = findTerminalColorResponse(
			`abc\x1b]11;rgb:0000/0000/0000\x07`,
		);

		expect(response?.index).toBe(3);
		expect(response?.color).toEqual({r: 0, g: 0, b: 0});
	});

	test('waits for the terminator of a split response', () => {
		const buffer = '\x1b]11;rgb:f6f8/fafa';

		expect(findTerminalColorResponse(buffer)).toBeNull();
		expect(findIncompleteTerminalColorResponse(buffer)).toBe(0);
	});

	for (const prefix of ['\x1b]10;', '\x1b]11;']) {
		test(`recognizes a response split inside the ${JSON.stringify(prefix)} prefix`, () => {
			for (let splitIndex = 1; splitIndex < prefix.length; splitIndex++) {
				const buffer = `abc${prefix.slice(0, splitIndex)}`;

				expect(findTerminalColorResponse(buffer)).toBeNull();
				expect(findIncompleteTerminalColorResponse(buffer)).toBe(3);
			}
		});
	}
});
