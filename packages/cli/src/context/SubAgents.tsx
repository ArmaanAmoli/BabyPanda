import React, {
	createContext,
	useCallback,
	useContext,
	useMemo,
	useRef,
	useState,
} from 'react';
import type {SubAgentEvent} from '@baby-panda/types';
import {
	applySubAgentEvent,
	type SubAgentState,
} from '../utils/subAgentTranscript';
import {
	MAIN_VIEW,
	buildViewOptions,
	cycleView,
	type ViewId,
} from '../utils/viewSelector';

export interface SubAgentsContextValue {
	/** Every subagent spawned this session, in spawn order. */
	subagents: SubAgentState[];
	/** Feed one `subagent` WebSocket event into the transcript store. */
	ingest: (event: SubAgentEvent) => void;
	/** The transcript the chat area is showing. */
	activeView: ViewId;
	/** The view the prompt box is offering; Enter applies it. */
	pendingView: ViewId;
	/** Cycles the pending view; `direction` is +1 (down) or -1 (up). */
	cyclePendingView: (direction: 1 | -1) => void;
	/** Shows the pending view. */
	applyPendingView: () => void;
}

const SubAgentsContext = createContext<SubAgentsContextValue | null>(null);

export function SubAgentsProvider({children}: {children: React.ReactNode}) {
	const [subagents, setSubagents] = useState<SubAgentState[]>([]);
	const [activeView, setActiveView] = useState<ViewId>(MAIN_VIEW);
	const [pendingView, setPendingView] = useState<ViewId>(MAIN_VIEW);
	// Cycling reads the option list, which is derived state: the ref keeps the
	// callback stable without making every spawn a new callback identity.
	const subagentsRef = useRef(subagents);
	subagentsRef.current = subagents;

	const ingest = useCallback((event: SubAgentEvent) => {
		setSubagents(previous => applySubAgentEvent(previous, event));
	}, []);

	const cyclePendingView = useCallback((direction: 1 | -1) => {
		const options = buildViewOptions(subagentsRef.current);
		setPendingView(current => cycleView(options, current, direction));
	}, []);

	const applyPendingView = useCallback(() => {
		setActiveView(pendingView);
	}, [pendingView]);

	const value = useMemo(
		() => ({
			subagents,
			ingest,
			activeView,
			pendingView,
			cyclePendingView,
			applyPendingView,
		}),
		[
			subagents,
			ingest,
			activeView,
			pendingView,
			cyclePendingView,
			applyPendingView,
		],
	);

	return (
		<SubAgentsContext.Provider value={value}>
			{children}
		</SubAgentsContext.Provider>
	);
}

export function useSubAgents(): SubAgentsContextValue {
	const context = useContext(SubAgentsContext);
	if (!context) {
		throw new Error('useSubAgents must be used within a SubAgentsProvider');
	}
	return context;
}
