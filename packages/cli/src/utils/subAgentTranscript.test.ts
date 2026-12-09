import {describe, expect, test} from 'bun:test';
import {ContentType} from '@baby-panda/types';
import type {
	SubAgentEvent,
	WsToolCallRequest,
	WsToolResultEvent,
} from '@baby-panda/types';
import {decodeToolCallBatch} from '../types';
import {applySubAgentEvent, type SubAgentState} from './subAgentTranscript';

function event(
	overrides: Partial<SubAgentEvent> & Pick<SubAgentEvent, 'event'>,
): SubAgentEvent {
	return {
		callId: 'call-1',
		name: 'auth-map',
		purpose: 'Explore',
		...overrides,
	} as SubAgentEvent;
}

function toolCall(id: string): WsToolCallRequest {
	return {id, name: 'read', arguments: {path: 'src/index.ts'}};
}

function toolResult(id: string, success = true): WsToolResultEvent {
	return {id, name: 'read', success};
}

/** Runs a list of events over an empty store, the way the socket feeds them. */
function run(events: SubAgentEvent[]): SubAgentState[] {
	return events.reduce(applySubAgentEvent, [] as SubAgentState[]);
}

describe('applySubAgentEvent', () => {
	test('start opens an entry whose first message is the prompt', () => {
		const [subagent] = run([
			event({event: 'start', prompt: 'Map the auth flow.'}),
		]);
		expect(subagent?.name).toBe('auth-map');
		expect(subagent?.purpose).toBe('Explore');
		expect(subagent?.status).toBe('running');
		expect(subagent?.messages).toHaveLength(1);
		expect(subagent?.messages[0]).toMatchObject({
			role: 'user',
			content: 'Map the auth flow.',
		});
	});

	test('a repeated start keeps the transcript already collected', () => {
		const state = run([
			event({event: 'start', prompt: 'Map the auth flow.'}),
			event({event: 'content', content: 'partial'}),
			event({event: 'start', prompt: 'Map the auth flow.'}),
		]);
		expect(state).toHaveLength(1);
		expect(state[0]?.messages).toHaveLength(2);
	});

	test('content and reasoning chunks merge into their own messages', () => {
		const [subagent] = run([
			event({event: 'start', prompt: 'Map the auth flow.'}),
			event({event: 'reasoning_content', content: 'think '}),
			event({event: 'reasoning_content', content: 'more'}),
			event({event: 'content', content: 'The entry '}),
			event({event: 'content', content: 'point is src/index.ts.'}),
		]);
		expect(
			subagent?.messages.map(message => [message.role, message.content]),
		).toEqual([
			['user', 'Map the auth flow.'],
			[ContentType.reasoning_content, 'think more'],
			[ContentType.content, 'The entry point is src/index.ts.'],
		]);
	});

	test('a tool call becomes a batch and its result settles the call', () => {
		const [subagent] = run([
			event({event: 'start', prompt: 'Map the auth flow.'}),
			event({event: 'tool_call', toolCalls: [toolCall('read-1')]}),
			event({event: 'tool_result', toolResult: toolResult('read-1')}),
		]);
		const batch = decodeToolCallBatch(subagent?.messages[1]?.content ?? '');
		expect(batch?.calls).toHaveLength(1);
		expect(batch?.calls[0]).toMatchObject({
			id: 'read-1',
			name: 'read',
			status: 'done',
		});
	});

	test('a failed tool result records the error on the call', () => {
		const [subagent] = run([
			event({event: 'start', prompt: 'Map the auth flow.'}),
			event({event: 'tool_call', toolCalls: [toolCall('read-1')]}),
			event({
				event: 'tool_result',
				toolResult: {
					id: 'read-1',
					name: 'read',
					success: false,
					error: 'no such file',
				},
			}),
		]);
		const batch = decodeToolCallBatch(subagent?.messages[1]?.content ?? '');
		expect(batch?.calls[0]).toMatchObject({
			status: 'failed',
			error: 'no such file',
		});
	});

	test('an error becomes its own message, and content after it starts a new one', () => {
		const [subagent] = run([
			event({event: 'start', prompt: 'Map the auth flow.'}),
			event({event: 'error', content: 'request failed'}),
			event({event: 'content', content: 'recovered'}),
		]);
		expect(
			subagent?.messages.map(message => [message.role, message.content]),
		).toEqual([
			['user', 'Map the auth flow.'],
			[ContentType.error, 'request failed'],
			[ContentType.content, 'recovered'],
		]);
	});

	test('end marks the run done and settles a call that never got a result', () => {
		const [subagent] = run([
			event({event: 'start', prompt: 'Map the auth flow.'}),
			event({event: 'tool_call', toolCalls: [toolCall('read-1')]}),
			event({event: 'end', success: true}),
		]);
		expect(subagent?.status).toBe('done');
		expect(subagent?.endedAt).not.toBeNull();
		const batch = decodeToolCallBatch(subagent?.messages[1]?.content ?? '');
		expect(batch?.calls[0]).toMatchObject({
			status: 'failed',
			error: 'no result recorded',
		});
	});

	test('end with success false marks the run failed', () => {
		const [subagent] = run([
			event({event: 'start', prompt: 'Map the auth flow.'}),
			event({event: 'end', success: false, error: 'request failed'}),
		]);
		expect(subagent?.status).toBe('failed');
	});

	test('two subagents are tracked apart, in spawn order', () => {
		const state = run([
			event({
				event: 'start',
				prompt: 'first',
				callId: 'call-1',
				name: 'auth-map',
			}),
			event({
				event: 'start',
				prompt: 'second',
				callId: 'call-2',
				name: 'db-review',
			}),
			event({event: 'content', content: 'one', callId: 'call-1'}),
			event({event: 'content', content: 'two', callId: 'call-2'}),
		]);
		expect(state.map(entry => entry.name)).toEqual(['auth-map', 'db-review']);
		expect(state[0]?.messages.at(-1)?.content).toBe('one');
		expect(state[1]?.messages.at(-1)?.content).toBe('two');
	});

	test('an event arriving before its start still lands in its own entry', () => {
		const [subagent] = run([event({event: 'content', content: 'early chunk'})]);
		expect(subagent?.callId).toBe('call-1');
		expect(subagent?.messages.at(-1)?.content).toBe('early chunk');
	});

	test('a payload without content is ignored rather than emptying a message', () => {
		const state = run([
			event({event: 'start', prompt: 'Map the auth flow.'}),
			event({event: 'content', content: 'answer'}),
			event({event: 'content'}),
		]);
		expect(state[0]?.messages).toHaveLength(2);
		expect(state[0]?.messages.at(-1)?.content).toBe('answer');
	});
});
