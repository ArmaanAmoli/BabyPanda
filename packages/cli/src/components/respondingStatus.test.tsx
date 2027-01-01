import {describe, expect, test} from 'bun:test';
import React from 'react';
import {EventEmitter} from 'node:events';
import {render as inkRender} from 'ink';
import {RespondingStatus, type RespondingStatusProps} from './respondingStatus';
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

function props(
	overrides: Partial<RespondingStatusProps> = {},
): RespondingStatusProps {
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
	test('the activity shows when responding', async () => {
		const row = await renderRow({
			responding: true,
			statusLabel: 'Responding',
		});
		expect(findVerb(row)).toBeDefined();
	});

	test('nothing shows while idle', async () => {
		const row = await renderRow({
			responding: false,
			statusLabel: 'Responding',
		});
		expect(findVerb(row)).toBeUndefined();
		expect(row.trim()).toBe('');
	});
});
