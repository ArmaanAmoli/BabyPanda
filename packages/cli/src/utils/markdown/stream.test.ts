import {describe, expect, test} from 'bun:test';
import {splitSettledMarkdown} from './stream';

describe('splitSettledMarkdown', () => {
	test('a complete message is entirely settled', () => {
		const source = '# Title\n\nSome text.\n';
		expect(splitSettledMarkdown(source)).toEqual({
			settled: '# Title\n\nSome text.',
			pending: '\n',
		});
	});

	test('an open fence is held back from its opening line', () => {
		const source = 'Before.\n\n```ts\nconst x = 1;\n';
		const {settled, pending} = splitSettledMarkdown(source);
		expect(settled).toBe('Before.');
		expect(pending).toBe('\n\n```ts\nconst x = 1;\n');
	});

	test('a closed fence settles', () => {
		const source = '```ts\nconst x = 1;\n```\n\nAfter.';
		expect(splitSettledMarkdown(source).settled).toBe(source.trimEnd());
	});

	test('a longer closing fence still closes a shorter one', () => {
		const source = '```\ncode\n````\n';
		expect(splitSettledMarkdown(source).settled).toBe(source.trimEnd());
	});

	test('a shorter closing fence does not close a longer one', () => {
		const source = '````\ncode\n```\n';
		expect(splitSettledMarkdown(source).settled).toBe('');
	});

	test('a tilde fence is tracked too', () => {
		const source = '~~~\ncode\n';
		expect(splitSettledMarkdown(source).settled).toBe('');
	});

	test('a fence inside a fence does not close it', () => {
		const source = '````\n```\ninner\n````\n';
		expect(splitSettledMarkdown(source).settled).toBe(source.trimEnd());
	});

	test('an info string carrying the marker is not a fence', () => {
		const source = '``` `code` ```\ntext\n';
		expect(splitSettledMarkdown(source).settled).toBe(source.trimEnd());
	});

	test('a line ending mid-delimiter is held back', () => {
		const source = 'Settled.\n\nThis is **bold';
		const {settled, pending} = splitSettledMarkdown(source);
		expect(settled).toBe('Settled.');
		expect(pending).toBe('\n\nThis is **bold');
	});

	test('a closed delimiter settles', () => {
		const source = 'This is **bold** text';
		expect(splitSettledMarkdown(source).settled).toBe(source);
	});

	test('trailing blank lines are pending, not settled', () => {
		const source = 'Text.\n\n\n';
		expect(splitSettledMarkdown(source)).toEqual({
			settled: 'Text.',
			pending: '\n\n\n',
		});
	});

	test('an empty message has nothing settled', () => {
		expect(splitSettledMarkdown('')).toEqual({settled: '', pending: ''});
	});

	test('settling is stable: the settled half never shrinks', () => {
		let previous = '';
		let source = '';
		for (const chunk of [
			'# Ti',
			'tle\n\nSome ',
			'text.\n\n```ts\n',
			'const x = 1;\n',
			'```\n\nDone.',
		]) {
			source += chunk;
			const {settled} = splitSettledMarkdown(source);
			expect(settled.startsWith(previous)).toBe(true);
			previous = settled;
		}
		// Once the fence closes it is settled like any other block.
		expect(previous).toBe(source);
	});
});
