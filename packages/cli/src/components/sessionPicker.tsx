import React from 'react';
import {Box, Text, useApp, useInput} from 'ink';
import {useTerminal} from '../hooks/useTerminal';
import {PADDING_APP} from '../layout';
import {
	MENU_DESCRIPTION,
	MENU_ROW_HIGHLIGHT,
	ERROR_TEXT,
	TEXT_WHITE,
} from '../theme';
import {
	currentProjectDirectory,
	formatAge,
	type SessionSummary,
} from '../commands/sessions';
import {
	buildSessionPickerLayout,
	filterSessionsByQuery,
	formatMatchCount,
	resolveSessionPickerWindow,
} from '../utils/sessionPicker';
import {truncateToWidth} from '../utils/slashMenuLayout';
import {
	applySearchEdit,
	createSearchState,
	type SearchState,
} from '../utils/sessionSearch';
import {resolvePickerAction} from '../utils/sessionPickerKeys';

/**
 * The session picker: what `babypanda` shows instead of a new session when the
 * directory already has some.
 *
 * It is a screen of its own rather than a mode of the app — the session
 * providers, the socket and the message history are only mounted once a
 * session is chosen, so nothing here runs against a session that does not
 * exist yet.
 */

/**
 * Rows the chrome around the list occupies: the header, the search row, the gap
 * under it, the gap above the footer and the footer itself. The list budget is
 * what is left, so the hint line is never the thing that falls off the bottom.
 */
const CHROME_ROWS = 5;

const FOOTER_HINTS =
	'↑↓ move · enter open · ctrl+n new · ctrl+l clear · ctrl+d delete · esc quit';

const SEARCH_PLACEHOLDER = 'Search sessions by name…';

/**
 * How long a delete confirmation stays armed. Deleting is destructive and
 * one keystroke away from an accident, so the first ctrl+d only asks; if the
 * user does not answer with a second ctrl+d in time, nothing happens.
 */
const DELETE_CONFIRM_MS = 3000;

export interface SessionPickerProps {
	/** Sessions of the current directory, most recently active first. */
	sessions: readonly SessionSummary[];
	/** Why the session list could not be read, when it could not be. */
	loadError?: string | null;
	/** Opens the session: the caller records the activity and mounts the app. */
	onOpen: (sessionId: string) => void | Promise<void>;
	/** Starts a fresh session, exactly as a bare `babypanda` always did. */
	onNewSession: () => void | Promise<void>;
	/**
	 * Deletes a session. The picker calls this and leaves the row removal to
	 * the caller: the list is re-rendered from the caller's props.
	 */
	onDelete: (sessionId: string) => void | Promise<void>;
	/**
	 * Called before the screen is left for good. The picker exits the process
	 * itself, so a host that has nothing to clean up can leave this out.
	 */
	onQuit?: () => void;
}

export function SessionPicker({
	sessions,
	loadError = null,
	onOpen,
	onNewSession,
	onDelete,
	onQuit,
}: SessionPickerProps) {
	const {exit} = useApp();
	const {rows, columns} = useTerminal();
	const [search, setSearch] = React.useState<SearchState>(createSearchState);
	// The index is stored beside the query it belongs to, so a new query
	// restarts the highlight at the top of the filtered list instead of
	// pointing at whatever now occupies the old index.
	const [selection, setSelection] = React.useState({query: '', index: 0});
	const [pending, setPending] = React.useState<'opening' | 'starting' | null>(
		null,
	);
	const [deleting, setDeleting] = React.useState(false);
	const [startError, setStartError] = React.useState<string | null>(null);
	// The session the next ctrl+d would delete, or null when no confirmation
	// is pending. The timer that disarms it lives in a ref: it must survive
	// re-renders without re-arming itself.
	const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(
		null,
	);
	const confirmDeleteTimer = React.useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);

	const clearDeleteConfirmation = React.useCallback(() => {
		if (confirmDeleteTimer.current != null) {
			clearTimeout(confirmDeleteTimer.current);
			confirmDeleteTimer.current = null;
		}
		setConfirmDeleteId(null);
	}, []);

	// A confirmation left armed when the screen goes away must not keep the
	// process alive or fire into an unmounted component.
	React.useEffect(
		() => () => {
			if (confirmDeleteTimer.current != null) {
				clearTimeout(confirmDeleteTimer.current);
			}
		},
		[],
	);

	const filtered = React.useMemo(
		() => filterSessionsByQuery(sessions, search.text),
		[sessions, search.text],
	);
	const selectedIndex =
		selection.query === search.text
			? Math.min(selection.index, Math.max(0, filtered.length - 1))
			: 0;

	const width = Math.max(1, columns - 2 * PADDING_APP);
	const layout = React.useMemo(
		() =>
			buildSessionPickerLayout(filtered, width, session =>
				formatAge(session.lastActiveAt ?? session.createdAt, Date.now()),
			),
		[filtered, width],
	);
	const listBudget = Math.max(1, rows - CHROME_ROWS);
	const window = resolveSessionPickerWindow(
		filtered.length,
		selectedIndex,
		listBudget,
	);

	const move = (delta: -1 | 1) => {
		if (filtered.length === 0) return;
		const next = (selectedIndex + delta + filtered.length) % filtered.length;
		setSelection({query: search.text, index: next});
	};

	const jump = (to: 'first' | 'last') => {
		if (filtered.length === 0) return;
		setSelection({
			query: search.text,
			index: to === 'first' ? 0 : filtered.length - 1,
		});
	};

	const startNewSession = async () => {
		if (pending) return;
		setPending('starting');
		setStartError(null);
		try {
			await onNewSession();
		} catch (error) {
			// The picker stays up: a failed start must not drop the user into a
			// half-built app, and the list they were looking at is still valid.
			setPending(null);
			setStartError(`Could not start a session: ${String(error)}`);
		}
	};

	const openSelected = async () => {
		if (pending) return;
		const session = filtered[selectedIndex];
		if (!session) return;
		setPending('opening');
		try {
			await onOpen(session.id);
		} catch (error) {
			setPending(null);
			setStartError(`Could not open ${session.name}: ${String(error)}`);
		}
	};

	const deleteSelected = async () => {
		if (pending || deleting) return;
		const session = filtered[selectedIndex];
		if (!session) return;

		if (confirmDeleteId !== session.id) {
			// First tap on this session: arm the confirmation instead of
			// deleting. A tap on a different session re-arms it there, so the
			// confirmation always follows the highlight.
			if (confirmDeleteTimer.current != null) {
				clearTimeout(confirmDeleteTimer.current);
			}
			setConfirmDeleteId(session.id);
			confirmDeleteTimer.current = setTimeout(() => {
				confirmDeleteTimer.current = null;
				setConfirmDeleteId(null);
			}, DELETE_CONFIRM_MS);
			return;
		}

		clearDeleteConfirmation();
		setDeleting(true);
		try {
			await onDelete(session.id);
		} catch (error) {
			setStartError(`Could not delete ${session.name}: ${String(error)}`);
		} finally {
			// The picker stays mounted after a delete, so the guard is only
			// held for the duration of the request.
			setDeleting(false);
		}
	};

	useInput((input, key) => {
		const action = resolvePickerAction(input, key);
		if (!action) return;

		// Any key other than the confirming ctrl+d disarms a pending delete,
		// and the key itself is then handled as usual.
		if (action.kind !== 'delete-session' && confirmDeleteId != null) {
			clearDeleteConfirmation();
		}

		switch (action.kind) {
			case 'quit':
				onQuit?.();
				exit();
				return;
			case 'move':
				move(action.delta);
				return;
			case 'jump':
				jump(action.to);
				return;
			case 'clear-search':
				setSearch(applySearchEdit(search, {kind: 'clear'}));
				return;
			case 'new-session':
				void startNewSession();
				return;
			case 'delete-session':
				void deleteSelected();
				return;
			case 'open':
				void openSelected();
				return;
			case 'edit':
				// While a session is being opened or started the keystrokes
				// belong to nobody: the screen is about to be replaced.
				if (pending) return;
				setSearch(current => applySearchEdit(current, action.edit));
		}
	});

	const directory = `Sessions in ${currentProjectDirectory()}`;
	const matchCount = formatMatchCount(filtered.length, sessions.length);
	// The directory gives way before the count does: a long path is context,
	// while "1 of 3" is the answer to the question the header exists for.
	const directoryWidth = Math.max(1, width - matchCount.length - 1);

	return (
		<Box
			flexDirection="column"
			width={columns}
			height={rows}
			paddingX={PADDING_APP}
		>
			<Box height={1} width={width} flexShrink={0}>
				<Text bold color={TEXT_WHITE}>
					{truncateToWidth(directory, directoryWidth)}
				</Text>
				<Box flexGrow={1} />
				<Text bold color={TEXT_WHITE}>
					{matchCount}
				</Text>
			</Box>

			<Box height={1} width={width} flexShrink={0}>
				<Text color={MENU_DESCRIPTION}>{'› '}</Text>
				{search.text.length === 0 && <Text dimColor>{SEARCH_PLACEHOLDER}</Text>}
				{search.text.length > 0 && (
					<Text>{renderWithCursor(search.text, search.cursor)}</Text>
				)}
			</Box>

			<Box height={1} width={width} flexShrink={0} />

			<Box flexDirection="column" width={width} flexShrink={0}>
				{loadError != null && (
					<Text color={ERROR_TEXT}>
						{`Could not read the session list: ${loadError}`}
					</Text>
				)}
				{startError != null && <Text color={ERROR_TEXT}>{startError}</Text>}
				{pending === 'starting' && <Text dimColor>Starting session…</Text>}
				{pending === 'opening' && <Text dimColor>Opening session…</Text>}
				{deleting && <Text dimColor>Deleting…</Text>}
				{confirmDeleteId != null && (
					<Text color={ERROR_TEXT}>Press ctrl+d again to confirm delete</Text>
				)}
				{pending == null && loadError == null && filtered.length === 0 && (
					<Text dimColor>{`No sessions match “${search.text.trim()}”`}</Text>
				)}
				{pending == null &&
					loadError == null &&
					layout.rows.slice(window.start, window.end).map((row, offset) => {
						const isSelected = window.start + offset === selectedIndex;
						return (
							<Box
								key={row.session.id}
								height={1}
								width={width}
								flexShrink={0}
								backgroundColor={isSelected ? MENU_ROW_HIGHLIGHT : undefined}
							>
								<Text
									color={isSelected ? TEXT_WHITE : undefined}
									bold={isSelected}
								>
									{row.line}
								</Text>
							</Box>
						);
					})}
			</Box>

			<Box height={1} width={width} flexShrink={0} />
			<Box height={1} width={width} flexShrink={0}>
				<Text dimColor>{FOOTER_HINTS}</Text>
			</Box>
		</Box>
	);
}

/**
 * Splits the query at the cursor so the character under it is drawn in inverse
 * video, the way the prompt box draws its own cursor.
 */
function renderWithCursor(text: string, cursor: number): React.ReactNode {
	const bounded = Math.max(0, Math.min(cursor, text.length));
	const before = text.slice(0, bounded);
	const at = text.slice(bounded, bounded + 1);
	const after = text.slice(bounded + 1);

	return (
		<>
			{before}
			<Text inverse>{at || ' '}</Text>
			{after}
		</>
	);
}
