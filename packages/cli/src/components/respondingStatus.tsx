import React from 'react';
import {Box, Text} from 'ink';
import {RespondingActivity} from './respondingActivity';
import {ViewSelectorRow} from './viewSelectorRow';
import {
	hasMultipleViews,
	type ViewId,
	type ViewOption,
} from '../utils/viewSelector';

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
	/** `main` plus one option per running subagent. */
	viewOptions: ViewOption[];
	/** The view the selector is offering. */
	pendingView: ViewId;
	/** True while the arrows and Enter belong to the view selector. */
	selectorActive: boolean;
	/** Turn start time (epoch ms) for the bracket timer. */
	turnStartTime?: number;
	/** Current output token count for the bracket. */
	turnOutputTokens?: number;
}

/**
 * The single row that sits just above the prompt box.
 *
 * It is pure composition — no activity or view logic of its own. On the left,
 * `RespondingActivity` says what the run is doing; directly to its right, once
 * there is more than the parent transcript to look at, `ViewSelectorRow` offers
 * the subagent view. Keeping the row layout in one place means the app and its
 * tests share a single definition of "the view sits just to the right of the
 * activity".
 */
export function RespondingStatus({
	responding,
	statusLabel,
	activityKey,
	viewOptions,
	pendingView,
	selectorActive,
	turnStartTime,
	turnOutputTokens,
}: RespondingStatusProps) {
	const showView = hasMultipleViews(viewOptions);

	return (
		<Box flexDirection="row" height={1} flexShrink={0} overflow="hidden">
			<RespondingActivity
				responding={responding}
				statusLabel={statusLabel}
				activityKey={activityKey}
				turnStartTime={turnStartTime}
				turnOutputTokens={turnOutputTokens}
			/>
			{responding && showView && <Text> </Text>}
			{showView && (
				<ViewSelectorRow
					viewOptions={viewOptions}
					pendingView={pendingView}
					selectorActive={selectorActive}
				/>
			)}
		</Box>
	);
}
