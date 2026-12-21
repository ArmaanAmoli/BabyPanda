import {describe, expect, test} from 'bun:test';

/**
 * Component-level coverage for the session picker.
 *
 * Ink is driven through its internal input emitter, the same way the slash-menu
 * and prompt-box tests do it: ink-testing-library's stdin only emits 'data',
 * which Ink v7 never consumes. The picker reads the terminal size, so it is
 * rendered under TerminalProvider exactly as cli.tsx mounts it.
 */

import React from 'react';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {render as inkRender, useStdin} from 'ink';
import {SessionPicker} from './sessionPicker';
import {TerminalProvider} from '../context/Terminal';
import type {SessionSummary} from '../commands/sessions';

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
	rows = 24;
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

function session(
	id: string,
	name: string,
	overrides: Partial<SessionSummary> = {},
): SessionSummary {
	return {
		id,
		createdAt: 0,
		parentSessionId: null,
		messagesCount: 0,
		tokensInContextWindow: 0,
		name,
		lastActiveAt: 0,
		...overrides,
	};
}

const SESSIONS = [
	session('01M77HWGB50QE8H3MTHFGPC4XY', 'untitled-2'),
	session('01M76GD4617ZTSHNMWRWZ322Z0', 'refactor auth'),
	session('01M77HPPYHNZDYZTCHAXVMPF6B', 'fix-login-bug'),
];

let emitter: EventEmitter | undefined;
let opened: string[] = [];
let deleted: string[] = [];
let started = 0;
let quit = 0;

function Harness(props: {
	loadError?: string | null;
	sessions: SessionSummary[];
}) {
	const context = useStdin() as unknown as {
		internal_eventEmitter: EventEmitter;
	};
	emitter = context.internal_eventEmitter;
	return (
		<SessionPicker
			sessions={props.sessions}
			loadError={props.loadError ?? null}
			onOpen={id => {
				opened.push(id);
			}}
			onNewSession={() => {
				started += 1;
			}}
			onDelete={id => {
				deleted.push(id);
			}}
			onQuit={() => {
				quit += 1;
			}}
		/>
	);
}

async function renderPicker({
	loadError,
	sessions = SESSIONS,
}: {loadError?: string | null; sessions?: SessionSummary[]} = {}) {
	emitter = undefined;
	opened = [];
	deleted = [];
	started = 0;
	quit = 0;
	const stdout = new TestStdout(COLUMNS);
	const fakeStdin = new Readable({read() {}}) as FakeStdin;
	fakeStdin.isTTY = true;
	fakeStdin.setRawMode = () => fakeStdin;
	fakeStdin.ref = () => fakeStdin;
	fakeStdin.unref = () => fakeStdin;

	const instance = inkRender(
		<TerminalProvider>
			<Harness loadError={loadError} sessions={sessions} />
		</TerminalProvider>,
		{
			stdout: stdout as unknown as NodeJS.WriteStream,
			stdin: fakeStdin as unknown as NodeJS.ReadStream,
			debug: true,
			exitOnCtrlC: false,
			patchConsole: false,
		},
	);

	await waitFor(() => emitter != null, 'picker to mount');
	await sleep(200);

	const rows = () =>
		(stdout.frames.at(-1) ?? '')
			.replace(ANSI_ESCAPE, '')
			.split('\n')
			.filter(line => line.length > 0);
	const emit = (data: string) => {
		emitter!.emit('input', data);
	};

	return {instance, rows, emit};
}

const DOWN = '\u001b[B';
const ENTER = '\r';
const ESCAPE = '\u001b';
const CTRL_L = '\u000c';
const CTRL_N = '\u000e';
const CTRL_D = '\u0004';

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;

describe('session picker', () => {
	test('the header names the directory and counts the sessions', async () => {
		const {instance, rows} = await renderPicker();
		const lines = rows();

		expect(lines[0]).toContain('Sessions in');
		expect(lines[0]).toContain('3 of 3 sessions');
		expect(lines.at(-1)).toContain('enter open');
		expect(lines.at(-1)).toContain('ctrl+n new');

		instance.unmount();
	});

	test('one row per session, carrying name, id and last activity', async () => {
		const {instance, rows} = await renderPicker();
		const lines = rows();

		for (const session of SESSIONS) {
			const row = lines.find(line => line.includes(session.id));
			expect(row).toBeDefined();
			expect(row).toContain(session.name);
		}

		instance.unmount();
	});

	test('typing filters the list by name and updates the count', async () => {
		const {instance, rows, emit} = await renderPicker();

		for (const character of 'auth') {
			emit(character);
		}
		await sleep(100);

		const lines = rows();
		expect(lines[0]).toContain('1 of 3 sessions');
		expect(lines.some(line => line.includes('refactor auth'))).toBe(true);
		expect(lines.some(line => line.includes('untitled-2'))).toBe(false);

		instance.unmount();
	});

	test('a query that matches nothing says so instead of showing an empty list', async () => {
		const {instance, rows, emit} = await renderPicker();

		for (const character of 'zzz') {
			emit(character);
		}
		await sleep(100);

		expect(rows().some(line => line.includes('No sessions match'))).toBe(true);

		instance.unmount();
	});

	test('ctrl+l clears the search and restores the whole list', async () => {
		const {instance, rows, emit} = await renderPicker();

		emit('a');
		emit('u');
		await sleep(50);
		expect(rows()[0]).toContain('1 of 3 sessions');

		emit(CTRL_L);
		await sleep(100);
		expect(rows()[0]).toContain('3 of 3 sessions');

		instance.unmount();
	});

	test('enter opens the highlighted session', async () => {
		const {instance, emit} = await renderPicker();

		emit(ENTER);
		await waitFor(() => opened.length === 1, 'first session opened');
		expect(opened).toEqual(['01M77HWGB50QE8H3MTHFGPC4XY']);

		instance.unmount();
	});

	test('the arrows move the highlight before enter opens', async () => {
		const {instance, emit} = await renderPicker();

		emit(DOWN);
		await sleep(50);
		emit(ENTER);
		await waitFor(() => opened.length === 1, 'second session opened');
		expect(opened).toEqual(['01M76GD4617ZTSHNMWRWZ322Z0']);

		instance.unmount();
	});

	test('ctrl+N starts a new session and says so while it runs', async () => {
		const {instance, rows, emit} = await renderPicker();

		emit(CTRL_N);
		await waitFor(() => started === 1, 'new session requested');
		expect(rows().some(line => line.includes('Starting session'))).toBe(true);
		// The list is replaced while the request is in flight, so a second
		// keystroke cannot start two sessions.
		emit(CTRL_N);
		await sleep(50);
		expect(started).toBe(1);

		instance.unmount();
	});

	test('both cases of n are search text, not the new-session key', async () => {
		const {instance, rows, emit} = await renderPicker();

		emit('n');
		await sleep(100);

		expect(started).toBe(0);
		// 'untitled-2' and 'fix-login-bug' both carry an n
		expect(rows()[0]).toContain('2 of 3 sessions');

		// The capital N lands in the field too, so the query is now "nN" and
		// nothing matches it.
		emit('N');
		await sleep(100);

		expect(started).toBe(0);
		expect(rows()[0]).toContain('0 of 3 sessions');
		expect(rows()[1]).toContain('nN');

		instance.unmount();
	});

	test('a single ctrl+d asks for confirmation instead of deleting', async () => {
		const {instance, rows, emit} = await renderPicker();

		emit(CTRL_D);
		await sleep(100);

		expect(deleted).toEqual([]);
		expect(opened).toEqual([]);
		expect(rows().some(line => line.includes('ctrl+d again'))).toBe(true);

		instance.unmount();
	});

	test('the confirmation message says ctrl+d again', async () => {
		const {instance, rows, emit} = await renderPicker();

		emit(CTRL_D);
		await sleep(100);

		const message = rows().find(line => line.includes('ctrl+d again'));
		expect(message).toBeDefined();
		expect(message).toContain('Press ctrl+d again to confirm delete');

		instance.unmount();
	});

	test('a second ctrl+d deletes the highlighted session', async () => {
		const {instance, rows, emit} = await renderPicker();

		emit(CTRL_D);
		await sleep(50);
		emit(CTRL_D);
		await waitFor(() => deleted.length === 1, 'first session deleted');
		expect(deleted).toEqual(['01M77HWGB50QE8H3MTHFGPC4XY']);
		expect(opened).toEqual([]);
		// The confirmation is spent: the message is gone.
		expect(rows().some(line => line.includes('ctrl+d again'))).toBe(false);

		instance.unmount();
	});

	test('another key cancels the pending delete without deleting', async () => {
		const {instance, rows, emit} = await renderPicker();

		emit(CTRL_D);
		await sleep(50);
		emit('a');
		await sleep(100);

		expect(deleted).toEqual([]);
		expect(rows().some(line => line.includes('ctrl+d again'))).toBe(false);
		// The key itself was still handled normally: 'a' landed in the query.
		expect(rows()[0]).toContain('1 of 3 sessions');

		instance.unmount();
	});

	test('the down arrow cancels the pending delete and still moves', async () => {
		const {instance, rows, emit} = await renderPicker();

		emit(CTRL_D);
		await sleep(50);
		emit(DOWN);
		await sleep(100);

		expect(deleted).toEqual([]);
		expect(rows().some(line => line.includes('ctrl+d again'))).toBe(false);
		// The arrow was not swallowed: a fresh two-tap delete now targets the
		// second session.
		emit(CTRL_D);
		await sleep(50);
		emit(CTRL_D);
		await waitFor(() => deleted.length === 1, 'second session deleted');
		expect(deleted).toEqual(['01M76GD4617ZTSHNMWRWZ322Z0']);

		instance.unmount();
	});

	test('moving to another session moves the confirmation with it', async () => {
		const {instance, emit} = await renderPicker();

		emit(CTRL_D);
		await sleep(50);
		emit(DOWN);
		await sleep(50);
		// The first tap armed a confirmation on session one; the arrow moved
		// the highlight, so the next tap re-arms on session two instead of
		// deleting either.
		emit(CTRL_D);
		await sleep(50);
		expect(deleted).toEqual([]);
		emit(CTRL_D);
		await waitFor(() => deleted.length === 1, 'second session deleted');
		expect(deleted).toEqual(['01M76GD4617ZTSHNMWRWZ322Z0']);

		instance.unmount();
	});

	test('ctrl+d deletes the session the arrows moved to', async () => {
		const {instance, emit} = await renderPicker();

		emit(DOWN);
		await sleep(50);
		emit(CTRL_D);
		await sleep(50);
		emit(CTRL_D);
		await waitFor(() => deleted.length === 1, 'second session deleted');
		expect(deleted).toEqual(['01M76GD4617ZTSHNMWRWZ322Z0']);

		instance.unmount();
	});

	test('the footer hints mention ctrl+d delete', async () => {
		const {instance, rows} = await renderPicker();

		expect(rows().at(-1)).toContain('ctrl+d delete');

		instance.unmount();
	});

	test('escape quits without opening anything', async () => {
		const {instance, emit} = await renderPicker();

		emit(ESCAPE);
		await waitFor(() => quit === 1, 'picker quit');
		expect(opened).toEqual([]);
		expect(started).toBe(0);

		instance.unmount();
	});

	test('a session list that could not be read is reported, not hidden', async () => {
		const {instance, rows} = await renderPicker({
			loadError: 'database is locked',
		});

		expect(rows().some(line => line.includes('database is locked'))).toBe(true);

		instance.unmount();
	});

	test('a list taller than the terminal keeps the hint line on screen', async () => {
		// Thirty sessions in a 24-row terminal: the window has to stop short
		// of the footer rather than push it off the bottom.
		const many = Array.from({length: 30}, (_unused, index) =>
			session(
				`01SESSION${String(index).padStart(3, '0')}000000000000`,
				`session-${index}`,
			),
		);
		const {instance, rows} = await renderPicker({sessions: many});
		const lines = rows();

		expect(lines.length).toBeLessThanOrEqual(24);
		expect(lines.at(-1)).toContain('esc quit');
		// the window is the terminal height less the header, the search row,
		// the two gaps and the footer
		expect(lines.filter(line => line.includes('01SESSION'))).toHaveLength(19);

		instance.unmount();
	});
});
