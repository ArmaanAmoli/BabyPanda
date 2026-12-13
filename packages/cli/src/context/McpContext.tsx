import React, {createContext, useContext, useState} from 'react';
import type {McpServerStatus} from '@baby-panda/types';
import type {ReactChildPropInterface} from '../types';

/**
 * Live MCP state for the session: the per-server status list the server
 * pushes on open and after every connect/disconnect/config change. The
 * `/mcp` menu renders it.
 */
export interface McpContextValue {
	servers: McpServerStatus[];
	setServers: (servers: McpServerStatus[]) => void;
}

const McpContext = createContext<McpContextValue | null>(null);

export function McpProvider({children}: ReactChildPropInterface) {
	const [servers, setServers] = useState<McpServerStatus[]>([]);
	return (
		<McpContext.Provider value={{servers, setServers}}>
			{children}
		</McpContext.Provider>
	);
}

export function useMcp(): McpContextValue {
	const context = useContext(McpContext);
	if (!context) {
		throw new Error('useMcp must be used inside an McpProvider');
	}
	return context;
}
