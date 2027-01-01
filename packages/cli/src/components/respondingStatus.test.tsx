import {describe, expect, test} from 'bun:test';
import React from 'react';
import {EventEmitter} from 'node:events';
import {render as inkRender} from 'ink';
import {RespondingStatus, type RespondingStatusProps} from './respondingStatus';
import {MAIN_VIEW, type ViewOption} from '../utils/viewSelector';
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

const MAIN_ONLY: ViewOption[] = [{id: MAIN_VIEW, label: 'main'}];
const WITH_SUBAGENT: ViewOption[] = [
	{id: MAIN_VIEW, label: 'main'},
	{id: 'call-1', label: 'auth-map'},
];

function props(
	overrides: Partial<RespondingStatusProps> = {},
): RespondingStatusProps {
	return {
		responding: false,
		statusLabel: 'Responding',
		activityKey: 'content',
		viewOptions: MAIN_ONLY,
		pendingView: MAIN_VIEW,
		selectorActive: false,
		...overrides,
	};
}

function strip(frame: string): string {
	return frame.replace(ANSI_ESCAPE, '');
}

function findVerb(text: string): string | undefined {
	return RESPONDING_VERBS.find(verb => text.includes(verb));
}

async function renderRow(
	overrides: Partial<RespondingStatusProps> = {},
): Promise<string> {
	const stdout = new FakeStdout(WIDE, 10);
	const instance = inkRender(<RespondingStatus {...props(overrides)} />, {
		stdout: stdout as never,
		debug: true,
		exitOnCtrlC: false,
		patchConsole: false,
	});
	await new Promise(resolve => setTimeout(resolve, 150));
	const frame = stdout.frames.at(-1) ?? '';
	instance.unmount();
	return strip(frame)
		.split('\n')
		.map(line => line.trimEnd())
		.filter(line => line.length > 0)
		.join('\n');
}

describe('responding status — composition', () => {
	test('the view sits just to the right of the verb, not the far corner', async () => {
		const row = await renderRow({
			responding: true,
			statusLabel: 'Responding',
			viewOptions: WITH_SUBAGENT,
			pendingView: MAIN_VIEW,
			selectorActive: true,
		});
		const verb = findVerb(row)!;
		const verbEnd = row.indexOf(verb) + verb.length;
		const viewStart = row.indexOf('view:');
		// The view follows the verb and the bracket directly (a couple of spaces),
		// it is not pushed out to the right edge of the wide terminal.
		expect(viewStart).toBeGreaterThan(verbEnd);
		// The bracket (e.g. "(8s · ↓ 1.2k tokens)") adds ~20 chars between verb and view.
		expect(viewStart - verbEnd).toBeLessThanOrEqual(25);
	});

	test('the view shows on its own while the run is idle', async () => {
		const row = await renderRow({
			responding: false,
			viewOptions: WITH_SUBAGENT,
			pendingView: 'call-1',
		});
		expect(row).toContain('view: auth-map');
		expect(findVerb(row)).toBeUndefined();
	});

	test('the activity shows on its own when there are no subagents', async () => {
		const row = await renderRow({
			responding: true,
			statusLabel: 'Responding',
			viewOptions: MAIN_ONLY,
		});
		expect(findVerb(row)).toBeDefined();
		expect(row).not.toContain('view:');
	});
});
