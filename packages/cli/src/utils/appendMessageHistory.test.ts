import {describe, expect, test} from 'bun:test';
import {ContentType} from '@baby-panda/types';
import type {ChatMessage, MessagesContext} from '../types';
import {appendMessageHistory} from './appendMessageHistory';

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
