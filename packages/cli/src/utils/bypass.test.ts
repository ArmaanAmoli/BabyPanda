import {describe, expect, test} from 'bun:test';
import {nextBypassPermissions} from './bypass';

describe('nextBypassPermissions', () => {
	test('flips off to on and on to off', () => {
		expect(nextBypassPermissions(false)).toBe(true);
		expect(nextBypassPermissions(true)).toBe(false);
	});

	test('two rapid invocations chain off the intended value, not a stale render', () => {
		// Simulates the ref chain in the app: each toggle feeds the previous
		// target, so back-to-back submissions before any re-render still
		// alternate instead of both computing `true`.
		const first = nextBypassPermissions(false);
		const second = nextBypassPermissions(first);
		expect([first, second]).toEqual([true, false]);
	});

	test('a run of rapid invocations alternates every time', () => {
		let current = false;
		const targets: boolean[] = [];
		for (let i = 0; i < 5; i += 1) {
			current = nextBypassPermissions(current);
			targets.push(current);
		}
		expect(targets).toEqual([true, false, true, false, true]);
	});
});
