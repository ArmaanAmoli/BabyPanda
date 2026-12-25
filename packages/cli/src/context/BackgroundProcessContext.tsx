import React, {createContext, useContext, useState} from 'react';
import type {BackgroundProcess} from '@baby-panda/types';
import type {ReactChildPropInterface} from '../types';

/**
 * Live background-shell state for the session: the process list the server
 * pushes on connect and after every register/unregister/kill. The
 * `/background-process` menu renders it.
 */
export interface BackgroundProcessContextValue {
	processes: BackgroundProcess[];
	setProcesses: (processes: BackgroundProcess[]) => void;
}

const BackgroundProcessContext =
	createContext<BackgroundProcessContextValue | null>(null);

export function BackgroundProcessProvider({children}: ReactChildPropInterface) {
	const [processes, setProcesses] = useState<BackgroundProcess[]>([]);
	return (
		<BackgroundProcessContext.Provider value={{processes, setProcesses}}>
			{children}
		</BackgroundProcessContext.Provider>
	);
}

export function useBackgroundProcesses(): BackgroundProcessContextValue {
	const context = useContext(BackgroundProcessContext);
	if (!context) {
		throw new Error(
			'useBackgroundProcesses must be used inside a BackgroundProcessProvider',
		);
	}
	return context;
}
