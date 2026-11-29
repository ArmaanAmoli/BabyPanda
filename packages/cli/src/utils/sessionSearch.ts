/**
 * Editing state machine for the session picker's search field.
 *
 * The prompt box already implements this editing model — character-wise
 * cursor movement, `Ctrl+U`/`Ctrl+K`/`Ctrl+W` deletions, undo/redo — but it is
 * welded to `PromptValue`, image chips and a scrolling viewport, none of which
 * a one-line search field has. The rules live here instead, as plain data, so
 * the picker can offer the same key behaviour without inheriting the rest.
 */

/** Undo depth. A search field is never longer than a sentence. */
const UNDO_LIMIT = 100;

export interface SearchSnapshot {
	text: string;
	cursor: number;
}

export interface SearchState {
	text: string;
	cursor: number;
	undo: SearchSnapshot[];
	redo: SearchSnapshot[];
}

export type SearchEdit =
	| {kind: 'insert'; text: string}
	| {kind: 'backspace'}
	| {kind: 'delete'}
	| {kind: 'left'}
	| {kind: 'right'}
	| {kind: 'line-start'}
	| {kind: 'line-end'}
	| {kind: 'word-backward'}
	| {kind: 'delete-to-line-start'}
	| {kind: 'delete-to-line-end'}
	| {kind: 'undo'}
	| {kind: 'redo'}
	| {kind: 'clear'};

export function createSearchState(text = ''): SearchState {
	return {text, cursor: text.length, undo: [], redo: []};
}

/** UTF-16 length of the character ending at `offset`. */
function previousCharacterLength(text: string, offset: number): number {
	return Array.from(text.slice(0, offset)).at(-1)?.length ?? 0;
}

/** UTF-16 length of the character starting at `offset`. */
function nextCharacterLength(text: string, offset: number): number {
	return Array.from(text.slice(offset))[0]?.length ?? 0;
}

/** Offset where the word ending at `offset` begins. */
function wordStart(text: string, offset: number): number {
	let position = offset;
	while (position > 0 && /\s/.test(text[position - 1]!)) position--;
	while (position > 0 && !/\s/.test(text[position - 1]!)) position--;
	return position;
}

/** Applies one edit, returning the next state. The input is never mutated. */
export function applySearchEdit(
	state: SearchState,
	edit: SearchEdit,
): SearchState {
	const {text, cursor} = state;

	switch (edit.kind) {
		case 'insert': {
			if (edit.text.length === 0) return state;
			return commit(
				state,
				text.slice(0, cursor) + edit.text + text.slice(cursor),
				cursor + edit.text.length,
			);
		}

		case 'backspace': {
			if (cursor === 0) return state;
			const length = previousCharacterLength(text, cursor);
			return commit(
				state,
				text.slice(0, cursor - length) + text.slice(cursor),
				cursor - length,
			);
		}

		case 'delete': {
			const length = nextCharacterLength(text, cursor);
			if (length === 0) return state;
			return commit(
				state,
				text.slice(0, cursor) + text.slice(cursor + length),
				cursor,
			);
		}

		case 'left':
			return {
				...state,
				cursor: Math.max(0, cursor - previousCharacterLength(text, cursor)),
			};

		case 'right':
			return {
				...state,
				cursor: Math.min(
					text.length,
					cursor + nextCharacterLength(text, cursor),
				),
			};

		case 'line-start':
			return {...state, cursor: 0};

		case 'line-end':
			return {...state, cursor: text.length};

		case 'word-backward': {
			const start = wordStart(text, cursor);
			if (start === cursor) return state;
			return commit(state, text.slice(0, start) + text.slice(cursor), start);
		}

		case 'delete-to-line-start': {
			if (cursor === 0) return state;
			return commit(state, text.slice(cursor), 0);
		}

		case 'delete-to-line-end': {
			if (cursor === text.length) return state;
			return commit(state, text.slice(0, cursor), cursor);
		}

		case 'undo': {
			const previous = state.undo.at(-1);
			if (!previous) return state;
			return {
				text: previous.text,
				cursor: previous.cursor,
				undo: state.undo.slice(0, -1),
				// The most recent undo sits deepest in the stack, so redo
				// unwinds in the order the edits were made.
				redo: [...state.redo, {text, cursor}].slice(-UNDO_LIMIT),
			};
		}

		case 'redo': {
			const next = state.redo.at(-1);
			if (!next) return state;
			return {
				text: next.text,
				cursor: next.cursor,
				undo: [...state.undo, {text, cursor}].slice(-UNDO_LIMIT),
				redo: state.redo.slice(0, -1),
			};
		}

		case 'clear': {
			if (text.length === 0 && cursor === 0) return state;
			return commit(state, '', 0);
		}
	}
}

/** Records the pre-edit snapshot and drops the redo stack, as an editor does. */
function commit(state: SearchState, text: string, cursor: number): SearchState {
	return {
		text,
		cursor,
		undo: [...state.undo, {text: state.text, cursor: state.cursor}].slice(
			-UNDO_LIMIT,
		),
		redo: [],
	};
}
