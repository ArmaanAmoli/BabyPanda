import {describe, expect, test} from 'bun:test';
import {EventEmitter} from 'node:events';
import type {ReadStream} from 'node:tty';
import {FilteredStdin} from './filterStdin';

class FakeSource extends EventEmitter {
	isTTY = true;
	isRaw = false;

	setRawMode() {
		return this;
	}
}

describe('filtered terminal input', () => {
	test('consumes OSC background responses instead of leaking them to Ink', async () => {
		const source = new FakeSource();
		const filtered = new FilteredStdin(source as unknown as ReadStream);
		const colors: Array<{kind: string; color: unknown}> = [];
		const keyboardInput: Buffer[] = [];

		filtered.onTerminalColor((kind, color) => {
			colors.push({kind, color});
		});
		filtered.on('data', chunk => {
			keyboardInput.push(chunk);
		});

		source.emit('data', Buffer.from('\x1b]11;rgb:f6f6/f8f8/fafa\x1b\\'));
		await new Promise(resolve => setImmediate(resolve));

		expect(colors).toEqual([
			{kind: 'background', color: {r: 246, g: 248, b: 250}},
		]);
		expect(keyboardInput).toHaveLength(0);
		filtered.dispose();
	});

	for (const {kind, prefix, color} of [
		{
			kind: 'foreground',
			prefix: '\x1b]10;',
			color: {r: 24, g: 52, b: 86},
		},
		{
			kind: 'background',
			prefix: '\x1b]11;',
			color: {r: 24, g: 52, b: 86},
		},
	]) {
		test(`retains OSC ${kind} prefixes split across input chunks`, async () => {
			for (let splitIndex = 1; splitIndex <= prefix.length; splitIndex++) {
				const source = new FakeSource();
				const filtered = new FilteredStdin(source as unknown as ReadStream);
				const colors: Array<{kind: string; color: unknown}> = [];
				const keyboardInput: Buffer[] = [];

				filtered.onTerminalColor((responseKind, responseColor) => {
					colors.push({kind: responseKind, color: responseColor});
				});
				filtered.on('data', chunk => {
					keyboardInput.push(chunk);
				});

				source.emit('data', Buffer.from(`key${prefix.slice(0, splitIndex)}`));
				source.emit(
					'data',
					Buffer.from(`${prefix.slice(splitIndex)}rgb:18/34/56\x07`),
				);
				await new Promise(resolve => setImmediate(resolve));

				expect(colors).toEqual([{kind, color}]);
				expect(Buffer.concat(keyboardInput).toString()).toBe('key');
				filtered.dispose();
			}
		});
	}
});
