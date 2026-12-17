import {describe, expect, test} from 'bun:test';

/**
 * Component-level coverage for the view selector's keys in the prompt box.
 *
 * The row that draws the offered view lives above the box (see the responding
 * status), and the app decides when the selector owns the keys (see
 * isViewSelectorActive). This box only honours that decision: while
 * `selectorActive` is set the arrows and Enter cycle and open the offered view,
 * and otherwise they belong to the editor.
 */

import React from 'react';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {Box, render as inkRender, useStdin} from 'ink';
import PromptBox from './promptBox';
import {TerminalProvider} from '../context/Terminal';
import {MouseProvider} from '../context/MouseContext';
import {ScrollProvider} from '../context/Scroll';
import {FilteredStdin} from '../utils/terminal/filterStdin';
import {textValue} from '../utils/promptValue';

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
const DOWN = '\u001b[B';
const UP = '\u001b[A';
const ENTER = '\r';

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;

let emitter: EventEmitter | undefined;

function Harness({
	value,
	onCycleView,
	onApplyView,
	onChange,
	selectorActive,
	disabled,
}: {
	value: ReturnType<typeof textValue>;
	onCycleView: (direction: 1 | -1) => void;
	onApplyView: () => void;
	onChange: () => void;
	selectorActive: boolean;
	disabled: boolean;
}) {
	const context = useStdin() as unknown as {
		internal_eventEmitter: EventEmitter;
	};
	emitter = context.internal_eventEmitter;
	return (
		<Box>
			<PromptBox
				placeholder="Write a message... "
				value={value}
				onChange={onChange}
				onSubmit={() => {}}
				selectorActive={selectorActive}
				onCycleView={onCycleView}
				onApplyView={onApplyView}
				disabled={disabled}
			/>
		</Box>
	);
}

async function renderPromptBox({
	value = textValue(''),
	selectorActive = true,
	disabled = false,
}: {
	value?: ReturnType<typeof textValue>;
	selectorActive?: boolean;
	disabled?: boolean;
} = {}) {
	emitter = undefined;
	const cycled: (1 | -1)[] = [];
	let applied = 0;
	let edits = 0;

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
					<Harness
						value={value}
						selectorActive={selectorActive}
						disabled={disabled}
						onCycleView={direction => cycled.push(direction)}
						onApplyView={() => {
							applied += 1;
						}}
						onChange={() => {
							edits += 1;
						}}
					/>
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

	const rows = () =>
		(stdout.frames.at(-1) ?? '')
			.replace(ANSI_ESCAPE, '')
			.split('\n')
			.filter(line => line.length > 0);
	const emit = (data: string) => {
		emitter!.emit('input', data);
	};

	return {
		instance,
		rows,
		emit,
		cycled,
		applied: () => applied,
		edits: () => edits,
	};
}

describe('prompt box view selector', () => {
	test('the arrows cycle the offered view and Enter opens it', async () => {
		const {instance, emit, cycled, applied} = await renderPromptBox({
			selectorActive: true,
		});

		emit(DOWN);
		await sleep(50);
		emit(DOWN);
		await sleep(50);
		emit(UP);
		await sleep(50);
		expect(cycled).toEqual([1, 1, -1]);

		emit(ENTER);
		await sleep(50);
		expect(applied()).toBe(1);

		instance.unmount();
	});

	test('with the selector inactive the keys belong to the editor again', async () => {
		const {instance, emit, cycled, applied} = await renderPromptBox({
			selectorActive: false,
			value: textValue('half a thought'),
		});

		emit(DOWN);
		emit(UP);
		emit(ENTER);
		await sleep(100);

		expect(cycled).toEqual([]);
		expect(applied()).toBe(0);

		instance.unmount();
	});
});

describe('prompt box while a subagent view is open', () => {
	test('the editor is replaced by the reason it is quiet', async () => {
		const {instance, rows} = await renderPromptBox({disabled: true});
		const lines = rows();

		expect(lines.join('\n')).toContain('viewing a subagent');
		expect(lines.join('\n')).not.toContain('Write a message...');

		instance.unmount();
	});

	test('nothing typed reaches the prompt', async () => {
		const {instance, emit, edits} = await renderPromptBox({disabled: true});

		emit('h');
		emit('i');
		emit('\u007f');
		emit('\r');
		await sleep(100);

		expect(edits()).toBe(0);

		instance.unmount();
	});

	test('the selector still works, so the box is never a dead end', async () => {
		// While the box is disabled the selector owns the keys regardless of
		// any text left in the prompt, so the user is never trapped in the
		// subagent view. The app decides that (isViewSelectorActive); here the
		// box just has to honour it.
		const {instance, emit, cycled, applied} = await renderPromptBox({
			disabled: true,
			selectorActive: true,
			value: textValue('half a thought'),
		});

		emit(DOWN);
		await sleep(50);
		emit(ENTER);
		await sleep(50);

		expect(cycled).toEqual([1]);
		expect(applied()).toBe(1);

		instance.unmount();
	});
});
