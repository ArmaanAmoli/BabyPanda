import React, {createContext, useMemo, useRef, useState} from 'react';
import {useMessageHistory} from '../hooks/useMessageHistroy';
import {useSubAgents} from './SubAgents';
import {getGroupForMessage, getMessageGroups} from '../utils/messageGroups';
import {MAIN_VIEW} from '../utils/viewSelector';

interface VisibleMessageContextValue {
	focusedMessageIndex: number | null;
	focusMessage: (messageIndex: number | null) => void;
	moveFocus: (direction: -1 | 1) => void;
}
export const VisibleMessageContext =
	createContext<VisibleMessageContextValue | null>(null);

export function VisibleMessageProvider({
	children,
}: {
	children: React.ReactNode;
}) {
	const {messageHistory} = useMessageHistory();
	const {subagents, activeView} = useSubAgents();
	const [focusedMessageIndex, setFocusedMessageIndex] = useState<number | null>(
		null,
	);
	const focusedMessageRef = useRef<number | null>(null);
	// The focused message belongs to whichever transcript is on screen, so the
	// groups the arrow keys walk are the active view's — the parent session's,
	// or a subagent's while its view is open.
	const activeSubAgent =
		activeView === MAIN_VIEW
			? undefined
			: subagents.find(subagent => subagent.callId === activeView);
	const source = activeSubAgent?.messages ?? messageHistory;
	const messageGroups = useMemo(() => getMessageGroups(source), [source]);

	const focusMessage = (messageIndex: number | null) => {
		if (messageIndex === null) {
			focusedMessageRef.current = null;
			setFocusedMessageIndex(null);
			return;
		}

		const groupIndex = getGroupForMessage(messageGroups, messageIndex);
		const normalizedIndex = messageGroups[groupIndex]?.[0] ?? messageIndex;
		focusedMessageRef.current = normalizedIndex;
		setFocusedMessageIndex(normalizedIndex);
	};

	const moveFocus = (direction: -1 | 1) => {
		const currentIndex = focusedMessageRef.current;
		if (currentIndex === null) {
			return;
		}

		const currentGroup = getGroupForMessage(messageGroups, currentIndex);
		const nextGroup = currentGroup + direction;
		if (nextGroup < 0) {
			focusMessage(messageGroups.at(-1)?.[0] ?? null);
			return;
		}
		if (nextGroup >= messageGroups.length) {
			focusMessage(messageGroups[0]?.[0] ?? null);
			return;
		}

		focusMessage(messageGroups[nextGroup]?.[0] ?? null);
	};

	return (
		<VisibleMessageContext.Provider
			value={{
				focusedMessageIndex,
				focusMessage,
				moveFocus,
			}}
		>
			{children}
		</VisibleMessageContext.Provider>
	);
}
