import {getSessionsByProjectDirectory} from '@baby-panda/db';
import {
	currentProjectDirectory,
	matchSession,
	sortByLastActive,
	type SessionSummary,
} from './sessions';

/** Sessions recorded for the current working directory, most recently active first. */
export async function getProjectSessions(): Promise<SessionSummary[]> {
	const rows = await getSessionsByProjectDirectory(currentProjectDirectory());
	return sortByLastActive(
		rows.map(row => ({
			id: row.id,
			createdAt: row.createdAt,
			parentSessionId: row.parentSessionId,
			messagesCount: row.messagesCount,
			tokensInContextWindow: row.tokensInContextWindow,
			name: row.name,
			// A row written by a process that predates the backfill has no
			// recorded activity, so its creation time stands in for it.
			lastActiveAt: row.lastActiveAt ?? row.createdAt,
		})),
	);
}

/** `matchSession` against the sessions of the current working directory. */
export async function resolveSession(reference: string) {
	return matchSession(await getProjectSessions(), reference);
}
