import {describe, expect, test} from 'bun:test';
import React from 'react';
import {EventEmitter} from 'node:events';
import {Box, Text, render as inkRender} from 'ink';
import {ToolCallUiProvider} from './ToolCallUi';
import {useToolCallUi} from '../hooks/useToolCallUi';
import {ToolCallMessage} from '../components/ToolCallMessage';
import {ScrollProvider} from './Scroll';
import {MouseContext} from './MouseContext';
import type {ToolCallBatch} from '../types';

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

/** The provider's diff API, captured so the test can drive it directly. */
let diffApi: {
	isDiffExpanded: (callId: string) => boolean;
	toggleDiff: (callId: string) => void;
} | null = null;

function Harness({callId}: {callId: string}) {
	const {isDiffExpanded, toggleDiff} = useToolCallUi();
	diffApi = {isDiffExpanded, toggleDiff};
	return (
		<Box flexDirection="column">
			<Text>{isDiffExpanded(callId) ? 'expanded' : 'collapsed'}</Text>
		</Box>
	);
}

/** Mounts the provider and keeps it alive so the test can toggle diffs. */
async function mountHarness(callId: string) {
	const stdout = new FakeStdout(40, 10);
	const instance = inkRender(
		<ToolCallUiProvider>
			<Harness callId={callId} />
		</ToolCallUiProvider>,
		{
			stdout: stdout as never,
			debug: true,
			exitOnCtrlC: false,
			patchConsole: false,
		},
	);
	await new Promise(resolve => setTimeout(resolve, 60));
	return {
		frame: () => stdout.frames.at(-1) ?? '',
		unmount: () => instance.unmount(),
	};
}

/** Lets the provider's state update land and re-render. */
async function settle() {
	await new Promise(resolve => setTimeout(resolve, 20));
}

describe('tool-call diff expansion', () => {
	test('a diff is expanded by default, without a click', async () => {
		const harness = await mountHarness('call-1');
		expect(harness.frame().split('\n')[0]).toBe('expanded');
		harness.unmount();
	});

	test('toggling a diff collapses it, and toggling again expands it', async () => {
		const harness = await mountHarness('call-1');
		expect(diffApi?.isDiffExpanded('call-1')).toBe(true);

		diffApi?.toggleDiff('call-1');
		await settle();
		expect(diffApi?.isDiffExpanded('call-1')).toBe(false);
		expect(harness.frame().split('\n')[0]).toBe('collapsed');

		diffApi?.toggleDiff('call-1');
		await settle();
		expect(diffApi?.isDiffExpanded('call-1')).toBe(true);
		expect(harness.frame().split('\n')[0]).toBe('expanded');

		harness.unmount();
	});

	test('collapsing one diff leaves the others expanded', async () => {
		const harness = await mountHarness('call-1');
		diffApi?.toggleDiff('call-1');
		await settle();
		expect(diffApi?.isDiffExpanded('call-1')).toBe(false);
		expect(diffApi?.isDiffExpanded('call-2')).toBe(true);
		harness.unmount();
	});
});

/** A tool-call block wired to the provider, the way the transcript does it. */
function ToolCallBlock({batch}: {batch: ToolCallBatch}) {
	const {isDiffExpanded, toggleDiff, isCommandExpanded, toggleCommand} =
		useToolCallUi();
	return (
		<ToolCallMessage
			batch={batch}
			expanded
			onToggleGroup={() => {}}
			isDiffExpanded={isDiffExpanded}
			onToggleDiff={toggleDiff}
			isCommandExpanded={isCommandExpanded}
			onToggleCommand={toggleCommand}
			startRow={1}
			clipTop={0}
			visibleRows={40}
			chatHeight={40}
			width={76}
		/>
	);
}

const WRITE_BATCH: ToolCallBatch = {
	id: 'batch-1',
	createdAt: 0,
	calls: [
		{
			id: 'call-write',
			name: 'write',
			arguments: {path: 'src/app.tsx', content: 'one\ntwo'},
			status: 'done',
			before: null,
		},
	],
};

describe('tool-call diff rendering', () => {
	test('a write call shows its diff body without a click', async () => {
		const stdout = new FakeStdout(100, 40);
		const instance = inkRender(
			<MouseContext.Provider
				value={{subscribe: () => {}, unsubscribe: () => {}}}
			>
				<ScrollProvider>
					<ToolCallUiProvider>
						<Box flexDirection="column" width={76}>
							<ToolCallBlock batch={WRITE_BATCH} />
						</Box>
					</ToolCallUiProvider>
				</ScrollProvider>
			</MouseContext.Provider>,
			{
				stdout: stdout as never,
				debug: true,
				exitOnCtrlC: false,
				patchConsole: false,
			},
		);
		await new Promise(resolve => setTimeout(resolve, 60));
		const lines = (stdout.frames.at(-1) ?? '').split('\n');
		instance.unmount();

		expect(lines[0]).toContain('writing');
		expect(lines[1]).toContain('+one');
		expect(lines[2]).toContain('+two');
	});
});
