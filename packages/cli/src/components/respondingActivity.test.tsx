import {describe, expect, test} from 'bun:test';
import React from 'react';
import {EventEmitter} from 'node:events';
import {render as inkRender} from 'ink';
import {
	RespondingActivity,
	type RespondingActivityProps,
} from './respondingActivity';
import {RESPONDING_VERBS} from '../utils/respondingVerbs';

class FakeStdout extends EventEmitter {
	columns: number;
	rows: number;
	frames: string[] = [];

	constructor(columns: number, rows: number) {
		super();
		this.columns = columns;
		this.rows = rows;
	}

	write(frame: string) {
		this.frames.push(frame);
	}
}

const WIDE = 120;
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function props(
	overrides: Partial<RespondingActivityProps> = {},
): RespondingActivityProps {
	return {
		responding: false,
		statusLabel: 'Responding',
		activityKey: 'content',
		...overrides,
	};
}

function strip(frame: string): string {
	return frame.replace(ANSI_ESCAPE, '');
}

/** The single verb currently drawn in a frame, if any. */
function findVerb(text: string): string | undefined {
	return RESPONDING_VERBS.find(verb => text.includes(verb));
}

async function renderRow(
	overrides: Partial<RespondingActivityProps> = {},
): Promise<string> {
	const stdout = new FakeStdout(WIDE, 10);
	const instance = inkRender(<RespondingActivity {...props(overrides)} />, {
		stdout: stdout as never,
		debug: true,
		exitOnCtrlC: false,
		patchConsole: false,
	});
	await sleep(150);
	const frame = stdout.frames.at(-1) ?? '';
	instance.unmount();
	return strip(frame)
		.split('\n')
		.map(line => line.trimEnd())
		.filter(line => line.length > 0)
		.join('\n');
}

describe('responding activity', () => {
	test('a live response shows one of the verbs with an ellipsis', async () => {
		const row = await renderRow({responding: true, statusLabel: 'Responding'});
		expect(findVerb(row)).toBeDefined();
		expect(row).toContain('…');
	});

	test('compaction is drawn as its own verb', async () => {
		const row = await renderRow({responding: true, statusLabel: 'Compacting'});
		expect(row).toContain('Compacting…');
		// It is its own word, not one of the responding verbs.
		expect(findVerb(row)).toBeUndefined();
	});

	test('a pending permission names itself instead of a verb', async () => {
		const row = await renderRow({
			responding: true,
			statusLabel: 'Awaiting permission',
		});
		expect(row).toContain('Awaiting permission');
		expect(findVerb(row)).toBeUndefined();
	});

	test('an idle run carries no activity', async () => {
		const row = await renderRow({responding: false});
		expect(row.trim()).toBe('');
	});
});

describe('responding activity — verb rotation', () => {
	test('the verb rotates when the activity key changes', async () => {
		const stdout = new FakeStdout(WIDE, 10);
		const instance = inkRender(
			<RespondingActivity
				{...props({
					responding: true,
					statusLabel: 'Responding',
					activityKey: 'content',
				})}
			/>,
			{
				stdout: stdout as never,
				debug: true,
				exitOnCtrlC: false,
				patchConsole: false,
			},
		);
		await sleep(150);
		const first = findVerb(strip(stdout.frames.at(-1) ?? ''));

		instance.rerender(
			<RespondingActivity
				{...props({
					responding: true,
					statusLabel: 'Responding',
					activityKey: 'tool:abc',
				})}
			/>,
		);
		await sleep(150);
		const second = findVerb(strip(stdout.frames.at(-1) ?? ''));
		instance.unmount();

		expect(first).toBeDefined();
		expect(second).toBeDefined();
		// pickVerb never repeats the current word, so a changed key must change
		// the verb.
		expect(second).not.toBe(first);
	});

	test('the verb holds still while the activity key is unchanged', async () => {
		const stdout = new FakeStdout(WIDE, 10);
		const instance = inkRender(
			<RespondingActivity
				{...props({
					responding: true,
					statusLabel: 'Responding',
					activityKey: 'reasoning',
				})}
			/>,
			{
				stdout: stdout as never,
				debug: true,
				exitOnCtrlC: false,
				patchConsole: false,
			},
		);
		await sleep(150);
		const first = findVerb(strip(stdout.frames.at(-1) ?? ''));

		// Re-render with the same key (only the animation tick differs).
		instance.rerender(
			<RespondingActivity
				{...props({
					responding: true,
					statusLabel: 'Responding',
					activityKey: 'reasoning',
				})}
			/>,
		);
		await sleep(150);
		const second = findVerb(strip(stdout.frames.at(-1) ?? ''));
		instance.unmount();

		expect(first).toBeDefined();
		expect(second).toBe(first);
	});
});
