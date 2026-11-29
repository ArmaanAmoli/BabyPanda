/**
 * A small syntax highlighter for the languages this agent actually emits.
 *
 * This is deliberately not a general-purpose grammar engine: it is one scanner
 * driven by per-language tables, which is enough to tell a keyword from a
 * string in the code that shows up in a transcript, and small enough to read.
 * Anything it does not recognise comes back unhighlighted rather than
 * mis-coloured.
 */

import type {MarkdownTheme, TokenKind} from './theme';

/** One run of source text. `plain` means "the terminal's own foreground". */
export interface Token {
	readonly kind: TokenKind | 'plain';
	readonly text: string;
}

interface LanguageRules {
	readonly lineComments: readonly string[];
	readonly blockComments: readonly (readonly [string, string])[];
	/** Quoted strings, consumed with backslash escapes. */
	readonly strings: readonly string[];
	/** Delimited strings with no escape processing, like template literals. */
	readonly rawStrings: readonly (readonly [string, string])[];
	readonly keywords: ReadonlySet<string>;
	readonly literals: ReadonlySet<string>;
	readonly builtinTypes: ReadonlySet<string>;
}

const EMPTY_RULES: LanguageRules = {
	lineComments: [],
	blockComments: [],
	strings: [],
	rawStrings: [],
	keywords: new Set(),
	literals: new Set(),
	builtinTypes: new Set(),
};

function rules(partial: Partial<LanguageRules>): LanguageRules {
	return {...EMPTY_RULES, ...partial};
}

const TS_KEYWORDS = new Set([
	'abstract',
	'as',
	'async',
	'await',
	'break',
	'case',
	'catch',
	'class',
	'const',
	'continue',
	'declare',
	'default',
	'delete',
	'do',
	'else',
	'enum',
	'export',
	'extends',
	'finally',
	'for',
	'from',
	'function',
	'get',
	'if',
	'implements',
	'import',
	'in',
	'instanceof',
	'interface',
	'keyof',
	'let',
	'namespace',
	'new',
	'of',
	'private',
	'protected',
	'public',
	'readonly',
	'return',
	'satisfies',
	'set',
	'static',
	'switch',
	'throw',
	'try',
	'type',
	'typeof',
	'var',
	'void',
	'while',
	'yield',
]);

const TS_LITERALS = new Set([
	'true',
	'false',
	'null',
	'undefined',
	'NaN',
	'this',
]);

const TS_TYPES = new Set([
	'Array',
	'Boolean',
	'Date',
	'Error',
	'Map',
	'Number',
	'Object',
	'Promise',
	'Record',
	'RegExp',
	'Set',
	'String',
	'Symbol',
	'Partial',
	'Readonly',
	'Pick',
	'Omit',
	'ReturnType',
	// The lowercase primitives are the ones that actually show up in a
	// signature, and they read as types rather than as plain identifiers.
	'any',
	'bigint',
	'boolean',
	'never',
	'number',
	'object',
	'string',
	'symbol',
	'unknown',
]);

const PY_KEYWORDS = new Set([
	'and',
	'as',
	'assert',
	'async',
	'await',
	'break',
	'class',
	'continue',
	'def',
	'del',
	'elif',
	'else',
	'except',
	'finally',
	'for',
	'from',
	'global',
	'if',
	'import',
	'in',
	'is',
	'lambda',
	'nonlocal',
	'not',
	'or',
	'pass',
	'raise',
	'return',
	'try',
	'while',
	'with',
	'yield',
	'match',
	'case',
]);

const PY_LITERALS = new Set(['True', 'False', 'None', 'self', 'cls']);

const SHELL_KEYWORDS = new Set([
	'if',
	'then',
	'else',
	'elif',
	'fi',
	'for',
	'in',
	'do',
	'done',
	'while',
	'until',
	'case',
	'esac',
	'function',
	'return',
	'exit',
	'local',
	'export',
	'set',
	'unset',
	'shift',
	'source',
	'alias',
]);

const SHELL_LITERALS = new Set(['true', 'false']);

const YAML_KEYWORDS = new Set([
	'true',
	'false',
	'null',
	'yes',
	'no',
	'on',
	'off',
]);

const LANGUAGES: Record<string, LanguageRules> = {
	ts: rules({
		lineComments: ['//'],
		blockComments: [['/*', '*/']],
		strings: ['"', "'", '`'],
		keywords: TS_KEYWORDS,
		literals: TS_LITERALS,
		builtinTypes: TS_TYPES,
	}),
	shell: rules({
		lineComments: ['#'],
		strings: ['"', "'"],
		keywords: SHELL_KEYWORDS,
		literals: SHELL_LITERALS,
	}),
	python: rules({
		lineComments: ['#'],
		strings: ['"', "'"],
		rawStrings: [
			['"""', '"""'],
			["'''", "'''"],
		],
		keywords: PY_KEYWORDS,
		literals: PY_LITERALS,
	}),
	json: rules({
		strings: ['"'],
		literals: new Set(['true', 'false', 'null']),
	}),
	yaml: rules({
		lineComments: ['#'],
		strings: ['"', "'"],
		keywords: YAML_KEYWORDS,
	}),
};

/** Maps the fence labels an agent actually writes onto the tables above. */
const ALIASES: Record<string, string> = {
	ts: 'ts',
	tsx: 'ts',
	typescript: 'ts',
	mts: 'ts',
	cts: 'ts',
	js: 'ts',
	jsx: 'ts',
	javascript: 'ts',
	mjs: 'ts',
	cjs: 'ts',
	sh: 'shell',
	bash: 'shell',
	zsh: 'shell',
	shell: 'shell',
	console: 'shell',
	py: 'python',
	python: 'python',
	json: 'json',
	jsonc: 'json',
	yml: 'yaml',
	yaml: 'yaml',
	html: 'html',
	xml: 'html',
	svg: 'html',
	diff: 'diff',
	patch: 'diff',
};

/** The canonical language for a fence label, or null when unsupported. */
export function normalizeLanguage(lang: string | undefined): string | null {
	if (lang == null) return null;
	return ALIASES[lang.trim().toLowerCase()] ?? null;
}

// ---------------------------------------------------------------------------
// Scanners
// ---------------------------------------------------------------------------

const IDENTIFIER = /^[A-Za-z_$][\w$]*/;
const NUMBER =
	/^(?:0[xXbBoO][0-9a-fA-F_]+|[0-9][0-9_]*\.?[0-9_]*(?:[eE][+-]?[0-9]+)?|_[0-9_]+)/;

function scanGeneric(source: string, table: LanguageRules): Token[] {
	const tokens: Token[] = [];
	let plain = '';

	const flush = () => {
		if (plain !== '') {
			tokens.push({kind: 'plain', text: plain});
			plain = '';
		}
	};
	const push = (kind: TokenKind, text: string) => {
		flush();
		tokens.push({kind, text});
	};

	let index = 0;
	/** Last non-whitespace character, so `foo.bar` can tell a property. */
	let previous = '';

	while (index < source.length) {
		const rest = source.slice(index);

		const lineComment = table.lineComments.find(marker =>
			rest.startsWith(marker),
		);
		if (lineComment !== undefined) {
			const breakAt = source.indexOf('\n', index);
			const stop = breakAt === -1 ? source.length : breakAt;
			push('comment', source.slice(index, stop));
			index = stop;
			continue;
		}

		const blockComment = table.blockComments.find(([open]) =>
			rest.startsWith(open),
		);
		if (blockComment !== undefined) {
			const closeAt = source.indexOf(
				blockComment[1],
				index + blockComment[0].length,
			);
			const stop =
				closeAt === -1 ? source.length : closeAt + blockComment[1].length;
			push('comment', source.slice(index, stop));
			index = stop;
			continue;
		}

		const rawString = table.rawStrings.find(([open]) => rest.startsWith(open));
		if (rawString !== undefined) {
			const closeAt = source.indexOf(rawString[1], index + rawString[0].length);
			const stop =
				closeAt === -1 ? source.length : closeAt + rawString[1].length;
			push('string', source.slice(index, stop));
			index = stop;
			continue;
		}

		const quote = table.strings.find(marker => rest.startsWith(marker));
		if (quote !== undefined) {
			let cursor = index + quote.length;
			while (cursor < source.length) {
				if (source[cursor] === '\\') {
					cursor += 2;
					continue;
				}
				if (source.startsWith(quote, cursor)) {
					cursor += quote.length;
					break;
				}
				cursor += 1;
			}
			push('string', source.slice(index, cursor));
			index = cursor;
			continue;
		}

		const digit = source[index]!;
		if (
			/[0-9]/.test(digit) ||
			(digit === '.' && /[0-9]/.test(source[index + 1] ?? ''))
		) {
			const match = NUMBER.exec(rest);
			if (match != null) {
				push('number', match[0]);
				index += match[0].length;
				previous = '0';
				continue;
			}
		}

		if (/[A-Za-z_$]/.test(digit)) {
			const match = IDENTIFIER.exec(rest);
			if (match != null) {
				const word = match[0];
				const called = /^\s*\(/.test(source.slice(index + word.length));
				if (table.keywords.has(word) || table.literals.has(word)) {
					push('keyword', word);
				} else if (table.builtinTypes.has(word)) {
					push('type', word);
				} else if (called) {
					push('function', word);
				} else if (previous === '.') {
					push('property', word);
				} else {
					plain += word;
				}
				index += word.length;
				previous = 'a';
				continue;
			}
		}

		if (/\s/.test(digit)) {
			plain += digit;
			index += 1;
			continue;
		}

		plain += digit;
		previous = digit;
		index += 1;
	}

	flush();
	return tokens;
}

/** Markup: tags, attribute names, attribute values and comments. */
function scanHtml(source: string): Token[] {
	const tokens: Token[] = [];
	let plain = '';

	const flush = () => {
		if (plain !== '') {
			tokens.push({kind: 'plain', text: plain});
			plain = '';
		}
	};
	const push = (kind: TokenKind, text: string) => {
		flush();
		tokens.push({kind, text});
	};

	let index = 0;
	while (index < source.length) {
		const rest = source.slice(index);

		if (rest.startsWith('<!--')) {
			const closeAt = source.indexOf('-->', index + 4);
			const stop = closeAt === -1 ? source.length : closeAt + 3;
			push('comment', source.slice(index, stop));
			index = stop;
			continue;
		}

		if (rest.startsWith('<!') || rest.startsWith('<?')) {
			const closeAt = source.indexOf('>', index);
			const stop = closeAt === -1 ? source.length : closeAt + 1;
			push('diffMeta', source.slice(index, stop));
			index = stop;
			continue;
		}

		if (rest.startsWith('</')) {
			const closeAt = source.indexOf('>', index);
			const stop = closeAt === -1 ? source.length : closeAt + 1;
			push('tag', source.slice(index, stop));
			index = stop;
			continue;
		}

		if (rest.startsWith('<')) {
			const closeAt = source.indexOf('>', index);
			const stop = closeAt === -1 ? source.length : closeAt + 1;
			const tag = source.slice(index, stop);
			push('tag', tag);
			index = stop;
			continue;
		}

		const quote = rest[0];
		if (quote === '"' || quote === "'") {
			const closeAt = source.indexOf(quote, index + 1);
			const stop = closeAt === -1 ? source.length : closeAt + 1;
			push('string', source.slice(index, stop));
			index = stop;
			continue;
		}

		const name = /^[A-Za-z_:][\w:.-]*/.exec(rest);
		if (name != null) {
			push('attribute', name[0]);
			index += name[0].length;
			continue;
		}

		plain += source[index]!;
		index += 1;
	}

	flush();
	return tokens;
}

/** Unified diffs: line prefixes carry the whole meaning. */
function scanDiff(source: string): Token[] {
	const tokens: Token[] = [];
	for (const [offset, line] of splitLines(source)) {
		if (line.startsWith('+')) {
			tokens.push({kind: 'diffAdd', text: withNewline(line, offset, source)});
		} else if (line.startsWith('-')) {
			tokens.push({
				kind: 'diffRemove',
				text: withNewline(line, offset, source),
			});
		} else if (
			line.startsWith('@@') ||
			line.startsWith('diff ') ||
			line.startsWith('index ') ||
			line.startsWith('---') ||
			line.startsWith('+++')
		) {
			tokens.push({kind: 'diffMeta', text: withNewline(line, offset, source)});
		} else {
			tokens.push({kind: 'plain', text: withNewline(line, offset, source)});
		}
	}
	return tokens;
}

function splitLines(source: string): [number, string][] {
	const lines: [number, string][] = [];
	let start = 0;
	for (let index = 0; index <= source.length; index += 1) {
		if (index === source.length || source[index] === '\n') {
			lines.push([start, source.slice(start, index)]);
			start = index + 1;
		}
	}
	return lines;
}

function withNewline(line: string, offset: number, source: string): string {
	return source[offset + line.length] === '\n' ? `${line}\n` : line;
}

function scan(source: string, language: string): Token[] {
	if (language === 'diff') return scanDiff(source);
	if (language === 'html') return scanHtml(source);
	const table = LANGUAGES[language];
	return table === undefined
		? [{kind: 'plain', text: source}]
		: scanGeneric(source, table);
}

// ---------------------------------------------------------------------------
// Emission
// ---------------------------------------------------------------------------

/**
 * Highlights one fenced block, returning one ANSI string per source line.
 *
 * The band's background is applied by the renderer, not here, so the same
 * highlighted text can be dropped onto any surface.
 */
export function highlightCode(
	code: string,
	lang: string | undefined,
	theme: MarkdownTheme,
): string[] {
	const language = normalizeLanguage(lang);
	if (language === null) return code.split('\n');

	const tokens = scan(code, language);
	const lines: string[] = [];
	let current = '';
	let open = '';
	// A fence whose body ends in a newline would otherwise render one empty
	// band row for the terminator rather than for a blank line of code.
	const trailingNewline = code.endsWith('\n');

	const close = () => {
		if (open !== '') {
			// `39m` rather than a full reset: the band's background has to
			// survive the end of a token.
			current += theme.resetForeground;
			open = '';
		}
	};

	for (const token of tokens) {
		const code_ = token.kind === 'plain' ? '' : theme.token(token.kind);
		const parts = token.text.split('\n');
		for (const [index, part] of parts.entries()) {
			if (index > 0) {
				close();
				lines.push(current);
				current = '';
			}
			if (part === '') continue;
			if (code_ !== open) {
				close();
				current += code_;
				open = code_;
			}
			current += part;
		}
	}
	close();
	lines.push(current);
	if (trailingNewline && lines.length > 1 && lines[lines.length - 1] === '') {
		lines.pop();
	}

	return lines;
}
