/* eslint-disable no-control-regex -- these assertions are about the
   escape sequences the renderer emits, so the patterns name them. */
import {describe, expect, test} from 'bun:test';
import {ContentType, Role} from '@baby-panda/types';
import {breakMessageIntoLines} from './breakIntoLines';
import {visibleWidth} from './markdown/ansi';
import {resolveMarkdownTheme} from './markdown/theme';
import type {ChatMessage} from '../types';

const theme = resolveMarkdownTheme({
	env: {TERM: 'xterm-256color', COLORTERM: 'truecolor'},
	isTTY: true,
	colors: {
		background: {r: 0x14, g: 0x16, b: 0x1a},
		foreground: {r: 0xd4, g: 0xd8, b: 0xdd},
	},
});

function message(content: string, role: Role | ContentType): ChatMessage {
	return {role, content, createdAt: null};
}

function lines(content: string, role: Role | ContentType, width = 60) {
	return breakMessageIntoLines(message(content, role), width, theme);
}

describe('breakMessageIntoLines', () => {
	test('a tool-call entry renders as a component, not as lines', () => {
		expect(lines('{"id":"x"}', ContentType.tool_call)).toEqual([]);
	});

	test('every line is measured in visible columns', () => {
		for (const row of lines(
			'# Title\n\nSome **bold** text.\n',
			Role.assistant,
		)) {
			expect(row.lineLength).toBe(visibleWidth(row.content));
		}
	});

	test('only the first row is marked as such', () => {
		const rows = lines('one\n\ntwo', Role.assistant);
		expect(rows.filter(row => row.isFirstLine)).toHaveLength(1);
		expect(rows[0]!.isFirstLine).toBe(true);
	});

	test('a half-written fence is not drawn as a code block', () => {
		const rows = lines('Before.\n\n```ts\nconst x = 1;', Role.assistant);
		expect(
			rows.map(row => row.content.replace(/\u001B\[[0-9;]*m/g, '')),
		).toEqual(['Before.']);
	});

	test('a closed fence is drawn', () => {
		const rows = lines('```ts\nconst x = 1;\n```', Role.assistant);
		expect(rows.length).toBeGreaterThan(1);
	});

	test('reasoning is dimmed and content is not', () => {
		const reasoning = lines('thinking', ContentType.reasoning_content);
		const content = lines('thinking', ContentType.content);
		expect(reasoning[0]!.content).toContain('\u001B[2m');
		expect(content[0]!.content).not.toContain('\u001B[2m');
	});

	test('a user message is rendered as markdown too', () => {
		const rows = lines('**bold** request', Role.user);
		expect(rows[0]!.content).toContain('\u001B[1m');
	});

	test('an empty message is one empty row', () => {
		const rows = lines('', Role.assistant);
		expect(rows).toHaveLength(1);
		expect(rows[0]!.content).toBe('');
	});
});
