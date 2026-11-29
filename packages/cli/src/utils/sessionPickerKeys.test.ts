import {describe, expect, test} from 'bun:test';
import type {Key} from 'ink';
import {resolvePickerAction} from './sessionPickerKeys';

/** A keypress with every flag off, as Ink reports one. */
function key(overrides: Partial<Key> = {}): Key {
	return {
		upArrow: false,
		downArrow: false,
		leftArrow: false,
		rightArrow: false,
		pageDown: false,
		pageUp: false,
		home: false,
		end: false,
		return: false,
		escape: false,
		ctrl: false,
		shift: false,
		tab: false,
		backspace: false,
		delete: false,
		meta: false,
		super: false,
		hyper: false,
		capsLock: false,
		numLock: false,
		...overrides,
	};
}

describe('resolvePickerAction', () => {
	test('ctrl+N starts a new session', () => {
		expect(resolvePickerAction('n', key({ctrl: true}))).toEqual({
			kind: 'new-session',
		});
	});

	test('both cases of n are search text', () => {
		expect(resolvePickerAction('n', key())).toEqual({
			kind: 'edit',
			edit: {kind: 'insert', text: 'n'},
		});
		expect(resolvePickerAction('N', key({shift: true}))).toEqual({
			kind: 'edit',
			edit: {kind: 'insert', text: 'N'},
		});
	});

	test('a shifted n is never the new-session key', () => {
		expect(resolvePickerAction('n', key({shift: true}))).toEqual({
			kind: 'edit',
			edit: {kind: 'insert', text: 'n'},
		});
	});

	test('arrows move the highlight', () => {
		expect(resolvePickerAction('', key({upArrow: true}))).toEqual({
			kind: 'move',
			delta: -1,
		});
		expect(resolvePickerAction('', key({downArrow: true}))).toEqual({
			kind: 'move',
			delta: 1,
		});
	});

	test('page up and page down jump to the ends of the list', () => {
		expect(resolvePickerAction('', key({pageUp: true}))).toEqual({
			kind: 'jump',
			to: 'first',
		});
		expect(resolvePickerAction('', key({pageDown: true}))).toEqual({
			kind: 'jump',
			to: 'last',
		});
	});

	test('enter opens the highlighted session', () => {
		expect(resolvePickerAction('', key({return: true}))).toEqual({
			kind: 'open',
		});
	});

	test('escape and ctrl+c quit', () => {
		expect(resolvePickerAction('', key({escape: true}))).toEqual({
			kind: 'quit',
		});
		expect(resolvePickerAction('c', key({ctrl: true}))).toEqual({kind: 'quit'});
	});

	test('ctrl+l clears the search field', () => {
		expect(resolvePickerAction('l', key({ctrl: true}))).toEqual({
			kind: 'clear-search',
		});
	});

	test('home and end move the cursor, not the highlight', () => {
		expect(resolvePickerAction('', key({home: true}))).toEqual({
			kind: 'edit',
			edit: {kind: 'line-start'},
		});
		expect(resolvePickerAction('', key({end: true}))).toEqual({
			kind: 'edit',
			edit: {kind: 'line-end'},
		});
	});

	test('the editing shortcuts match the prompt box', () => {
		expect(resolvePickerAction('u', key({ctrl: true}))).toEqual({
			kind: 'edit',
			edit: {kind: 'delete-to-line-start'},
		});
		expect(resolvePickerAction('k', key({ctrl: true}))).toEqual({
			kind: 'edit',
			edit: {kind: 'delete-to-line-end'},
		});
		expect(resolvePickerAction('w', key({ctrl: true}))).toEqual({
			kind: 'edit',
			edit: {kind: 'word-backward'},
		});
		expect(resolvePickerAction('z', key({ctrl: true}))).toEqual({
			kind: 'edit',
			edit: {kind: 'undo'},
		});
		expect(resolvePickerAction('y', key({ctrl: true}))).toEqual({
			kind: 'edit',
			edit: {kind: 'redo'},
		});
	});

	test('an unclaimed control combination is left alone', () => {
		expect(resolvePickerAction('a', key({ctrl: true}))).toBeNull();
	});

	test('a bare meta keypress or tab is left alone', () => {
		expect(resolvePickerAction('', key({meta: true}))).toBeNull();
		expect(resolvePickerAction('', key({tab: true}))).toBeNull();
	});

	test('a pasted chunk is inserted as one line of text', () => {
		expect(resolvePickerAction('fix\r\nlogin', key())).toEqual({
			kind: 'edit',
			edit: {kind: 'insert', text: 'fix login'},
		});
	});

	test('an empty keypress with no flags is left alone', () => {
		expect(resolvePickerAction('', key())).toBeNull();
	});
});
