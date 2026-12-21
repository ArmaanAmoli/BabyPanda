import type {Key} from 'ink';
import type {SearchEdit} from './sessionSearch';

/**
 * What a keypress means to the session picker.
 *
 * The picker owns one `useInput`, so every key is resolved here exactly once
 * and in a fixed order: the keys that act on the list are decided before the
 * ones that edit the search field, which is what lets `N` mean "new session"
 * even though the field is focused and would otherwise insert it.
 */
export type PickerAction =
	| {kind: 'move'; delta: -1 | 1}
	| {kind: 'jump'; to: 'first' | 'last'}
	| {kind: 'open'}
	| {kind: 'new-session'}
	| {kind: 'delete-session'}
	| {kind: 'clear-search'}
	| {kind: 'quit'}
	| {kind: 'edit'; edit: SearchEdit};

const CONTROL_COMBINATIONS: Record<string, SearchEdit> = {
	u: {kind: 'delete-to-line-start'},
	k: {kind: 'delete-to-line-end'},
	w: {kind: 'word-backward'},
	z: {kind: 'undo'},
	y: {kind: 'redo'},
};

/**
 * Resolves one keypress, or `null` when the picker has no use for it.
 *
 * A paste arrives as one multi-character chunk; it is inserted as text with
 * its newlines turned into spaces, because a search query is one line by
 * definition and a literal newline would break the row it sits on.
 */
export function resolvePickerAction(
	input: string,
	key: Key,
): PickerAction | null {
	if (key.ctrl && input === 'c') return {kind: 'quit'};
	if (key.escape) return {kind: 'quit'};
	if (key.ctrl && input === 'l') return {kind: 'clear-search'};
	// Ctrl+N rather than N: a search field owns every printable character, and
	// a capital N is a perfectly reasonable thing to look for.
	if (key.ctrl && input === 'n') return {kind: 'new-session'};
	if (key.ctrl && input === 'd') return {kind: 'delete-session'};

	if (key.upArrow) return {kind: 'move', delta: -1};
	if (key.downArrow) return {kind: 'move', delta: 1};
	if (key.pageUp) return {kind: 'jump', to: 'first'};
	if (key.pageDown) return {kind: 'jump', to: 'last'};
	if (key.return) return {kind: 'open'};

	if (key.backspace) return {kind: 'edit', edit: {kind: 'backspace'}};
	if (key.delete) return {kind: 'edit', edit: {kind: 'delete'}};
	if (key.leftArrow) return {kind: 'edit', edit: {kind: 'left'}};
	if (key.rightArrow) return {kind: 'edit', edit: {kind: 'right'}};
	if (key.home) return {kind: 'edit', edit: {kind: 'line-start'}};
	if (key.end) return {kind: 'edit', edit: {kind: 'line-end'}};

	if (key.ctrl) {
		const edit = CONTROL_COMBINATIONS[input];
		// Every other control combination belongs to somebody else.
		return edit ? {kind: 'edit', edit} : null;
	}

	// A bare meta keypress is a terminal shortcut, not search text.
	if (key.meta || key.tab) return null;

	if (input.length === 0) return null;
	const text = input.replaceAll('\r\n', ' ').replaceAll(/[\n\r]/g, ' ');
	return {kind: 'edit', edit: {kind: 'insert', text}};
}
