import {describe, expect, test} from 'bun:test';
import {chunkByWidth, visibleWidth, wrapCodeLine} from './ansi';

const ESC = '\u001B';

describe('visibleWidth', () => {
	test('escape sequences cost nothing', () => {
		expect(visibleWidth(`${ESC}[1m${ESC}[38;2;1;2;3mhi${ESC}[0m`)).toBe(2);
	});

	test('plain text is its own length', () => {
		expect(visibleWidth('hello')).toBe(5);
	});

	test('a wide character counts as two columns', () => {
		expect(visibleWidth('中文')).toBe(4);
	});

	test('an emoji counts as two columns', () => {
		expect(visibleWidth('\u{1F600}')).toBe(2);
	});
});

describe('chunkByWidth', () => {
	test('a short string is one chunk', () => {
		expect(chunkByWidth('hello', 10)).toEqual(['hello']);
	});

	test('a long string is split at the width', () => {
		expect(chunkByWidth('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
	});

	test('escape sequences are carried onto the chunk that needs them', () => {
		const chunks = chunkByWidth(`${ESC}[1mabcdefghij${ESC}[0m`, 4);
		expect(chunks).toEqual([`${ESC}[1mabcd`, `efgh`, `ij${ESC}[0m`]);
	});

	test('a chunk never exceeds the width', () => {
		for (const width of [1, 2, 3, 7, 20]) {
			for (const chunk of chunkByWidth('x'.repeat(50), width)) {
				expect(visibleWidth(chunk)).toBeLessThanOrEqual(width);
			}
		}
	});

	test('an empty string still yields one chunk', () => {
		expect(chunkByWidth('', 10)).toEqual(['']);
	});
});

describe('wrapCodeLine', () => {
	test('a line that fits is returned whole', () => {
		expect(wrapCodeLine('const x = 1;', 40)).toEqual(['const x = 1;']);
	});

	test('a break lands at the last space that fits, not inside a token', () => {
		expect(wrapCodeLine('as Token,', 5)).toEqual(['as ', 'Token', ',']);
	});

	test('leading indentation is not a place to break', () => {
		const chunks = wrapCodeLine('        const x = 1;', 12);
		expect(chunks[0]).not.toBe('        ');
		expect(chunks.join('')).toBe('        const x = 1;');
	});

	test('a line with no space falls back to the exact split', () => {
		expect(wrapCodeLine('x'.repeat(25), 10)).toEqual([
			'xxxxxxxxxx',
			'xxxxxxxxxx',
			'xxxxx',
		]);
	});

	test('every character survives', () => {
		const source = 'const inline = block.tokens ?? [{type: text}];';
		expect(wrapCodeLine(source, 12).join('')).toBe(source);
	});

	test('escape sequences are preserved across the break', () => {
		const styled = `${ESC}[1mconst x = 1;${ESC}[0m`;
		expect(wrapCodeLine(styled, 8).join('')).toBe(styled);
	});

	test('no chunk exceeds the width', () => {
		for (const chunk of wrapCodeLine(
			'const inline = block.tokens ?? [];',
			10,
		)) {
			expect(visibleWidth(chunk)).toBeLessThanOrEqual(10);
		}
	});
});
