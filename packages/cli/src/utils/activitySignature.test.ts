import {describe, expect, test} from 'bun:test';
import {ContentType, Role} from '@baby-panda/types';
import {activitySignature} from './activitySignature';
import {encodeToolCallBatch, type ChatMessage} from '../types';

function message(role: ChatMessage['role'], content = ''): ChatMessage {
	return {role, content, createdAt: 0};
}

function toolMessage(batchId: string): ChatMessage {
	return message(
		ContentType.tool_call,
		encodeToolCallBatch({id: batchId, createdAt: 0, calls: []}),
	);
}

describe('activitySignature', () => {
	test('an empty history has no activity', () => {
		expect(activitySignature([])).toBe('none');
	});

	test('a history with only the user prompt has no agent activity', () => {
		expect(activitySignature([message(Role.user, 'hi')])).toBe('none');
	});

	test('trailing prose reads as content', () => {
		expect(activitySignature([message(ContentType.content, 'hello')])).toBe(
			'content',
		);
	});

	test('a persisted assistant row reads as content', () => {
		expect(activitySignature([message(Role.assistant, 'hello')])).toBe(
			'content',
		);
	});

	test('trailing thinking reads as reasoning', () => {
		expect(
			activitySignature([message(ContentType.reasoning_content, 'hmm')]),
		).toBe('reasoning');
	});

	test('a tool batch reads as that batch id', () => {
		expect(activitySignature([toolMessage('tool-42')])).toBe('tool:tool-42');
	});

	test('two different tool batches read as different activities', () => {
		expect(activitySignature([toolMessage('a')])).not.toBe(
			activitySignature([toolMessage('b')]),
		);
	});

	test('the same tool batch reads as the same activity', () => {
		expect(activitySignature([toolMessage('a')])).toBe(
			activitySignature([toolMessage('a')]),
		);
	});

	test('switching between prose and thinking changes the signature', () => {
		const prose = activitySignature([message(ContentType.content, 'x')]);
		const thinking = activitySignature([
			message(ContentType.reasoning_content, 'x'),
		]);
		expect(prose).not.toBe(thinking);
	});

	test('the user prompt does not rotate the verb on its own', () => {
		// The user's message is skipped, so the signature still names the last
		// piece of agent work.
		const history = [
			message(ContentType.content, 'answer'),
			message(Role.user, 'next question'),
		];
		expect(activitySignature(history)).toBe('content');
	});

	test('only the most recent agent message counts', () => {
		const history = [
			message(ContentType.reasoning_content, 'think'),
			message(ContentType.content, 'speak'),
		];
		expect(activitySignature(history)).toBe('content');
	});
});
