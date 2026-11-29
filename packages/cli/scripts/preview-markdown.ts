#!/usr/bin/env bun
/**
 * Renders a markdown fixture through the real transcript renderer.
 *
 * The unit tests prove the renderer's invariants; this proves it *looks* right.
 * It needs no server, no database and no API key, so the look can be checked in
 * a real terminal — dark, light, and one odd theme — without starting a
 * session.
 *
 *   bun scripts/preview-markdown.ts [file] [--width N] [--light] [--plain]
 *
 * With no file it renders a built-in fixture that exercises every element.
 */

import {readFileSync} from 'node:fs';
import {renderMarkdown} from '../src/utils/markdown/render';
import {
	probeTerminalColors,
	resolveMarkdownTheme,
} from '../src/utils/markdown/theme';

const FIXTURE = `# Terminal-native markdown

The transcript inherits your terminal instead of overriding it. Prose is drawn
in the terminal's own foreground with SGR attributes, and the few surfaces that
need a tint are mixed from the background colour the terminal reports.

## Inline

A paragraph with **bold**, *italic*, ~~strikethrough~~, an inline \`chip\`, a
[link](https://example.com/some/fairly/long/path), and an image
![a diagram](https://example.com/diagram.png).

## Lists

- unordered item
- another item
  - nested under it
  - and one more

1. ordered item
2. second item

- [ ] a task still to do
- [x] a task already done

## Quote

> A quoted passage, which keeps a dim gutter and its own width so a long line
> wraps instead of running off the edge of the terminal.

## Code

\`\`\`ts
import {renderMarkdown} from './render';

/**
 * Renders markdown to terminal rows.
 */
export function render(source: string, width: number): string[] {
	const rows: string[] = [];
	for (const line of source.split('\\n')) rows.push(line);
	return rows;
}
\`\`\`

\`\`\`diff
--- a/theme.ts
+++ b/theme.ts
@@ -1,3 +1,3 @@
-export const TEXT_WHITE = '#ffffff';
+export const TEXT_WHITE = 'default';
\`\`\`

## Table

| Element | Treatment | Why |
|:--------|----------:|:----|
| Heading | bold | hierarchy without hue |
| Chip | tinted surface | reads as an object |
| Band | quieter tint | sits behind many rows |

## Rule

---
`;

async function main() {
	const args = process.argv.slice(2);
	const flags = new Set(args.filter(argument => argument.startsWith('--')));
	const widthIndex = args.indexOf('--width');
	// A positional is anything that is neither a flag nor a flag's value.
	const file = args.find(
		(argument, index) =>
			!argument.startsWith('--') && args[index - 1] !== '--width',
	);
	const width = Number(
		(widthIndex === -1 ? undefined : args[widthIndex + 1]) ??
			process.stdout.columns ??
			80,
	);
	const light = flags.has('--light');
	const plain = flags.has('--plain');

	const source = file == null ? FIXTURE : readFileSync(file, 'utf8');
	const colors = plain ? null : await probeTerminalColors();

	const theme = resolveMarkdownTheme({
		colors: colors ?? {background: null, foreground: null},
		background: light ? 'light' : 'auto',
	});

	process.stdout.write(
		renderMarkdown(source, {width, theme}).join('\n') + '\n',
	);
}

await main();
