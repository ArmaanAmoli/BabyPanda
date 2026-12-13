import {describe, expect, test} from 'bun:test';

/**
 * Component-level coverage for the subagent view.
 *
 * The view is the only place a subagent's work is visible — the parent session
 * keeps just the aggregate result — so it has to name the run and render its
 * transcript through the same machinery as the parent's chat.
 */

import React from 'react';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {Box, render as inkRender, useStdin} from 'ink';
import {ContentType, Role} from '@baby-panda/types';
import {SubAgentView} from './SubAgentView';
import {TerminalProvider} from '../context/Terminal';
import {MouseProvider} from '../context/MouseContext';
import {ScrollProvider} from '../context/Scroll';
import {ToolCallUiProvider} from '../context/ToolCallUi';
import {ReasoningUiProvider} from '../context/ReasoningUi';
import {FilteredStdin} from '../utils/terminal/filterStdin';
import {encodeToolCallBatch} from '../types';
import type {SubAgentState} from '../utils/subAgentTranscript';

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

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;

/** A finished Explore run: prompt, reasoning, prose and one tool call. */
const SUBAGENT: SubAgentState = {
	callId: 'call-1',
	name: 'auth-map',
	purpose: 'Explore',
	model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
	reasoningEffort: 'low',
	prompt: 'Map the auth flow.',
	status: 'done',
	messages: [
		{role: Role.user, content: 'Map the auth flow.', createdAt: 1},
		{
			role: ContentType.reasoning_content,
			content: 'Looking for the entry point.',
			createdAt: 2,
		},
		{
			role: ContentType.content,
			content: 'The entry point is src/index.ts.',
			createdAt: 3,
		},
		{
			role: ContentType.tool_call,
			content: encodeToolCallBatch({
				id: 'toolcall-1',
				createdAt: 4,
				calls: [
					{
						id: 'read-1',
						name: 'read',
						arguments: {path: 'src/index.ts'},
						status: 'done',
					},
				],
			}),
			createdAt: 4,
		},
	],
	startedAt: 1,
	endedAt: 5,
};

let emitter: EventEmitter | undefined;

function Harness({subagent}: {subagent: SubAgentState}) {
	const context = useStdin() as unknown as {
		internal_eventEmitter: EventEmitter;
	};
	emitter = context.internal_eventEmitter;
	return (
		<Box>
			<SubAgentView subagent={subagent} height={20} />
		</Box>
	);
}

async function renderView(subagent: SubAgentState = SUBAGENT) {
	emitter = undefined;
	const stdout = new TestStdout(COLUMNS);
	const fakeStdin = new Readable({read() {}}) as FakeStdin;
	fakeStdin.isTTY = true;
	fakeStdin.setRawMode = () => fakeStdin;
	fakeStdin.ref = () => fakeStdin;
	fakeStdin.unref = () => fakeStdin;
	const filteredStdin = new FilteredStdin(
		fakeStdin as unknown as NodeJS.ReadStream,
	);

	const instance = inkRender(
		<TerminalProvider>
			<MouseProvider filteredStdin={filteredStdin}>
				<ScrollProvider>
					<ToolCallUiProvider>
						<ReasoningUiProvider>
							<Harness subagent={subagent} />
						</ReasoningUiProvider>
					</ToolCallUiProvider>
				</ScrollProvider>
			</MouseProvider>
		</TerminalProvider>,
		{
			stdout: stdout as unknown as NodeJS.WriteStream,
			stdin: filteredStdin as unknown as NodeJS.ReadStream,
			debug: true,
			exitOnCtrlC: false,
			patchConsole: false,
		},
	);

	await waitFor(() => emitter != null, 'Harness to mount');
	await sleep(250);

	const text = () =>
		(stdout.frames.at(-1) ?? '')
			.replace(ANSI_ESCAPE, '')
			.split('\n')
			.join('\n');

	return {instance, text};
}

describe('SubAgentView', () => {
	test('the header names the run, its purpose, model, effort and its outcome', async () => {
		const {instance, text} = await renderView();
		const firstRow = text().split('\n')[0]!;

		expect(firstRow).toContain('auth-map');
		expect(firstRow).toContain('Explore');
		expect(firstRow).toContain('nvidia/nemotron-3.5-super-vl-120b-a12b');
		expect(firstRow).toContain('low');
		expect(firstRow).toContain('done');

		instance.unmount();
	});

	test('a running run is labelled as running', async () => {
		const {instance, text} = await renderView({
			...SUBAGENT,
			status: 'running',
			endedAt: null,
		});

		expect(text().split('\n')[0]).toContain('running');

		instance.unmount();
	});

	test('the whole transcript renders: prompt, reasoning, prose and tool call', async () => {
		const {instance, text} = await renderView();
		const rendered = text();

		expect(rendered).toContain('Map the auth flow.');
		expect(rendered).toContain('Looking for the entry point.');
		expect(rendered).toContain('The entry point is src/index.ts.');
		// The tool call renders as a bullet, exactly as in the parent's chat.
		expect(rendered).toContain('reading');
		expect(rendered).toContain('src/index.ts');

		instance.unmount();
	});

	test('a failed run is labelled as failed', async () => {
		const {instance, text} = await renderView({
			...SUBAGENT,
			status: 'failed',
		});

		expect(text().split('\n')[0]).toContain('failed');

		instance.unmount();
	});
});
