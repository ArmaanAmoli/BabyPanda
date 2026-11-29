/* eslint-disable no-control-regex -- these assertions are about the
   escape sequences the renderer emits, so the patterns name them. */
import {describe, expect, test} from 'bun:test';
import {highlightCode, normalizeLanguage} from './highlight';
import {resolveMarkdownTheme} from './theme';

const theme = resolveMarkdownTheme({
	env: {TERM: 'xterm-256color', COLORTERM: 'truecolor'},
	isTTY: true,
	colors: {
		background: {r: 0x14, g: 0x16, b: 0x1a},
		foreground: {r: 0xd4, g: 0xd8, b: 0xdd},
	},
});

/** The visible text of a highlighted line, with the escapes removed. */
function plain(line: string): string {
	return line.replace(/\u001B\[[0-9;]*m/g, '');
}

/** The token classes a line opens, in order. */
function classes(line: string): string[] {
	const codes = [...line.matchAll(/\u001B\[38;2;(\d+);(\d+);(\d+)m/g)].map(
		match => [match[1], match[2], match[3]].map(Number).join(','),
	);
	return codes;
}

describe('normalizeLanguage', () => {
	test('the aliases an agent writes all resolve', () => {
		for (const alias of [
			'ts',
			'tsx',
			'typescript',
			'js',
			'jsx',
			'javascript',
		]) {
			expect(normalizeLanguage(alias)).toBe('ts');
		}
		expect(normalizeLanguage('bash')).toBe('shell');
		expect(normalizeLanguage('py')).toBe('python');
		expect(normalizeLanguage('yml')).toBe('yaml');
		expect(normalizeLanguage('patch')).toBe('diff');
	});

	test('the label is matched case-insensitively', () => {
		expect(normalizeLanguage('TypeScript')).toBe('ts');
	});

	test('an unknown language is not highlighted', () => {
		expect(normalizeLanguage('rust')).toBeNull();
		expect(normalizeLanguage(undefined)).toBeNull();
	});
});

describe('highlightCode', () => {
	test('an unknown language comes back untouched', () => {
		expect(highlightCode('fn main() {}', 'rust', theme)).toEqual([
			'fn main() {}',
		]);
	});

	test('a keyword, a string and a comment are told apart', () => {
		const [line] = highlightCode('const x = "hi"; // note', 'ts', theme);
		expect(plain(line!)).toBe('const x = "hi"; // note');
		// A comment runs to the end of the line, so the `1` in `note 1` would
		// be part of it rather than a number of its own.
		expect(classes(line!)).toHaveLength(3);
	});

	test('a number is told apart from the code around it', () => {
		const [line] = highlightCode('const n = 42;', 'ts', theme);
		expect(classes(line!)).toHaveLength(2);
	});

	test('a call is a function and a property access is a property', () => {
		const [line] = highlightCode('greet(name)', 'ts', theme);
		expect(classes(line!)).toHaveLength(1);
		const [member] = highlightCode('obj.name', 'ts', theme);
		expect(classes(member!)).toHaveLength(1);
	});

	test('a diff line is coloured by its prefix', () => {
		const lines = highlightCode('+added\n-removed\n context', 'diff', theme);
		expect(classes(lines[0]!)).toHaveLength(1);
		expect(classes(lines[1]!)).toHaveLength(1);
		expect(classes(lines[2]!)).toHaveLength(0);
	});

	test('a tag and an attribute are told apart in markup', () => {
		const [line] = highlightCode('<a href="x">hi</a>', 'html', theme);
		expect(plain(line!)).toBe('<a href="x">hi</a>');
		expect(classes(line!).length).toBeGreaterThanOrEqual(3);
	});

	test('the source text survives highlighting unchanged', () => {
		const code = 'const x = 1;\nfunction f() { return x; }\n';
		const lines = highlightCode(code, 'ts', theme);
		expect(lines.map(plain).join('\n')).toBe(code.trimEnd());
	});

	test('a trailing newline does not add an empty row', () => {
		expect(highlightCode('a\n', 'ts', theme)).toHaveLength(1);
	});

	test('a blank line inside the code is kept', () => {
		expect(highlightCode('a\n\nb', 'ts', theme)).toHaveLength(3);
	});

	test('the plain theme highlights nothing', () => {
		const plainTheme = resolveMarkdownTheme({env: {TERM: 'dumb'}, isTTY: true});
		const [line] = highlightCode('const x = 1;', 'ts', plainTheme);
		expect(line).toBe('const x = 1;');
	});
});
