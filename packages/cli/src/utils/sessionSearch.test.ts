import {describe, expect, test} from 'bun:test';
import {
	applySearchEdit,
	createSearchState,
	type SearchEdit,
} from './sessionSearch';

function edit(edit: SearchEdit, start = '') {
	return applySearchEdit(createSearchState(start), edit);
}

describe('applySearchEdit', () => {
	test('text is inserted at the cursor, not appended', () => {
		const state = createSearchState('ac');
		const moved = applySearchEdit(state, {kind: 'left'});
		expect(applySearchEdit(moved, {kind: 'insert', text: 'b'})).toMatchObject({
			text: 'abc',
			cursor: 2,
		});
	});

	test('an empty insert changes nothing', () => {
		const state = createSearchState('abc');
		expect(applySearchEdit(state, {kind: 'insert', text: ''})).toBe(state);
	});

	test('backspace removes the character before the cursor', () => {
		expect(edit({kind: 'backspace'}, 'abc')).toMatchObject({
			text: 'ab',
			cursor: 2,
		});
	});

	test('backspace at the start changes nothing', () => {
		const state = applySearchEdit(createSearchState('abc'), {
			kind: 'line-start',
		});
		expect(applySearchEdit(state, {kind: 'backspace'})).toBe(state);
	});

	test('delete removes the character at the cursor', () => {
		const state = createSearchState('abc');
		const moved = applySearchEdit(applySearchEdit(state, {kind: 'left'}), {
			kind: 'left',
		});
		expect(applySearchEdit(moved, {kind: 'delete'})).toMatchObject({
			text: 'ac',
			cursor: 1,
		});
	});

	test('cursor movement is character-wise, so a surrogate pair stays intact', () => {
		// 'a' + an emoji (two UTF-16 units) + 'b'
		const state = createSearchState('a😀b');
		expect(state.cursor).toBe(4);
		const afterEmoji = applySearchEdit(state, {kind: 'left'});
		expect(afterEmoji.cursor).toBe(3);
		// backspacing from there removes the whole emoji, not half of it
		expect(applySearchEdit(afterEmoji, {kind: 'backspace'})).toMatchObject({
			text: 'ab',
			cursor: 1,
		});
	});

	test('line start and line end move the cursor to the edges', () => {
		const state = createSearchState('abc');
		expect(applySearchEdit(state, {kind: 'line-start'}).cursor).toBe(0);
		expect(applySearchEdit(state, {kind: 'line-end'}).cursor).toBe(3);
	});

	test('ctrl+w removes the word before the cursor', () => {
		expect(edit({kind: 'word-backward'}, 'fix login bug')).toMatchObject({
			text: 'fix login ',
			cursor: 10,
		});
	});

	test('ctrl+w takes the whitespace before the word with it', () => {
		// cursor sits between the space and the 'b' of 'bug'
		let state = createSearchState('fix login bug');
		for (let step = 0; step < 3; step += 1) {
			state = applySearchEdit(state, {kind: 'left'});
		}
		expect(state.cursor).toBe(10);
		expect(applySearchEdit(state, {kind: 'word-backward'})).toMatchObject({
			text: 'fix bug',
			cursor: 4,
		});
	});

	test('ctrl+u removes everything before the cursor', () => {
		const state = createSearchState('fix login');
		const moved = applySearchEdit(state, {kind: 'left'});
		expect(
			applySearchEdit(moved, {kind: 'delete-to-line-start'}),
		).toMatchObject({
			text: 'n',
			cursor: 0,
		});
	});

	test('ctrl+k removes everything after the cursor', () => {
		const state = createSearchState('fix login');
		const moved = applySearchEdit(state, {kind: 'line-start'});
		expect(applySearchEdit(moved, {kind: 'delete-to-line-end'})).toMatchObject({
			text: '',
			cursor: 0,
		});
	});

	test('undo and redo walk the edit history', () => {
		let state = createSearchState();
		state = applySearchEdit(state, {kind: 'insert', text: 'fix'});
		state = applySearchEdit(state, {kind: 'insert', text: ' login'});
		expect(state.text).toBe('fix login');

		state = applySearchEdit(state, {kind: 'undo'});
		expect(state.text).toBe('fix');
		state = applySearchEdit(state, {kind: 'undo'});
		expect(state.text).toBe('');

		state = applySearchEdit(state, {kind: 'redo'});
		expect(state.text).toBe('fix');
		state = applySearchEdit(state, {kind: 'redo'});
		expect(state.text).toBe('fix login');
	});

	test('a new edit drops the redo history', () => {
		let state = applySearchEdit(createSearchState(), {
			kind: 'insert',
			text: 'fix',
		});
		state = applySearchEdit(state, {kind: 'undo'});
		expect(state.text).toBe('');
		state = applySearchEdit(state, {kind: 'insert', text: 'other'});
		expect(applySearchEdit(state, {kind: 'redo'}).text).toBe('other');
	});

	test('undo with nothing to undo changes nothing', () => {
		const state = createSearchState('abc');
		expect(applySearchEdit(state, {kind: 'undo'})).toBe(state);
		expect(applySearchEdit(state, {kind: 'redo'})).toBe(state);
	});

	test('clearing empties the field and can be undone', () => {
		const state = createSearchState('fix login');
		const cleared = applySearchEdit(state, {kind: 'clear'});
		expect(cleared).toMatchObject({text: '', cursor: 0});
		expect(applySearchEdit(cleared, {kind: 'undo'}).text).toBe('fix login');
	});

	test('clearing an empty field changes nothing', () => {
		const state = createSearchState();
		expect(applySearchEdit(state, {kind: 'clear'})).toBe(state);
	});
});
