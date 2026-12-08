import {Marked} from 'marked';
import {markedTerminal} from 'marked-terminal';
import {styleText} from 'node:util';

/**
 * Markdown → ANSI for the Ink chat UI, built on marked + marked-terminal.
 *
 * Theme choices keep the UI minimal and adaptive to the user's terminal
 * theme: everything structural uses the terminal's default foreground or
 * the 16 named ANSI colors (which terminal themes remap), never fixed
 * 256-color cube entries.
 *
 * - Headings and list markers: bold default foreground (no hue).
 * - Inline code: cyan, a named ANSI color each terminal theme remaps.
 * - Fenced code blocks: no wrapper color; only the syntax highlighter
 *   colors JS/TS, everything else stays default foreground.
 * - Tables: bold default-fg header, dim border, no colored accents.
 * - No `#` heading prefixes, no `:emoji:` rewriting, no OSC 8 hyperlinks
 *   (links render as `text (url)`, matching the previous renderer).
 */

const bold = (text: string) => styleText('bold', text);
const inlineCode = (text: string) => styleText('cyan', text);
const dim = (text: string) => styleText('dim', text);

function createRenderer(width: number): Marked {
	return new Marked(
		markedTerminal({
			width,
			reflowText: true,
			showSectionPrefix: false,
			firstHeading: bold,
			heading: bold,
			codespan: inlineCode,
			code: (text: string) => text,
			hr: dim,
			emoji: false,
			hyperlinks: false,
			tableOptions: {style: {head: ['bold'], border: ['grey']}},
		}),
	);
}

// Streaming re-renders the whole message on every token, so caching the
// renderer per width avoids rebuilding the extension on every chunk.
let cached: {width: number; marked: Marked} | null = null;

function getRenderer(width: number): Marked {
	if (cached === null || cached.width !== width) {
		cached = {width, marked: createRenderer(width)};
	}
	return cached.marked;
}

export function renderMarkdownToAnsi(markdown: string, width: number): string {
	const safeWidth = Math.max(1, Math.floor(width));
	let rendered: string;
	try {
		rendered = getRenderer(safeWidth).parse(markdown, {async: false});
	} catch {
		// A malformed document must never crash the Ink render loop; fall
		// back to the raw source text.
		rendered = markdown;
	}

	// marked-terminal terminates every document with a blank line. The chat
	// renderer treats those trailing newlines as extra rows, so every message
	// (including a submitted user prompt) would otherwise end with a blank
	// line inside its box.
	return rendered.replace(/\n+$/, '');
}

// Backslash-escape every ASCII punctuation character so markdown reads the
// text literally. Backslashes before ASCII punctuation render as the
// punctuation itself, so the output looks exactly like the input.
const ASCII_PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g;
const escapeMarkdown = (text: string) =>
	text.replace(ASCII_PUNCTUATION, '\\$&');

/**
 * Render a single line of inline markdown (bold, code, links, …) with the
 * same theme as the block renderer. Used for tool-call rows and other
 * single-line UI strings.
 *
 * Always collapses newlines/tabs to single spaces so a caller that renders
 * into a fixed-height row can never break its layout. `literal: true`
 * escapes markdown instead of interpreting it — for text that happens to
 * contain markdown characters but is not prose (shell commands, glob
 * patterns, paths), where `**` must stay literal.
 */
export function renderInlineMarkdown(
	text: string,
	options: {literal?: boolean} = {},
): string {
	const oneLine = text.replace(/\s+/g, ' ').trim();
	if (oneLine.length === 0) return '';
	const source = options.literal ? escapeMarkdown(oneLine) : oneLine;
	try {
		// Width is irrelevant for inline parsing: it only affects block layout.
		return getRenderer(80).parseInline(source, {async: false});
	} catch {
		return oneLine;
	}
}
