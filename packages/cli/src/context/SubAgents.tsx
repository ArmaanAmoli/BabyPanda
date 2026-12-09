import React, {
	createContext,
	useCallback,
	useContext,
	useMemo,
	useState,
} from 'react';
import type {SubAgentEvent} from '@baby-panda/types';
import {
	applySubAgentEvent,
	type SubAgentState,
} from '../utils/subAgentTranscript';

export interface SubAgentsContextValue {
	/** Every subagent spawned this session, in spawn order. */
	subagents: SubAgentState[];
	/** Feed one `subagent` WebSocket event into the transcript store. */
	ingest: (event: SubAgentEvent) => void;
}

const SubAgentsContext = createContext<SubAgentsContextValue | null>(null);

export function SubAgentsProvider({children}: {children: React.ReactNode}) {
	const [subagents, setSubagents] = useState<SubAgentState[]>([]);

	const ingest = useCallback((event: SubAgentEvent) => {
		setSubagents(previous => applySubAgentEvent(previous, event));
	}, []);

	const value = useMemo(() => ({subagents, ingest}), [subagents, ingest]);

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