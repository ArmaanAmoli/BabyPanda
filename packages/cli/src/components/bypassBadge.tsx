import React from 'react';
import {Box, Text} from 'ink';
import {PADDING_APP} from '../layout';
import {ERROR_TEXT} from '../theme';

export interface BypassBadgeProps {
	/** Whether shell permission bypass is currently enabled. */
	enabled: boolean;
}

/**
 * Absolutely positioned marker for bypass mode, drawn as a root-level sibling
 * (like the clipboard toast) so it never takes layout space from the chat.
 */
export function BypassBadge({enabled}: BypassBadgeProps) {
	if (!enabled) return null;
	return (
		<Box position="absolute" top={0} right={PADDING_APP}>
			<Text bold color={ERROR_TEXT}>
				BYPASS MODE ON
			</Text>
		</Box>
	);
}
