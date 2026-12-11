import {describe, expect, test} from 'bun:test';

/**
 * Component-level coverage for the /mcp menu. Ink is driven through its
 * internal input emitter, the same way the slash-menu tests do it, and the
 * providers mirror cli.tsx (the menu reads the terminal size).
 */

import React from 'react';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {render as inkRender, useStdin} from 'ink';
import {McpMenu, type McpMenuRow} from './mcpMenu';
import {TerminalProvider} from '../context/Terminal';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean, label: string) {
	const deadline = Date.now() + 5000;
	while (!condition()) {
		if (Date.now() > deadline)
			throw new Error(`Timed out waiting for ${label}`);
		await sleep(10);
	}
}

class TestStdout extends EventEmitter {
	columns: number;
	rows = 40;
	frames: string[] = [];

	constructor(columns: number) {
		super();
		this.columns = columns;
	}

	write = (frame: string) => {
		this.frames.push(frame);
	};
}

interface FakeStdin extends Readable {
	isTTY?: boolean;
	setRawMode: (mode: boolean) => FakeStdin;
	ref: () => FakeStdin;
	unref: () => FakeStdin;
}

const COLUMNS = 100;

const rows: McpMenuRow[] = [
	{
		name: 'playwright',
		scope: 'global',
		status: 'connected',
		transport: 'stdio',
		target: 'npx @playwright/mcp@latest --headless',
		toolCount: 7,
		tools: [
			{name: 'browser_click', description: 'Click an element.'},
			{name: 'browser_navigate', description: 'Open a URL.'},
			{name: 'browser_close'},
			{name: 'browser_resize'},
			{name: 'browser_console_messages'},
			{name: 'browser_handle_dialog'},
			{name: 'browser_evaluate'},
		],
	},
	{
		name: 'linear',
		scope: 'local',
		status: 'failed',
		transport: 'remote',
		target: 'https://mcp.linear.app/mcp',
		error: 'handshake timeout',
	},
	{name: 'idle', scope: 'global', status: 'disconnected', transport: 'stdio'},
];

let emitter: EventEmitter | undefined;
const actions: string[] = [];

function Harness({items}: {items: McpMenuRow[]}) {
	const context = useStdin() as unknown as {
		internal_eventEmitter: EventEmitter;
	};
	emitter = context.internal_eventEmitter;
	// The detail view is App state in production, so the harness holds it in
	// state too: a plain variable would not re-render on open.
	const [detail, setDetail] = React.useState<string | null>(null);
	return (
		<McpMenu
			rows={items}
			detailName={detail}
			onOpenDetail={name => {
				setDetail(name);
				actions.push(`detail:${name}`);
			}}
			onCloseDetail={() => {
				setDetail(null);
				actions.push('detail-close');
			}}
			onClose={() => actions.push('close')}
			onConnect={name => actions.push(`connect:${name}`)}
			onDisconnect={name => actions.push(`disconnect:${name}`)}
			onRemove={name => actions.push(`remove:${name}`)}
		/>
	);
}

async function renderMenu({items = rows}: {items?: McpMenuRow[]} = {}) {
	emitter = undefined;
	actions.length = 0;
	const stdout = new TestStdout(COLUMNS);
	const fakeStdin = new Readable({read() {}}) as FakeStdin;
	fakeStdin.isTTY = true;
	fakeStdin.setRawMode = () => fakeStdin;
	fakeStdin.ref = () => fakeStdin;
	fakeStdin.unref = () => fakeStdin;

	const instance = inkRender(
		<TerminalProvider>
			<Harness items={items} />
		</TerminalProvider>,
		{
			stdout: stdout as unknown as NodeJS.WriteStream,
			stdin: fakeStdin as unknown as NodeJS.ReadStream,
			debug: true,
			exitOnCtrlC: false,
			patchConsole: false,
		},
	);

	await waitFor(() => emitter != null, 'Harness to mount');
	await sleep(200);

	const lines = () =>
		(stdout.frames.at(-1) ?? '')
			// eslint-disable-next-line no-control-regex
			.replace(/\u001b\[[0-9;]*m/g, '')
			.split('\n')
			.filter(line => line.length > 0);
	const emit = (data: string) => {
		emitter!.emit('input', data);
	};

	return {instance, lines, emit};
}

const DOWN = '\u001b[B';
const ENTER = '\r';
const ESCAPE = '\u001b';

describe('mcp menu', () => {
	test('renders one row per server with its live status', async () => {
		const {instance, lines} = await renderMenu();
		const text = lines().join('\n');

		expect(text).toContain('playwright');
		expect(text).toContain('connected · 7 tools');
		expect(text).toContain('linear');
		expect(text).toContain('failed · handshake timeout');
		expect(text).toContain('idle');
		expect(text).toContain('disconnected');

		instance.unmount();
	});

	test('enter opens the detail view: target, then one tool per row', async () => {
		const {instance, lines, emit} = await renderMenu();
		emit(ENTER);
		await sleep(100);
		const text = lines();

		expect(text.join('\n')).toContain('npx @playwright/mcp@latest --headless');
		// The tools are a vertical list, not one wrapped line: each name owns
		// its own row, and the first five are all visible at once.
		const toolRows = text.filter(line => line.includes('browser_'));
		expect(toolRows).toHaveLength(5);
		expect(toolRows[0]).toContain('browser_click');
		expect(toolRows[0]).toContain('Click an element.');
		expect(toolRows[4]).toContain('browser_console_messages');
		// The sixth tool is below the fold until the list scrolls.
		expect(text.join('\n')).not.toContain('browser_handle_dialog');
		// The escape hint is on screen, on its own line.
		expect(text.join('\n')).toContain('esc back');

		instance.unmount();
	});

	test('arrows scroll the tool list, five rows at a time', async () => {
		const {instance, lines, emit} = await renderMenu();
		emit(ENTER);
		await sleep(100);
		emit(DOWN);
		emit(DOWN);
		emit(DOWN);
		emit(DOWN);
		emit(DOWN);
		await sleep(100);
		const text = lines().join('\n');

		// The window followed the highlight: the first tool scrolled off and
		// the last one is now reachable.
		expect(text).not.toContain('browser_click');
		expect(text).toContain('browser_evaluate');

		instance.unmount();
	});

	test('enter on a tool does nothing', async () => {
		const {instance, emit} = await renderMenu();
		emit(ENTER);
		await sleep(100);
		const before = actions.length;
		emit(ENTER);
		emit(DOWN);
		emit(ENTER);
		await sleep(100);

		// Opening the detail view was the only action; the tool list itself
		// is a listing, not a set of actions.
		expect(actions.slice(before)).toEqual([]);

		instance.unmount();
	});

	test('c connects a disconnected server and disconnects a connected one', async () => {
		const {instance, emit} = await renderMenu();
		// The first row (playwright) is connected, so c disconnects it.
		emit('c');
		await waitFor(() => actions.length === 1, 'disconnect action');
		expect(actions).toEqual(['disconnect:playwright']);

		// Move to the disconnected row and connect it.
		emit(DOWN);
		emit(DOWN);
		await sleep(50);
		emit('c');
		await waitFor(() => actions.length === 2, 'connect action');
		expect(actions[1]).toBe('connect:idle');

		instance.unmount();
	});

	test('x removes the selected server', async () => {
		const {instance, emit} = await renderMenu();
		emit('x');
		await waitFor(() => actions.length === 1, 'remove action');
		expect(actions).toEqual(['remove:playwright']);

		instance.unmount();
	});

	test('escape closes the menu, and backs out of the detail view first', async () => {
		const {instance, emit} = await renderMenu();
		emit(ENTER);
		await sleep(100);
		emit(ESCAPE);
		await sleep(100);
		// Back at the list, not closed yet.
		expect(actions).toEqual(['detail:playwright', 'detail-close']);
		emit(ESCAPE);
		await waitFor(() => actions.at(-1) === 'close', 'close action');
		expect(actions).toEqual(['detail:playwright', 'detail-close', 'close']);

		instance.unmount();
	});

	test('an empty configuration says how to add a server', async () => {
		const {instance, lines} = await renderMenu({items: []});
		const text = lines().join('\n');
		expect(text).toContain('no MCP servers configured');
		expect(text).toContain('/mcp add');

		instance.unmount();
	});
});
