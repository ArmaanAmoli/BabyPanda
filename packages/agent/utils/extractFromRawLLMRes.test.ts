import {describe, expect, test} from 'bun:test';
import {getContent} from './extractFromRawLLMRes';

function sseLine(delta: Record<string, unknown>): string {
	return JSON.stringify({choices: [{delta, finish_reason: null}]});
}

describe('getContent', () => {
	test('content: null and reasoning_content: null give empty strings', () => {
		const chunk = getContent(sseLine({content: null, reasoning_content: null}));
		expect(chunk.content).toBe('');
		expect(chunk.reasoning_content).toBe('');
	});

	test('non-string delta fields are treated as empty', () => {
		const chunk = getContent(sseLine({content: 42, reasoning_content: {text: 'x'}}));
		expect(chunk.content).toBe('');
		expect(chunk.reasoning_content).toBe('');
	});

	test('strings pass through unchanged', () => {
		const chunk = getContent(sseLine({content: 'answer', reasoning_content: 'thought'}));
		expect(chunk.content).toBe('answer');
		expect(chunk.reasoning_content).toBe('thought');
	});

	test('a delta carrying both fields returns both', () => {
		// the observed reasoning→content switch delta shape
		const chunk = getContent(sseLine({content: '3', reasoning_content: '.'}));
		expect(chunk.content).toBe('3');
		expect(chunk.reasoning_content).toBe('.');
	});
});
