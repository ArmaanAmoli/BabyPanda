/**
 * Markdown to ANSI, in the terminal's own vocabulary.
 *
 * The renderer walks `marked`'s token tree itself rather than going through
 * marked's HTML renderer, because the output is not HTML: it is a list of
 * terminal rows, each already wrapped to the width it was given. That is what
 * lets a code block be a continuous band, a chip be a padded surface, and a
 * table be a grid that wraps instead of being cut off.
 *
 * Nothing here emits a fixed hue. Prose is drawn in the terminal's own
 * foreground with SGR attributes; the only colours come from the theme, which
 * derived them from the terminal.
 */

import {marked} from 'marked';
import type {Token, Tokens} from 'marked';
import wcwidth from 'ts-wcwidth';
import type {MarkdownAttribute, MarkdownTheme, SurfaceKind} from './theme';
import {highlightCode} from './highlight';
import {visibleWidth, wrapCodeLine} from './ansi';

export interface RenderMarkdownOptions {
	/** Columns available for content, excluding any glyph the caller draws. */
	readonly width: number;
	readonly theme: MarkdownTheme;
	/** Dim the whole block; reasoning reads as background, not as content. */
	readonly dim?: boolean;
}

/** A run of text carrying one style. */
interface Span {
	readonly text: string;
	readonly attrs: readonly MarkdownAttribute[];
	readonly surface: SurfaceKind | null;
	/** A hard line break, which wrapping must honour rather than fill. */
	readonly hardBreak?: boolean;
}

/**
 * Columns a tab advances to.
 *
 * A terminal moves a tab to the next multiple of eight, which would let one
 * indented line eat a fifth of a narrow box, so code is expanded to a tighter
 * stop instead. The stop is the one this project formats its own code at
 * (`.prettierrc` sets `tabWidth: 2`), so what the transcript shows is what the
 * editor shows.
 *
 * `wcwidth` reports a tab as zero columns, so anything that measures a string
 * has to see spaces rather than tabs: with the tab left in, the width maths
 * undercounts by eight columns per tab and the band runs off the edge.
 */
const TAB_WIDTH = 2;

/** Expands tabs to spaces at tab stops, relative to `startColumn`. */
function expandTabs(text: string, startColumn: number): string {
	if (!text.includes('\t')) return text;

	let out = '';
	let column = startColumn;
	for (const character of text) {
		if (character === '\t') {
			const stops = TAB_WIDTH - (column % TAB_WIDTH);
			out += ' '.repeat(stops);
			column += stops;
			continue;
		}
		out += character;
		column += Math.max(0, wcwidth(character));
	}
	return out;
}

/** One character of a span, with the style it inherits. */
interface Atom {
	readonly ch: string;
	readonly width: number;
	readonly attrs: readonly MarkdownAttribute[];
	readonly surface: SurfaceKind | null;
	readonly hardBreak: boolean;
}

/** Renders markdown to terminal rows, each at most `width` columns wide. */
export function renderMarkdown(
	source: string,
	options: RenderMarkdownOptions,
): string[] {
	const width = Math.max(1, options.width);
	const theme = options.theme;
	const dim = options.dim === true;
	const baseAttrs: MarkdownAttribute[] = dim ? ['dim'] : [];

	const rows: string[] = [];

	// -----------------------------------------------------------------------
	// Inline
	// -----------------------------------------------------------------------

	/**
	 * Normalises inline text. A newline inside a paragraph is a soft break,
	 * which HTML renders as a space; emitting it raw would put a literal
	 * newline in the middle of a terminal row.
	 */
	function inlineText(text: string): string {
		return text.replace(/\r?\n/g, ' ');
	}

	function inlineSpans(
		tokens: readonly Token[] | undefined,
		attrs: readonly MarkdownAttribute[],
		surface: SurfaceKind | null,
	): Span[] {
		if (tokens == null) return [];
		const spans: Span[] = [];

		for (const token of tokens) {
			switch (token.type) {
				case 'text':
				case 'escape':
					spans.push({text: inlineText(token.text), attrs, surface});
					break;
				case 'strong':
					spans.push(...inlineSpans(token.tokens, [...attrs, 'bold'], surface));
					break;
				case 'em':
					spans.push(
						...inlineSpans(token.tokens, [...attrs, 'italic'], surface),
					);
					break;
				case 'del':
					spans.push(
						...inlineSpans(token.tokens, [...attrs, 'strike'], surface),
					);
					break;
				case 'codespan': {
					// One space of padding each side is what makes a chip read
					// as an object rather than as coloured text. Content that
					// already carries whitespace keeps it instead of doubling.
					const text = token.text.replace(/\n/g, ' ');
					const lead = /^\s/.test(text) ? '' : ' ';
					const trail = /\s$/.test(text) ? '' : ' ';
					spans.push({
						text: `${lead}${text}${trail}`,
						attrs,
						surface: 'chip',
					});
					break;
				}
				case 'link': {
					const label = inlineSpans(
						token.tokens,
						[...attrs, 'underline'],
						surface,
					);
					spans.push(...label);
					const href = token.href ?? '';
					const labelText = plainText(token.tokens);
					if (href !== '' && href !== labelText) {
						spans.push({
							text: ` (${href})`,
							attrs: [...attrs, 'dim'],
							surface,
						});
					}
					break;
				}
				case 'image':
					spans.push({
						text: token.text === '' ? 'image' : token.text,
						attrs: [...attrs, 'dim'],
						surface,
					});
					break;
				case 'br':
					spans.push({text: '', attrs, surface, hardBreak: true});
					break;
				case 'html':
				case 'tag':
					spans.push({text: inlineText(stripTags(token.text)), attrs, surface});
					break;
				default:
					if ('text' in token && typeof token.text === 'string') {
						spans.push({text: inlineText(token.text), attrs, surface});
					}
					break;
			}
		}

		return spans;
	}

	function plainText(tokens: readonly Token[] | undefined): string {
		if (tokens == null) return '';
		return tokens
			.map(token =>
				'tokens' in token && token.tokens != null
					? plainText(token.tokens)
					: 'text' in token && typeof token.text === 'string'
						? token.text
						: '',
			)
			.join('');
	}

	// -----------------------------------------------------------------------
	// Wrapping
	// -----------------------------------------------------------------------

	function atomsFromSpans(spans: readonly Span[], indent: number): Atom[] {
		const atoms: Atom[] = [];
		let column = indent;

		for (const span of spans) {
			if (span.hardBreak === true) {
				atoms.push({
					ch: '',
					width: 0,
					attrs: span.attrs,
					surface: span.surface,
					hardBreak: true,
				});
				continue;
			}
			for (const ch of Array.from(expandTabs(span.text, column))) {
				column += Math.max(0, wcwidth(ch));
				atoms.push({
					ch,
					width: Math.max(0, wcwidth(ch)),
					attrs: span.attrs,
					surface: span.surface,
					hardBreak: false,
				});
			}
		}

		return atoms;
	}

	function styleKey(
		attrs: readonly MarkdownAttribute[],
		surface: SurfaceKind | null,
	) {
		if (attrs.length === 0 && surface == null) return '';
		return `${[...attrs].sort().join(',')}|${surface ?? ''}`;
	}

	function renderAtoms(atoms: readonly Atom[], indent: number): string {
		let out = ' '.repeat(indent);
		let openKey = '';

		for (const atom of atoms) {
			const key = styleKey(atom.attrs, atom.surface);
			if (key !== openKey) {
				if (openKey !== '') out += theme.reset;
				out += openingFor(atom.attrs, atom.surface);
				openKey = key;
			}
			out += atom.ch;
		}

		if (openKey !== '') out += theme.reset;
		return out;
	}

	function openingFor(
		attrs: readonly MarkdownAttribute[],
		surface: SurfaceKind | null,
	): string {
		let out = '';
		for (const attr of attrs) out += theme.attributes[attr];
		if (surface != null) out += theme.surface(surface);
		return out;
	}

	/**
	 * Wraps styled text into rows at word boundaries.
	 *
	 * A line breaks at the last space that fits, never inside a word: splitting
	 * "Paragraph" into "Paragrap" and "h" is the difference between a
	 * transcript that reads and one that looks broken. A word wider than a
	 * whole line is the one exception, and even then every character survives.
	 *
	 * `available` overrides the block width, which a table cell needs because
	 * its column is narrower than the terminal.
	 */
	function wrapSpans(
		spans: readonly Span[],
		indent: number,
		availableOverride?: number,
	): string[] {
		const available = Math.max(1, (availableOverride ?? width) - indent);
		const atoms = atomsFromSpans(spans, indent);

		// Group the atoms into words and the whitespace between them, so the
		// break decision is made per word rather than per character.
		interface Chunk {
			readonly atoms: Atom[];
			width: number;
			readonly whitespace: boolean;
			readonly hardBreak: boolean;
		}
		const chunks: Chunk[] = [];
		for (const atom of atoms) {
			const whitespace = !atom.hardBreak && /\s/.test(atom.ch);
			const previous = chunks[chunks.length - 1];
			if (
				previous != null &&
				!atom.hardBreak &&
				!previous.hardBreak &&
				previous.whitespace === whitespace
			) {
				previous.atoms.push(atom);
				previous.width += atom.width;
				continue;
			}
			chunks.push({
				atoms: [atom],
				width: atom.width,
				whitespace,
				hardBreak: atom.hardBreak,
			});
		}

		const lines: Atom[][] = [];
		let line: Atom[] = [];
		let used = 0;

		const flush = () => {
			// Whitespace at a break is dropped, so no row starts or ends with a
			// space that was only ever a place to break.
			while (line.length > 0 && /\s/.test(line[line.length - 1]!.ch))
				line.pop();
			lines.push(line);
			line = [];
			used = 0;
		};

		for (const chunk of chunks) {
			if (chunk.hardBreak) {
				flush();
				continue;
			}

			if (chunk.whitespace) {
				// A space never opens a line, and one that no longer fits is
				// simply the break itself.
				if (line.length === 0) continue;
				if (used + chunk.width > available) {
					flush();
					continue;
				}
				line.push(...chunk.atoms);
				used += chunk.width;
				continue;
			}

			if (used + chunk.width <= available) {
				line.push(...chunk.atoms);
				used += chunk.width;
				continue;
			}

			if (line.length > 0) flush();

			// The word did not fit, so it starts the next line — and if it is
			// wider than a whole line it is broken across as many as it needs.
			let pending = chunk.atoms;
			while (pending.length > 0) {
				let taken = 0;
				let takenWidth = 0;
				while (
					taken < pending.length &&
					takenWidth + pending[taken]!.width <= available
				) {
					takenWidth += pending[taken]!.width;
					taken += 1;
				}
				// A single character wider than the line still has to be drawn.
				if (taken === 0) {
					taken = 1;
					takenWidth = pending[0]!.width;
				}
				line.push(...pending.slice(0, taken));
				used += takenWidth;
				pending = pending.slice(taken);
				if (pending.length > 0) flush();
			}
		}

		if (line.length > 0) flush();
		// An empty block still owes the caller one row, so a blank paragraph
		// keeps its place in the transcript instead of vanishing.
		if (lines.length === 0) lines.push([]);

		return lines.map(atomsInLine => renderAtoms(atomsInLine, indent));
	}

	// -----------------------------------------------------------------------
	// Blocks
	// -----------------------------------------------------------------------

	function renderBlocks(
		out: string[],
		tokens: readonly Token[] | undefined,
		indent: number,
		blankBetween: boolean,
	) {
		if (tokens == null) return;
		let first = true;
		for (const token of tokens) {
			if (token.type === 'space') continue;
			if (!first && blankBetween) out.push('');
			first = false;
			renderBlock(out, token, indent);
		}
	}

	function renderBlock(out: string[], token: Token, indent: number) {
		switch (token.type) {
			// A list item's body arrives as a bare `text` token whose inline
			// content is nested, so it renders exactly like a paragraph.
			case 'heading':
			case 'paragraph':
			case 'text':
			case 'escape': {
				const attrs: MarkdownAttribute[] =
					token.type === 'heading' ? [...baseAttrs, 'bold'] : baseAttrs;
				// `escape` carries its content as text; the others nest it.
				const block = token as {tokens?: Token[]; text?: string};
				const inline = block.tokens ?? [
					{
						type: 'text',
						text: block.text ?? '',
						raw: block.text ?? '',
					} as Token,
				];
				for (const row of wrapSpans(inlineSpans(inline, attrs, null), indent)) {
					out.push(row);
				}
				break;
			}

			case 'code':
				renderCodeBlock(out, token.text, token.lang, indent);
				break;

			case 'blockquote': {
				// The gutter *is* the first two columns of the indent, so the
				// quoted text keeps the width it was wrapped at instead of
				// being pushed two columns past the edge.
				const inner: string[] = [];
				renderBlocks(inner, token.tokens, indent + 2, true);
				const gutter = `${theme.attributes.dim}\u2502${theme.reset} `;
				for (const row of inner) out.push(`${gutter}${row.slice(2)}`);
				break;
			}

			case 'list':
				renderList(out, token as Tokens.List, indent);
				break;

			case 'table':
				renderTable(out, token as Tokens.Table, indent);
				break;

			case 'hr':
				out.push(
					`${' '.repeat(indent)}${theme.attributes.dim}${'\u2500'.repeat(
						Math.max(1, width - indent),
					)}${theme.reset}`,
				);
				break;

			case 'html':
				for (const row of wrapSpans(
					[
						{
							text: inlineText(stripTags(token.text)),
							attrs: baseAttrs,
							surface: null,
						},
					],
					indent,
				)) {
					out.push(row);
				}
				break;

			default:
				break;
		}
	}

	function renderCodeBlock(
		out: string[],
		code: string,
		lang: string | undefined,
		indent: number,
	) {
		const inner = Math.max(1, width - indent - 2);
		const lines = highlightCode(code, lang, theme);
		const surface = theme.surface('band');

		if (surface === '') {
			// No tinted background available: a dim gutter carries the shape of
			// the block instead of a band.
			if (lang != null && lang !== '') {
				out.push(
					`${' '.repeat(indent)}${theme.attributes.dim}${lang}${theme.reset}`,
				);
			}
			for (const line of lines) {
				for (const chunk of wrapCodeLine(
					expandTabs(line, indent + 2),
					Math.max(1, width - indent - 2),
				)) {
					out.push(
						`${' '.repeat(indent)}${theme.attributes.dim}\u2502${theme.reset} ${chunk}`,
					);
				}
			}
			return;
		}

		const bandRow = (content: string) =>
			`${' '.repeat(indent)}${surface} ${content}${' '.repeat(
				Math.max(0, inner - visibleWidth(content)),
			)} ${theme.reset}`;

		if (lang != null && lang !== '') {
			out.push(
				bandRow(`${theme.attributes.dim}${lang}${theme.resetForeground}`),
			);
		}
		// The band's content starts one column in from its own left edge, so
		// the tab stops are counted from there.
		for (const line of lines) {
			for (const chunk of wrapCodeLine(expandTabs(line, indent + 1), inner)) {
				out.push(bandRow(chunk));
			}
		}
	}

	function renderList(out: string[], token: Tokens.List, indent: number) {
		const items = token.items;
		const ordered = token.ordered === true;
		const start = Number(token.start ?? 1) || 1;

		const markers = items.map((item, index) => {
			if (item.task === true) {
				return item.checked === true ? '\u2612' : '\u2610';
			}
			return ordered ? `${start + index}.` : '\u2022';
		});
		const markerWidth = Math.max(
			...markers.map(marker => visibleWidth(marker)),
		);
		const contentIndent = indent + markerWidth + 1;

		for (const [index, item] of items.entries()) {
			const inner: string[] = [];
			renderBlocks(inner, item.tokens, contentIndent, token.loose === true);
			const marker = markers[index]!;
			const pad = ' '.repeat(markerWidth - visibleWidth(marker));

			if (inner.length === 0) {
				out.push(`${' '.repeat(indent)}${marker}`);
				continue;
			}
			// The marker replaces the item's own indent on the first row, so the
			// content starts under the marker rather than under both.
			out.push(
				`${' '.repeat(indent)}${marker}${pad} ${inner[0]!.slice(contentIndent)}`,
			);
			for (const row of inner.slice(1)) {
				out.push(row);
			}
		}
	}

	function renderTable(out: string[], token: Tokens.Table, indent: number) {
		const header = token.header;
		const columnCount = header.length;
		if (columnCount === 0) return;

		const natural = header.map((_, column) => {
			let widest = visibleWidth(plainText(header[column]!.tokens ?? []));
			for (const row of token.rows) {
				const cell = row[column];
				if (cell != null) {
					widest = Math.max(widest, visibleWidth(plainText(cell.tokens ?? [])));
				}
			}
			return Math.max(1, widest);
		});

		// The grid costs two edges, one separator per boundary, and one space
		// of padding on each side of every cell.
		const chrome = 3 * columnCount + 1;
		const available = Math.max(columnCount, width - indent - chrome);
		const widths = fitColumns(natural, available);

		// Cells are wrapped only once the columns are known: a column narrower
		// than the terminal is the whole point of fitting them first.
		const cellRows = (cells: readonly Tokens.TableCell[]): string[][] =>
			cells.map((cell, column) =>
				wrapSpans(
					inlineSpans(cell.tokens ?? [], baseAttrs, null),
					0,
					widths[column] ?? 1,
				),
			);

		const headerRows = cellRows(header);
		const bodyRows = token.rows.map(row => cellRows(row));

		const align = token.align;
		const border = (left: string, middle: string, right: string) =>
			`${' '.repeat(indent)}${theme.attributes.dim}${left}${widths
				.map(column => '\u2500'.repeat(column + 2))
				.join(middle)}${right}${theme.reset}`;

		const edge = `${theme.attributes.dim}\u2502${theme.reset}`;
		const renderRow = (cells: string[][], bold: boolean) => {
			const height = Math.max(1, ...cells.map(cell => cell.length));
			for (let row = 0; row < height; row += 1) {
				const parts = cells.map((cell, column) => {
					const text = cell[row] ?? '';
					const padded = padCell(text, widths[column]!, align[column]);
					if (!bold) return padded;
					// The padding stays outside the bold, so the grid keeps its
					// even columns whatever the header says.
					const gap = padded.length - visibleWidth(padded);
					return `${theme.attributes.bold}${padded.slice(0, padded.length - gap)}${theme.reset}${' '.repeat(gap)}`;
				});
				out.push(`${' '.repeat(indent)}${edge}${parts.join(edge)}${edge}`);
			}
		};

		renderRow(headerRows, true);
		out.push(border('\u251c', '\u253c', '\u2524'));
		for (const row of bodyRows) renderRow(row, false);
	}

	/** Shrinks the widest columns until the grid fits the width it was given. */
	function fitColumns(natural: readonly number[], available: number): number[] {
		const widths = [...natural];
		// A column narrower than this stops being worth reading, but a table
		// that cannot fit still must not run past the edge of the terminal.
		const minimum = 2;
		let total = widths.reduce((sum, value) => sum + value, 0);

		while (total > available) {
			let widest = 0;
			for (const [index, value] of widths.entries()) {
				if (value > widths[widest]!) widest = index;
			}
			if (widths[widest]! <= minimum) break;
			widths[widest]! -= 1;
			total -= 1;
		}

		return widths;
	}

	function padCell(
		text: string,
		columnWidth: number,
		align: string | null,
	): string {
		const padding = Math.max(0, columnWidth - visibleWidth(text));
		if (align === 'right') return ` ${' '.repeat(padding)}${text} `;
		if (align === 'center') {
			const left = Math.floor(padding / 2);
			return ` ${' '.repeat(left)}${text}${' '.repeat(padding - left)} `;
		}
		return ` ${text}${' '.repeat(padding)} `;
	}

	// -----------------------------------------------------------------------
	// Entry
	// -----------------------------------------------------------------------

	const tokens = marked.lexer(source, {gfm: true});
	renderBlocks(rows, tokens, 0, true);
	if (rows.length === 0) rows.push('');
	return rows;
}

/** Drops tags and undoes the entities an agent is likely to emit. */
const DECODED_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	'#39': "'",
	nbsp: ' ',
};

function stripTags(html: string): string {
	return (
		html
			.replace(/<[^>]*>/g, '')
			// One pass, so an escaped tag decodes to its character and not again.
			.replace(
				/&([a-z]+|#39);/g,
				(match, name: string) => DECODED_ENTITIES[name] ?? match,
			)
	);
}
