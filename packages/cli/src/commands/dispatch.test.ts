import {describe, expect, test} from 'bun:test';
import {dispatchSystemCommand} from './index';

/**
 * Routing only. The cases that resolve a session id read the database, so they
 * are covered by the command tests; what matters here is which arguments reach
 * the terminal UI and which stop the process.
 */
describe('dispatchSystemCommand', () => {
	test('a bare babypanda reaches the terminal UI', async () => {
		expect(await dispatchSystemCommand([])).toEqual({kind: 'none'});
	});

	test('babypanda new asks for a fresh session, skipping the picker', async () => {
		expect(await dispatchSystemCommand(['new'])).toEqual({kind: 'new'});
	});

	test('--new is the flag form of new', async () => {
		expect(await dispatchSystemCommand(['--new'])).toEqual({kind: 'new'});
	});

	test('new takes no arguments', async () => {
		expect(await dispatchSystemCommand(['new', 'extra'])).toEqual({
			kind: 'exit',
			code: 1,
		});
	});

	test('a bare open is the picker, not a usage error', async () => {
		expect(await dispatchSystemCommand(['open'])).toEqual({kind: 'none'});
		expect(await dispatchSystemCommand(['resume'])).toEqual({kind: 'none'});
	});

	test('an unknown option is still reported', async () => {
		expect(await dispatchSystemCommand(['--nope'])).toEqual({
			kind: 'exit',
			code: 1,
		});
	});

	test('help still exits cleanly', async () => {
		expect(await dispatchSystemCommand(['help'])).toEqual({
			kind: 'exit',
			code: 0,
		});
	});
});
