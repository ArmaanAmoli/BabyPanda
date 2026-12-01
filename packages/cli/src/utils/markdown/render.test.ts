/* eslint-disable no-control-regex -- these assertions are about the
   escape sequences the renderer emits, so the patterns name them. */
import {describe, expect, test} from 'bun:test';
import {renderMarkdown} from './render';
import {visibleWidth} from './ansi';
import {resolveMarkdownTheme, type Rgb} from './theme';

const ESC = '\u001B';

const DARK: Rgb = {r: 0x14, g: 0x16, b: 0x1a};

function theme(overrides: Parameters<typeof resolveMarkdownTheme>[0] = {}) {
	return resolveMarkdownTheme({
		env: {TERM: 'xterm-256color', COLORTERM: 'truecolor'},
		isTTY: true,
		colors: {background: DARK, foreground: {r: 0xd4, g: 0xd8, b: 0xdd}},
		...overrides,
	});
}

function render(source: string, width = 60, options = {}) {
	return renderMarkdown(source, {width, theme: theme(options), ...options});
}

/** The visible text of a row, with the escapes removed. */
function plain(rows: readonly string[]): string[] {
	return rows.map(row => row.replace(/\u001B\[[0-9;]*m/g, ''));
}

/** Any escape that sets an explicit text colour. */
const TEXT_HUE = /\u001B\[(?:38;2|38;5|3[0-7]|9[0-7])m/;

const SAMPLE = `# Heading

A paragraph with **bold**, *italic*, ~~strike~~, \`chip\`, a [link](https://example.com/a/very/long/url), and an unbreakable aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.

- one
- two
  - nested

1. first
2. second

- [ ] todo
- [x] done

> quoted
> text

\`\`\`ts
const x: number = 1;
function greet(name: string) {
	// a comment
	return \`hi \${name}\`;
}
\`\`\`

| a | b |
|---|---|
| 1 | 2 |

---

<div>html & entities</div>
`;

describe('renderMarkdown', () => {
	test('no row ever runs past the width it was given', () => {
		for (let width = 20; width <= 120; width += 1) {
			for (const [index, row] of render(SAMPLE, width).entries()) {
				const measured = visibleWidth(row);
				expect(
					measured,
					`width ${width} row ${index}: ${JSON.stringify(row)}`,
				).toBeLessThanOrEqual(width);
			}
		}
	});

	test('prose apart from inline code never carries an explicit text colour', () => {
		const rows = render(
			'# Title\n\nSome **bold** text and a [link](https://x.com).\n\n- a\n- b\n',
		);
		expect(rows.filter(row => TEXT_HUE.test(row))).toEqual([]);
	});

	test('a heading is bold and nothing else', () => {
		const [row] = render('# Title');
		expect(row).toBe(`${ESC}[1mTitle${ESC}[0m`);
	});

	test('a paragraph is drawn in the terminal foreground', () => {
		const [row] = render('plain words');
		expect(row).toBe('plain words');
	});

	test('inline code is a distinct colour with no background', () => {
		const [row] = render('use `npm run build` now');
		expect(row).toBe(`use ${ESC}[38;2;86;182;194mnpm run build${ESC}[0m now`);
	});

	test('inline code is not padded', () => {
		// CommonMark strips one space each side of the code span's content.
		expect(plain(render('a ` b ` c'))).toEqual(['a b c']);
	});

	test('a link is underlined and shows where it goes', () => {
		const [row] = render('[docs](https://example.com)');
		expect(row).toContain(`${ESC}[4m`);
		expect(plain([row!])[0]).toBe('docs (https://example.com)');
	});

	test('a link whose label is its url is not repeated', () => {
		const [row] = render('<https://example.com>');
		expect(plain([row!])[0]).toBe('https://example.com');
	});

	test('an image is its alt text, dimmed', () => {
		const [row] = render('![a diagram](https://x.com/i.png)');
		expect(plain([row!])[0]).toBe('a diagram');
		expect(row).toContain(`${ESC}[2m`);
	});

	test('raw html is stripped to its text', () => {
		const rows = render('<div>hello & goodbye</div>');
		expect(plain(rows).join('\n')).toBe('hello & goodbye');
	});

	test('a soft break inside a paragraph is a space', () => {
		const rows = render('one\ntwo');
		expect(plain(rows)).toEqual(['one two']);
	});

	test('blocks are separated by exactly one blank row', () => {
		const rows = render('one\n\ntwo');
		expect(rows).toHaveLength(3);
		expect(rows[1]).toBe('');
	});

	test('a list is tight, with no blank rows between items', () => {
		expect(render('- a\n- b\n- c')).toHaveLength(3);
	});

	test('an unordered marker is a bullet in the default foreground', () => {
		const [row] = render('- item');
		expect(plain([row!])[0]).toBe('\u2022 item');
	});

	test('an ordered list keeps its own numbers', () => {
		const rows = plain(render('3. three\n4. four'));
		expect(rows).toEqual(['3. three', '4. four']);
	});

	test('a task list shows its state', () => {
		expect(plain(render('- [ ] todo\n- [x] done'))).toEqual([
			'\u2610 todo',
			'\u2612 done',
		]);
	});

	test('a nested list indents under its parent', () => {
		const rows = plain(render('- a\n  - b'));
		expect(rows).toEqual(['\u2022 a', '  \u2022 b']);
	});

	test('a blockquote keeps a dim gutter and its own width', () => {
		const rows = render('> ' + 'x'.repeat(80));
		expect(rows).toHaveLength(2);
		expect(rows[0]).toContain(`${ESC}[2m\u2502${ESC}[0m`);
		for (const row of rows) expect(visibleWidth(row)).toBeLessThanOrEqual(60);
	});

	test('a rule is a dim line of the full width', () => {
		const [row] = render('---', 40);
		expect(row).toBe(`${ESC}[2m${'\u2500'.repeat(40)}${ESC}[0m`);
	});

	test('a code block is a dim gutter and a language label, with no background', () => {
		const rows = render('```ts\nconst x = 1;\n```', 40);
		expect(rows).toHaveLength(2);
		expect(rows[0]).toBe(`${ESC}[2mts${ESC}[0m`);
		expect(rows[1]).toContain(`${ESC}[2m\u2502${ESC}[0m`);
		expect(rows.join('')).not.toContain(`${ESC}[48;`);
	});

	test('a code block without a language has no label row', () => {
		expect(render('```\ncode\n```', 40)).toHaveLength(1);
	});

	test('a long code line wraps instead of being cut', () => {
		const rows = render('```\n' + 'x'.repeat(100) + '\n```', 30);
		expect(rows.length).toBeGreaterThan(3);
		// The gutter sits between the wrapped chunks, so the check is on the
		// characters rather than on the joined rows.
		expect(
			plain(rows)
				.join('')
				.replace(/[ \u2502]/g, ''),
		).toBe('x'.repeat(100));
	});

	test('an unknown language still gets a labelled block', () => {
		const rows = render('```rust\nfn main() {}\n```', 40);
		expect(plain(rows)[0]).toBe('rust');
		expect(rows[1]).toContain(`${ESC}[2m\u2502${ESC}[0m`);
		expect(rows.join('')).not.toContain(`${ESC}[48;`);
	});

	test('a table is a grid with a bold header', () => {
		const rows = render('| a | b |\n|---|---|\n| 1 | 2 |', 40);
		expect(plain(rows)[0]).toBe('\u2502 a \u2502 b \u2502');
		expect(rows[0]).toContain(`${ESC}[1m`);
		expect(plain(rows)[1]).toBe(
			'\u251c\u2500\u2500\u2500\u253c\u2500\u2500\u2500\u2524',
		);
	});

	test('a wide table wraps its cells rather than running off the edge', () => {
		const rows = render(
			'| a | b |\n|---|---|\n| ' + 'x'.repeat(60) + ' | y |',
			30,
		);
		for (const row of rows) expect(visibleWidth(row)).toBeLessThanOrEqual(30);
		// The cell is split across rows, so every character has to survive
		// rather than the run staying contiguous.
		const text = plain(rows).join('');
		expect(text.split('x').length - 1).toBe(60);
	});

	test('column alignment is honoured', () => {
		const rows = plain(render('| aaa | bbb |\n|:--|--:|\n| 1 | 2 |', 40));
		expect(rows[2]).toBe('\u2502 1   \u2502   2 \u2502');
	});

	test('the plain theme emits no escapes at all', () => {
		const rows = render(SAMPLE, 60, {
			env: {TERM: 'dumb'},
			colors: {background: null, foreground: null},
		});
		expect(rows.every(row => !row.includes(ESC))).toBe(true);
	});

	test('a light terminal gets its own surfaces', () => {
		const dark = render('`chip`', 40).join('');
		const light = render('`chip`', 40, {
			colors: {
				background: {r: 0xf5, g: 0xf5, b: 0xf5},
				foreground: {r: 0x1c, g: 0x1c, b: 0x1c},
			},
		}).join('');
		expect(dark).not.toBe(light);
	});

	test('dimming the whole block keeps its structure', () => {
		const rows = render('# Title\n\n- a', 40, {dim: true});
		expect(rows[0]).toContain(`${ESC}[2m`);
		expect(rows[0]).toContain(`${ESC}[1m`);
	});

	test('empty input is one empty row', () => {
		expect(render('')).toEqual(['']);
	});
});

describe('tabs', () => {
	test('a tab in code is expanded rather than emitted', () => {
		const rows = render('```\n\tconst x = 1;\n```', 40);
		expect(rows.join('')).not.toContain('\t');
		// The fence has no language, so the one row is the code itself.
		expect(plain(rows)[0]!.trimEnd()).toBe('\u2502   const x = 1;');
	});

	test('a tab stop is counted from the column the code starts at', () => {
		// Two tabs from the gutter's column advance to column four and six.
		expect(plain(render('```\n\t\tx\n```', 40))[0]!.trimEnd()).toBe(
			'\u2502     x',
		);
	});

	test('deeply indented code never runs past the width', () => {
		const rows = render('```\n' + '\t'.repeat(8) + 'const x = 1;\n```', 40);
		for (const row of rows) expect(visibleWidth(row)).toBeLessThanOrEqual(40);
	});

	test('a tab in prose is expanded too', () => {
		expect(plain(render('a\tb'))).toEqual(['a b']);
	});
});

describe('wrapping', () => {
	test('a word moves to the next line whole', () => {
		expect(plain(render('aaa bbb ccccccc ddd', 7))).toEqual([
			'aaa bbb',
			'ccccccc',
			'ddd',
		]);
	});

	test('a word wider than the line is broken, and loses nothing', () => {
		expect(plain(render('x'.repeat(25), 10))).toEqual([
			'xxxxxxxxxx',
			'xxxxxxxxxx',
			'xxxxx',
		]);
	});

	test('no prose row starts with the space that caused its break', () => {
		const rows = plain(
			render('The quick brown fox jumps over the lazy dog again and again', 20),
		);
		expect(rows).toEqual([
			'The quick brown fox',
			'jumps over the lazy',
			'dog again and again',
		]);
		for (const row of rows) {
			expect(row.startsWith(' ')).toBe(false);
			expect(row.endsWith(' ')).toBe(false);
		}
	});

	test('inline code is not padded, so wrapping does not double its spaces', () => {
		expect(plain(render('use `npm` now'))).toEqual(['use npm now']);
	});
});
