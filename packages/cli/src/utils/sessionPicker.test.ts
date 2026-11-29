import {describe, expect, test} from 'bun:test';
import {
	buildSessionPickerLayout,
	filterSessionsByQuery,
	formatMatchCount,
	resolveSessionPickerWindow,
} from './sessionPicker';
import type {SessionSummary} from '../commands/sessions';

function session(
	id: string,
	name: string,
	overrides: Partial<SessionSummary> = {},
): SessionSummary {
	return {
		id,
		createdAt: 0,
		parentSessionId: null,
		messagesCount: 0,
		tokensInContextWindow: 0,
		name,
		lastActiveAt: 0,
		...overrides,
	};
}

const SESSIONS = [
	session('01M77HWGB50QE8H3MTHFGPC4XY', 'untitled-2'),
	session('01M76GD4617ZTSHNMWRWZ322Z0', 'refactor auth'),
	session('01M77HPPYHNZDYZTCHAXVMPF6B', 'fix-login-bug'),
];

describe('filterSessionsByQuery', () => {
	test('an empty query keeps every session', () => {
		expect(filterSessionsByQuery(SESSIONS, '')).toHaveLength(3);
	});

	test('a whitespace-only query keeps every session', () => {
		expect(filterSessionsByQuery(SESSIONS, ' ')).toHaveLength(3);
	});

	test('matching ignores case', () => {
		expect(
			filterSessionsByQuery(SESSIONS, 'REFACTOR').map(item => item.name),
		).toEqual(['refactor auth']);
	});

	test('a query matches anywhere in the name, not only its start', () => {
		expect(
			filterSessionsByQuery(SESSIONS, 'login').map(item => item.name),
		).toEqual(['fix-login-bug']);
	});

	test('several sessions can match one query', () => {
		expect(filterSessionsByQuery(SESSIONS, '-').map(item => item.name)).toEqual(
			['untitled-2', 'fix-login-bug'],
		);
	});

	test('an id is never matched, only a name', () => {
		expect(filterSessionsByQuery(SESSIONS, '01M77')).toEqual([]);
	});

	test('the input list is left untouched', () => {
		const input = [...SESSIONS];
		filterSessionsByQuery(input, 'auth');
		expect(input).toHaveLength(3);
	});
});

describe('buildSessionPickerLayout', () => {
	const formatLastActive = () => '3h ago';

	test('every row carries position, name, id and last activity', () => {
		const {rows} = buildSessionPickerLayout(SESSIONS, 100, formatLastActive);
		expect(rows).toHaveLength(3);
		expect(rows[0]!.position).toBe(1);
		expect(rows[0]!.line).toContain('untitled-2');
		expect(rows[0]!.line).toContain('01M77HWGB50QE8H3MTHFGPC4XY');
		expect(rows[0]!.line).toContain('3h ago');
	});

	test('columns line up across rows', () => {
		const {rows} = buildSessionPickerLayout(SESSIONS, 100, formatLastActive);
		const idColumns = rows.map(row => row.line.indexOf('01M'));
		expect(new Set(idColumns).size).toBe(1);
		const lastActiveColumns = rows.map(row => row.line.indexOf('3h ago'));
		expect(new Set(lastActiveColumns).size).toBe(1);
	});

	test('a name too long for its column is cut with an ellipsis', () => {
		const long = session('01M77HWGB50QE8H3MTHFGPC4XY', 'a'.repeat(80));
		const {rows, nameWidth} = buildSessionPickerLayout(
			[long],
			60,
			formatLastActive,
		);
		expect(rows[0]!.line).toContain('…');
		// the row never grows past the columns it was given
		expect(rows[0]!.line.length).toBeLessThanOrEqual(60);
		expect(nameWidth).toBeLessThan(80);
	});

	test('a narrow terminal cuts the id before it cuts the name away', () => {
		const {rows, idWidth} = buildSessionPickerLayout(
			SESSIONS,
			40,
			formatLastActive,
		);
		expect(idWidth).toBeLessThan(26);
		// The id keeps its head, which is enough to resume with `babypanda open`
		expect(rows[0]!.line).toContain('01M77HW');
	});

	test('the last-active column is only as wide as its widest value', () => {
		const wide = buildSessionPickerLayout(
			SESSIONS,
			100,
			() => '2026-11-17 10:00',
		);
		const narrow = buildSessionPickerLayout(SESSIONS, 100, () => '5m ago');
		expect(wide.lastActiveWidth).toBe(16);
		// never narrower than "just now", which would otherwise be cut
		expect(narrow.lastActiveWidth).toBe(8);
	});
});

describe('resolveSessionPickerWindow', () => {
	test('an empty list shows nothing', () => {
		expect(resolveSessionPickerWindow(0, 0, 10)).toEqual({start: 0, end: 0});
	});

	test('a zero budget shows nothing', () => {
		expect(resolveSessionPickerWindow(5, 2, 0)).toEqual({start: 0, end: 0});
	});

	test('a list shorter than the budget is shown whole', () => {
		expect(resolveSessionPickerWindow(3, 1, 10)).toEqual({start: 0, end: 3});
	});

	test('the window follows the selection', () => {
		expect(resolveSessionPickerWindow(20, 10, 5)).toEqual({start: 8, end: 13});
	});

	test('the window never scrolls past either end', () => {
		expect(resolveSessionPickerWindow(20, 0, 5)).toEqual({start: 0, end: 5});
		expect(resolveSessionPickerWindow(20, 19, 5)).toEqual({start: 15, end: 20});
	});

	test('an out-of-range selection is clamped rather than trusted', () => {
		expect(resolveSessionPickerWindow(4, 99, 2)).toEqual({start: 2, end: 4});
	});
});

describe('formatMatchCount', () => {
	test('counts the matches against the whole list', () => {
		expect(formatMatchCount(3, 12)).toBe('3 of 12 sessions');
	});

	test('a single session is singular', () => {
		expect(formatMatchCount(1, 1)).toBe('1 of 1 session');
	});
});
