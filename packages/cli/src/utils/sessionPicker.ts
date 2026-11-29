import {padEndToWidth, truncateToWidth} from './slashMenuLayout';
import {getDisplayWidth} from './promptLayout';
import type {SessionSummary} from '../commands/sessions';

/**
 * Pure logic behind the session picker: which sessions a query keeps, how a
 * row is laid out, and which slice of the list is on screen.
 *
 * Deliberately free of Ink and of the database, so the rules that decide what
 * the user sees can be exercised without a terminal.
 */

/** Columns of air between two row columns. */
const COLUMN_GAP = 2;

/** Widest the position column prints: two digits covers 99 sessions. */
const POSITION_COLUMN_WIDTH = 2;

/** A ULID is 26 characters, and the id is the one thing a row must not cut. */
const ID_COLUMN_WIDTH = 26;

/** Widest value the last-active column prints: `YYYY-MM-DD HH:mm`. */
const LAST_ACTIVE_COLUMN_WIDTH = 16;

/** Widest relative value: `just now`. Narrower ones must not be cut to fit. */
const LAST_ACTIVE_COLUMN_MIN = 8;

/** Below this the name column is not worth a column at all. */
const MIN_NAME_COLUMN_WIDTH = 6;

/** One row of the picker, already cut and padded to its column widths. */
export interface SessionPickerRow {
	session: SessionSummary;
	/** `1`-based position in the filtered list. */
	position: number;
	/** The whole row as one terminal line, columns aligned. */
	line: string;
}

export interface SessionPickerLayout {
	rows: SessionPickerRow[];
	nameWidth: number;
	idWidth: number;
	lastActiveWidth: number;
	/** Terminal columns the whole row occupies, gaps included. */
	width: number;
}

/**
 * Sessions whose name contains `query`, case-insensitively.
 *
 * An empty or whitespace-only query keeps every session, so the unfiltered
 * list is the same code path as the filtered one. Only the name is searched:
 * an id is not something a person types, and matching it would surface rows
 * the query was never about.
 */
export function filterSessionsByQuery(
	sessions: readonly SessionSummary[],
	query: string,
): SessionSummary[] {
	const needle = query.trim().toLowerCase();
	if (needle.length === 0) return [...sessions];
	return sessions.filter(session =>
		session.name.toLowerCase().includes(needle),
	);
}

/**
 * Lays the sessions out as fixed-width columns.
 *
 * The id and last-active columns are sized to their widest possible value and
 * the name takes whatever is left, so a long label is the only thing that ever
 * gets cut. On a terminal too narrow for all three, the id gives up its tail
 * first — a prefix is still enough to resume the session with
 * `babypanda open`.
 */
export function buildSessionPickerLayout(
	sessions: readonly SessionSummary[],
	availableWidth: number,
	formatLastActive: (session: SessionSummary) => string,
): SessionPickerLayout {
	// The column is only as wide as the widest value it actually prints, so a
	// list of sessions used minutes ago does not reserve sixteen columns for
	// "5m ago".
	const lastActiveWidth = Math.min(
		LAST_ACTIVE_COLUMN_WIDTH,
		Math.max(
			LAST_ACTIVE_COLUMN_MIN,
			...sessions.map(session => getDisplayWidth(formatLastActive(session))),
		),
	);

	const fixedWidth =
		POSITION_COLUMN_WIDTH +
		COLUMN_GAP * 3 +
		ID_COLUMN_WIDTH +
		lastActiveWidth +
		MIN_NAME_COLUMN_WIDTH;
	const idWidth =
		availableWidth >= fixedWidth
			? ID_COLUMN_WIDTH
			: Math.max(
					8,
					availableWidth -
						POSITION_COLUMN_WIDTH -
						COLUMN_GAP * 3 -
						lastActiveWidth -
						MIN_NAME_COLUMN_WIDTH,
				);
	const nameWidth = Math.max(
		1,
		availableWidth -
			POSITION_COLUMN_WIDTH -
			COLUMN_GAP * 3 -
			idWidth -
			lastActiveWidth,
	);

	const rows = sessions.map((session, index) => {
		const name = truncateToWidth(session.name, nameWidth);
		const id = truncateToWidth(session.id, idWidth);
		const lastActive = truncateToWidth(
			formatLastActive(session),
			lastActiveWidth,
		);
		return {
			session,
			position: index + 1,
			line: [
				String(index + 1).padStart(POSITION_COLUMN_WIDTH),
				padEndToWidth(name, nameWidth),
				padEndToWidth(id, idWidth),
				lastActive,
			].join(' '.repeat(COLUMN_GAP)),
		};
	});

	return {
		rows,
		nameWidth,
		idWidth,
		lastActiveWidth,
		width: nameWidth + idWidth + lastActiveWidth + COLUMN_GAP * 3,
	};
}

/**
 * Half-open range of rows on screen, keeping `selectedIndex` visible.
 *
 * The window is centred on the selection when there is room for it, and
 * clamped at the ends, so the highlight never sits on the first or last row
 * unless the list really is that short.
 */
export function resolveSessionPickerWindow(
	count: number,
	selectedIndex: number,
	limit: number,
): {start: number; end: number} {
	const budget = Math.max(0, limit);
	if (budget === 0 || count === 0) return {start: 0, end: 0};

	const selected = Math.max(0, Math.min(selectedIndex, count - 1));
	const visible = Math.min(count, budget);
	const start = Math.max(
		0,
		Math.min(selected - Math.floor(visible / 2), count - visible),
	);
	return {start, end: start + visible};
}

/** `3 of 12 sessions`, the count the header shows next to the directory. */
export function formatMatchCount(matched: number, total: number): string {
	const sessions = total === 1 ? 'session' : 'sessions';
	return `${matched} of ${total} ${sessions}`;
}
