import React, {createContext, useCallback, useMemo, useState} from 'react';

/**
 * Expand/collapse state for reasoning blocks. Kept at provider level (like
 * ToolCallUi) so the ChatBox can compute item heights and the keyboard handler
 * can toggle the focused block. Keys are the group's first message index.
 *
 * A block is expanded only when explicitly set (=== true). Default is collapsed.
 * This applies to new, resumed and subagent transcripts.
 */
interface ReasoningUiContextValue {
	expandedReasoning: Record<string, boolean>;
	isReasoningExpanded: (key: string) => boolean;
	toggleReasoning: (key: string) => void;
}

export const ReasoningUiContext = createContext<ReasoningUiContextValue | null>(
	null,
);

export function ReasoningUiProvider({children}: {children: React.ReactNode}) {
	const [expandedReasoning, setExpandedReasoning] = useState<
		Record<string, boolean>
	>({});

	const isReasoningExpanded = useCallback(
		(key: string) => expandedReasoning[key] === true,
		[expandedReasoning],
	);
	const toggleReasoning = useCallback((key: string) => {
		setExpandedReasoning(previous => ({
			...previous,
			[key]: previous[key] === true ? false : true,
		}));
	}, []);

	const value = useMemo(
		() => ({expandedReasoning, isReasoningExpanded, toggleReasoning}),
		[expandedReasoning, isReasoningExpanded, toggleReasoning],
	);

	return (
		<ReasoningUiContext.Provider value={value}>
			{children}
		</ReasoningUiContext.Provider>
	);
}
