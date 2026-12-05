import {describe, expect, mock, test} from 'bun:test';
import {ContentType, Role} from '@baby-panda/types';

// The service imports the server app for its fetches; this test only exercises
// the pure history rebuild, so the server module is stubbed out.
mock.module('@baby-panda/server', () => {
	const app = {
		fetch: async () => new Response('[]', {status: 200}),
	};
	return {
		default: app,
		app,
		getServerPort: () => 3500,
	};
});

const {buildChatMessages} = await import('./requests');
const {decodeToolCallBatch} = await import('../types');

function assistantToolCalls() {
	return [
		{
			role: 'assistant',
			content: '',
			reasoning_content: '',
			tool_calls: [
				{
					index: 0,
					id: 'call-1',
					type: 'function',
					function: {
						name: 'read',
						arguments: JSON.stringify({path: 'README.md'}),
					},
				},
				{
					index: 1,
					id: 'call-2',
					type: 'function',
					function: {
						name: 'grep',
						arguments: JSON.stringify({path: '.', pattern: 'TODO'}),
					},
				},
			],
		},
	];
}

function toolCallBatch(messages: ReturnType<typeof buildChatMessages>) {
	const entry = messages.find(
		message => message.role === ContentType.tool_call,
	);
	expect(entry).toBeDefined();
	const batch = decodeToolCallBatch(entry!.content);
	expect(batch).not.toBeNull();
	return batch!;
}

describe('reloaded tool-call history', () => {
	test('tool calls without results are marked interrupted, not running', () => {
		const batch = toolCallBatch(buildChatMessages(assistantToolCalls()));

		expect(batch.calls).toHaveLength(2);
		for (const call of batch.calls) {
			expect(call.status).toBe('failed');
			expect(call.error).toBe('tool call interrupted');
		}
	});

	test('recorded results keep their status while missing results fail', () => {
		const batch = toolCallBatch(
			buildChatMessages([
				...assistantToolCalls(),
				{
					role: 'tool',
					tool_call_id: 'call-1',
					content: 'README contents',
					success: true,
				},
			]),
		);

		expect(batch.calls[0]?.status).toBe('done');
		expect(batch.calls[0]?.error).toBeUndefined();
		expect(batch.calls[1]?.status).toBe('failed');
		expect(batch.calls[1]?.error).toBe('tool call interrupted');
	});
});

describe('tool-result user rows (isToolResult)', () => {
	test('a user row flagged as a tool result is not rendered as a user bubble', () => {
		const rows = [
			{
				role: 'user',
				isToolResult: true,
				content: [
					{type: 'text', text: '[view_image] /tmp/screenshot.png'},
					{type: 'image', image: 'data:image/png;base64,AAA='},
				],
			},
		];

		expect(buildChatMessages(rows)).toEqual([]);
	});

	test('a real user message renders as a user bubble', () => {
		const messages = buildChatMessages([
			{role: 'user', content: 'what is in this image?'},
		]);

		expect(messages).toHaveLength(1);
		expect(messages[0]!.content).toBe('what is in this image?');
	});

	test('rows written before the isToolResult flag existed still render', () => {
		const messages = buildChatMessages([
			{
				role: 'user',
				content: [
					{type: 'text', text: '[image: image-1.png]'},
					{type: 'image', image: 'data:image/png;base64,AAA='},
				],
			},
		]);

		expect(messages).toHaveLength(1);
		expect(messages[0]!.role).toBe(Role.user);
	});
});
