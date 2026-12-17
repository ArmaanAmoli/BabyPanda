import {describe, expect, test} from 'bun:test';
import React from 'react';
import {EventEmitter} from 'node:events';
import {render as inkRender} from 'ink';
import {ViewSelectorRow, type ViewSelectorRowProps} from './viewSelectorRow';
import {MAIN_VIEW, type ViewOption} from '../utils/viewSelector';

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

const WITH_SUBAGENT: ViewOption[] = [
	{id: MAIN_VIEW, label: 'main'},
	{id: 'call-1', label: 'auth-map'},
];

function props(
	overrides: Partial<ViewSelectorRowProps> = {},
): ViewSelectorRowProps {
	return {
		viewOptions: WITH_SUBAGENT,
		pendingView: 'call-1',
		selectorActive: false,
		...overrides,
	};
}

async function renderRow(
	overrides: Partial<ViewSelectorRowProps> = {},
): Promise<string> {
	const stdout = new FakeStdout(WIDE, 10);
	const instance = inkRender(<ViewSelectorRow {...props(overrides)} />, {
		stdout: stdout as never,
		debug: true,
		exitOnCtrlC: false,
		patchConsole: false,
	});
	await new Promise(resolve => setTimeout(resolve, 120));
	const frame = stdout.frames.at(-1) ?? '';
	instance.unmount();
	return frame
		.replace(ANSI_ESCAPE, '')
		.split('\n')
		.map(line => line.trimEnd())
		.filter(line => line.length > 0)
		.join('\n');
}

describe('view selector row', () => {
	test('names the offered view', async () => {
		const row = await renderRow({pendingView: 'call-1'});
		expect(row).toContain('view: auth-map');
	});

	test('falls back to main when that is the offered view', async () => {
		const row = await renderRow({pendingView: MAIN_VIEW});
		expect(row).toContain('view: main');
	});

	test('the arrow hint shows while the selector owns the keys', async () => {
		const row = await renderRow({selectorActive: true});
		expect(row).toContain('↑↓ change · Enter open');
	});

	test('the hint stays hidden while the editor owns the keys', async () => {
		const row = await renderRow({selectorActive: false});
		expect(row).not.toContain('↑↓');
	});
});
