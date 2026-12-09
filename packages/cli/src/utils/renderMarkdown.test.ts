import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {Role} from '@baby-panda/types';
import {breakMessageIntoLines} from './breakIntoLines';
import {renderInlineMarkdown, renderMarkdownToAnsi} from './renderMarkdown';

const ESC = String.fromCharCode(27);
const ANSI_PATTERN = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');
const stripAnsi = (value: string) => value.replace(ANSI_PATTERN, '');

const hadForceColor = process.env.FORCE_COLOR;
const hadNoColor = process.env.NO_COLOR;

beforeEach(() => {
	process.env.FORCE_COLOR = '3';
	delete process.env.NO_COLOR;
});

afterEach(() => {
	if (hadForceColor === undefined) delete process.env.FORCE_COLOR;
	else process.env.FORCE_COLOR = hadForceColor;
	if (hadNoColor === undefined) delete process.env.NO_COLOR;
	else process.env.NO_COLOR = hadNoColor;
});

describe('renderMarkdownToAnsi', () => {
	test('headings are bold with no color of their own', () => {
		const out = renderMarkdownToAnsi('# Title', 60);
		expect(out).toContain('\u001b[1mTitle\u001b[22m');
		// no hue codes around the heading text
		expect(out).not.toMatch(new RegExp(`${ESC}\\[3[0-9]mTitle`));
	});

	test('does not print the markdown heading prefix', () => {
		const out = stripAnsi(renderMarkdownToAnsi('## Section', 60));
		expect(out).toContain('Section');
		expect(out).not.toContain('##');
	});

	test('inline code uses a named ANSI color (theme-adaptive)', () => {
		const out = renderMarkdownToAnsi('use `npm test` now', 60);
		expect(out).toContain('\u001b[36mnpm test\u001b[39m');
	});

	test('list markers render without a color', () => {
		const out = renderMarkdownToAnsi('- one\n- two\n\n1. first\n2. second', 60);
		const plain = stripAnsi(out);
		expect(plain).toContain('* one');
		expect(plain).toContain('* two');
		expect(plain).toContain('1. first');
		expect(plain).toContain('2. second');
		// no cyan (the old Bun renderer painted markers cyan) and no
		// 256-color cube entries anywhere
		expect(out).not.toContain('\u001b[36m*');
		expect(out).not.toContain('\u001b[38;5;');
		expect(out).not.toContain('\u001b[48;5;');
	});

	test('wraps to the requested width', () => {
		const words = Array.from({length: 40}, (_, index) => `word${index}`).join(
			' ',
		);
		const out = renderMarkdownToAnsi(words, 24);
		for (const line of stripAnsi(out).split('\n')) {
			expect(line.length).toBeLessThanOrEqual(24);
		}
	});

	test('does not add trailing blank lines', () => {
		expect(stripAnsi(renderMarkdownToAnsi('hello', 60))).toBe('hello');
		expect(stripAnsi(renderMarkdownToAnsi('hello\n\nworld', 60))).toBe(
			'hello\n\nworld',
		);
	});
});

describe('renderInlineMarkdown', () => {
	test('renders inline code and bold with theme colors', () => {
		expect(renderInlineMarkdown('run `bun test` now')).toBe(
			'run \u001b[36mbun test\u001b[39m now',
		);
		expect(renderInlineMarkdown('a **b** c')).toBe('a \u001b[1mb\u001b[22m c');
	});

	test('collapses newlines and tabs into a single line', () => {
		expect(renderInlineMarkdown('one\ntwo\t\tthree')).toBe('one two three');
	});

	test('literal mode keeps markdown characters verbatim', () => {
		expect(
			renderInlineMarkdown('rm -rf ./**/node_modules/**', {literal: true}),
		).toBe('rm -rf ./**/node_modules/**');
		expect(renderInlineMarkdown('echo `date`', {literal: true})).toBe(
			'echo `date`',
		);
	});

	test('literal mode still handles empty input', () => {
		expect(renderInlineMarkdown('   ')).toBe('');
	});
});

describe('breakMessageIntoLines with rendered markdown', () => {
	test('a user message has no trailing blank row', () => {
		const lines = breakMessageIntoLines(
			{
				role: Role.user,
				content: 'continue',
				createdAt: null,
			},
			80,
		);

		expect(lines).toHaveLength(1);
		expect(stripAnsi(lines[0]!.content)).toBe('continue');
	});

	test('produces lines that fit the width and preserves heading styling', () => {
		const message = {
			role: Role.assistant,
			content: '# Head\n\nsome **bold** text and `code`',
			createdAt: null,
		};
		const lines = breakMessageIntoLines(message, 40);
		const joined = lines.map(line => line.content).join('\n');
		expect(stripAnsi(joined)).toContain('Head');
		expect(joined).toContain('\u001b[1m');
		for (const line of lines) {
			expect(line.lineLength).toBeLessThanOrEqual(40);
		}
	});
});
