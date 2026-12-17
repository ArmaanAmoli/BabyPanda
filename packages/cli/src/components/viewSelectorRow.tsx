import React from 'react';
import {Text} from 'ink';
import {TEXT_WHITE} from '../theme';
import {viewLabel, type ViewId, type ViewOption} from '../utils/viewSelector';

export interface ViewSelectorRowProps {
	/** `main` plus one option per running subagent. */
	viewOptions: ViewOption[];
	/** The view the selector is offering. */
	pendingView: ViewId;
	/** True while the arrows and Enter belong to the view selector. */
	selectorActive: boolean;
}

/**
 * The subagent view selector: the view currently offered, plus the arrow/Enter
 * hint for as long as those keys belong to the selector rather than to the
 * prompt editor. The hint lives here, beside the selector it describes, rather
 * than in the activity row.
 */
export function ViewSelectorRow({
	viewOptions,
	pendingView,
	selectorActive,
}: ViewSelectorRowProps) {
	return (
		<Text wrap="truncate">
			<Text dimColor>view: </Text>
			<Text color={TEXT_WHITE}>{viewLabel(viewOptions, pendingView)}</Text>
			{selectorActive && <Text dimColor>{'  ↑↓ change · Enter open'}</Text>}
		</Text>
	);
}
