import React from 'react';
import {Box, Text} from 'ink';
import {RespondingActivity} from './respondingActivity';

export interface RespondingStatusProps {
	/** A response is streaming, so the activity is shown at all. */
	responding: boolean;
	/** `Compacting` / `Awaiting permission` / `Responding` (see activityLabel). */
	statusLabel: string;
	/**
	 * Names the agent's current activity (see activitySignature). The verb
	 * rotates whenever this changes.
	 */
	activityKey: string;
}

/**
 * The single row that sits just above the prompt box.
 *
 * It is pure composition — no activity or view logic of its own. `RespondingActivity`
 * says what the run is doing.
 */
export function RespondingStatus({
	responding,
	statusLabel,
	activityKey,
}: RespondingStatusProps) {
	return (
		<Box flexDirection="row" height={1} flexShrink={0} overflow="hidden">
			<RespondingActivity
				responding={responding}
				statusLabel={statusLabel}
				activityKey={activityKey}
			/>
		</Box>
	);
}
