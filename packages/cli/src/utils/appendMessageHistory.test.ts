import {describe, expect, test} from 'bun:test';
import {ContentType, Role} from '@baby-panda/types';
import type {ChatMessage, MessagesContext} from '../types';
import {appendMessageHistory, appendStreamChunk} from './appendMessageHistory';
import {buildViewPortMessages} from './viewPortMessages';
import {buildTranscriptBoxes} from './responseSlots';

/** A MessagesContext backed by a plain array, no React needed. */
function makeContext(): {
	context: MessagesContext;
	history: () => ChatMessage[];
} {
	let history: ChatMessage[] = [];
	const context: MessagesContext = {
		get messageHistory() {
			return history;
		},
		setMessageHistory: (updater => {
			history = typeof updater === 'function' ? updater(history) : updater;
		}) as MessagesContext['setMessageHistory'],
		lastRole: {current: null},
	};
	return {context, history: () => history};
}

describe('appendMessageHistory', () => {
	test('an error chunk becomes its own message, separate from content', async () => {
		const {context, history} = makeContext();
		await appendMessageHistory(
			{role: ContentType.content, content: 'partial answer'},
			context,
		);
		await appendMessageHistory(
			{role: ContentType.error, content: '[request failed]'},
			context,
		);
		expect(history()).toHaveLength(2);
		expect(history()[0]?.role).toBe(ContentType.content);
		expect(history()[1]?.role).toBe(ContentType.error);
		expect(history()[1]?.content).toBe('[request failed]');
	});

	test('consecutive error chunks merge into one error message', async () => {
		const {context, history} = makeContext();
		await appendMessageHistory(
			{role: ContentType.error, content: 'a'},
			context,
		);
		await appendMessageHistory(
			{role: ContentType.error, content: 'b'},
			context,
		);
		expect(history()).toHaveLength(1);
		expect(history()[0]?.role).toBe(ContentType.error);
		expect(history()[0]?.content).toBe('ab');
	});

	test('content arriving after an error starts a new content message', async () => {
		const {context, history} = makeContext();
		await appendMessageHistory(
			{role: ContentType.error, content: 'boom'},
			context,
		);
		await appendMessageHistory(
			{role: ContentType.content, content: 'hi'},
			context,
		);
		expect(history()).toHaveLength(2);
		expect(history()[0]?.role).toBe(ContentType.error);
		expect(history()[1]?.role).toBe(ContentType.content);
	});
});

describe('appendStreamChunk', () => {
	test('appends to an empty history as its own message', () => {
		const messages = appendStreamChunk([], Role.user, 'hello');
		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatchObject({role: Role.user, content: 'hello'});
	});

	test('merges into the trailing message of the same role', () => {
		const first = appendStreamChunk([], ContentType.content, 'he');
		const second = appendStreamChunk(first, ContentType.content, 'llo');
		expect(second).toHaveLength(1);
		expect(second[0]?.content).toBe('hello');
	});

	test('a different role starts a new message', () => {
		const first = appendStreamChunk([], ContentType.content, 'answer');
		const second = appendStreamChunk(
			first,
			ContentType.reasoning_content,
			'thought',
		);
		expect(second).toHaveLength(2);
		expect(second[1]).toMatchObject({
			role: ContentType.reasoning_content,
			content: 'thought',
		});
	});

	test('never mutates the history it was given', () => {
		const original: ChatMessage[] = [
			{role: ContentType.content, content: 'a', createdAt: 1},
		];
		const next = appendStreamChunk(original, ContentType.content, 'b');
		expect(original[0]?.content).toBe('a');
		expect(next[0]?.content).toBe('ab');
		expect(next[0]).not.toBe(original[0]);
	});
});

describe('iteration merge (content/reasoning interleaved)', () => {
	test('content, reasoning, content collapses to one content entry and one reasoning entry', () => {
		const first = appendStreamChunk([], ContentType.content, 'All');
		const second = appendStreamChunk(
			first,
			ContentType.reasoning_content,
			'\n',
		);
		const third = appendStreamChunk(
			second,
			ContentType.content,
			' checks pass.',
		);
		expect(third).toHaveLength(2);
		expect(third[0]?.role).toBe(ContentType.content);
		expect(third[0]?.content).toBe('All checks pass.');
		expect(third[1]?.role).toBe(ContentType.reasoning_content);
		expect(third[1]?.content).toBe('\n');
	});

	test('a tool-call batch between two content chunks keeps them split', () => {
		const first = appendStreamChunk([], ContentType.content, 'looked at');
		const second = appendStreamChunk(
			first,
			ContentType.tool_call,
			'{"id":"1","name":"read","arguments":{}}',
		);
		const third = appendStreamChunk(second, ContentType.content, ' the files');
		expect(third.map(message => message.role)).toEqual([
			ContentType.content,
			ContentType.tool_call,
			ContentType.content,
		]);
		expect(third[2]?.content).toBe(' the files');
	});

	test('a user message between two content chunks keeps them split', () => {
		const first = appendStreamChunk([], ContentType.content, 'part one');
		const second = appendStreamChunk(first, Role.user, 'interjected');
		const third = appendStreamChunk(second, ContentType.content, ' part two');
		expect(third.map(message => message.role)).toEqual([
			ContentType.content,
			Role.user,
			ContentType.content,
		]);
	});

	test('an error between two content chunks keeps them split', () => {
		const first = appendStreamChunk([], ContentType.content, 'before');
		const second = appendStreamChunk(first, ContentType.error, 'boom');
		const third = appendStreamChunk(second, ContentType.content, ' after');
		expect(third.map(message => message.role)).toEqual([
			ContentType.content,
			ContentType.error,
			ContentType.content,
		]);
	});

	test('a merged content entry keeps the createdAt of its first chunk', () => {
		const first = appendStreamChunk([], ContentType.content, 'All');
		const createdAt = first[0]?.createdAt;
		const third = appendStreamChunk(
			appendStreamChunk(first, ContentType.reasoning_content, '\n'),
			ContentType.content,
			' checks pass.',
		);
		expect(third[0]?.createdAt).toBe(createdAt);
	});

	test('the two content boxes of one iteration render as a single box after the merge', () => {
		const messages = appendStreamChunk(
			appendStreamChunk(
				appendStreamChunk([], ContentType.content, 'All'),
				ContentType.reasoning_content,
				'\n',
			),
			ContentType.content,
			' checks pass.',
		);
		const boxes = buildTranscriptBoxes(messages);
		expect(boxes).toEqual([
			{kind: 'reasoning', indices: [1]},
			{kind: 'content', indices: [0]},
		]);
	});
});

describe('render: content and reasoning merged across interleaved chunks', () => {
	test('"All" + reasoning "\\n" + " checks pass." produces one content line', () => {
		const messages = appendStreamChunk(
			appendStreamChunk(
				appendStreamChunk([], ContentType.content, 'All'),
				ContentType.reasoning_content,
				'\n',
			),
			ContentType.content,
			' checks pass.',
		);
		const viewport = buildViewPortMessages(messages, 120);
		const contentLines = viewport
			.filter(message => message.role === ContentType.content)
			.flatMap(message => message.lines);
		expect(contentLines).toHaveLength(1);
		expect(contentLines[0]?.content).toContain('All checks pass.');
	});
});
