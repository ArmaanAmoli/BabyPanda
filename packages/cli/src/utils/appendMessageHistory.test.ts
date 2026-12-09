import {describe, expect, test} from 'bun:test';
import {ContentType, Role} from '@baby-panda/types';
import type {ChatMessage, MessagesContext} from '../types';
import {appendMessageHistory, appendStreamChunk} from './appendMessageHistory';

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
