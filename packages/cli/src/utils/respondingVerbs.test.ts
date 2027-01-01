import {describe, expect, test} from 'bun:test';
import {RESPONDING_VERBS} from './respondingVerbs';

describe('responding verbs', () => {
	test('the list is non-empty and every entry is a string', () => {
		expect(RESPONDING_VERBS.length).toBeGreaterThan(0);
		for (const verb of RESPONDING_VERBS) {
			expect(typeof verb).toBe('string');
			expect(verb.length).toBeGreaterThan(0);
		}
	});

	test('no verb is duplicated', () => {
		expect(new Set(RESPONDING_VERBS).size).toBe(RESPONDING_VERBS.length);
	});

	test('the roster and order are the historical list', () => {
		expect(RESPONDING_VERBS.length).toBe(187);
		expect(RESPONDING_VERBS[0]).toBe('Acclimating');
		expect(RESPONDING_VERBS[RESPONDING_VERBS.length - 1]).toBe('Wading');
		expect(RESPONDING_VERBS).toContain('Monsooning');
		expect(RESPONDING_VERBS).toContain('Basking');
		expect(RESPONDING_VERBS).toContain('Hibernating');
	});
});
