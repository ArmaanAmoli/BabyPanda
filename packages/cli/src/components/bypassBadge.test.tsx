import {describe, expect, test} from 'bun:test';
import React from 'react';
import {EventEmitter} from 'node:events';
import {Box, render as inkRender} from 'ink';
import {BypassBadge} from './bypassBadge';
import {PADDING_APP} from '../layout';

const COLUMNS = 40;
const ROWS = 6;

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

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;
const visible = (line: string) => line.replace(ANSI_ESCAPE, '');

async function renderBadge(enabled: boolean) {
	const stdout = new FakeStdout(COLUMNS, ROWS);
	const instance = inkRender(
		// Mirrors how the app mounts the badge: absolutely positioned inside
		// a full-size root box.
		<Box width={COLUMNS} height={ROWS}>
			<BypassBadge enabled={enabled} />
		</Box>,
		{
			stdout: stdout as never,
			debug: true,
			exitOnCtrlC: false,
			patchConsole: false,
		},
	);
	await new Promise(resolve => setTimeout(resolve, 120));
	const frame = stdout.frames.at(-1) ?? '';
	instance.unmount();
	return frame;
}

describe('BypassBadge', () => {
	test('renders nothing while bypass is off', async () => {
		const frame = await renderBadge(false);
		expect(visible(frame)).not.toContain('BYPASS MODE ON');
	});

	test('renders the label on the first row while bypass is on', async () => {
		const frame = await renderBadge(true);
		const lines = visible(frame).split('\n');
		expect(lines[0]).toContain('BYPASS MODE ON');
	});

	test('anchors the label to the right edge, PADDING_APP columns in', async () => {
		const frame = await renderBadge(true);
		const line = visible(frame).split('\n')[0]!;
		const end = line.indexOf('BYPASS MODE ON') + 'BYPASS MODE ON'.length;
		expect(end).toBe(COLUMNS - PADDING_APP);
	});
});
