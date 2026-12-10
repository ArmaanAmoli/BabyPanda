import React, {SetStateAction, useEffect, useState} from 'react';
import {createContext} from 'react';
import {useMessageHistory} from '../hooks/useMessageHistroy';
import {useTerminal} from '../hooks/useTerminal';
import type {ViewPortMessage} from '../types';
import {buildViewPortMessages} from '../utils/viewPortMessages';

// A single logical message together with its width-wrapped lines. Keeping the
// grouping lets the viewport budget for the decoration each message box adds
// (margin + padding) instead of assuming one content line equals one row.

export interface ViewPortMessageContextValue {
	viewPortMessages: ViewPortMessage[];
	setViewPortMessages: React.Dispatch<SetStateAction<ViewPortMessage[]>>;
}

export const ViewPortMessageContext =
	createContext<ViewPortMessageContextValue | null>(null);

export function ViewPortMessageProvider({
	children,
}: {
	children: React.ReactNode;
}) {
	const [viewPortMessages, setViewPortMessages] = useState<ViewPortMessage[]>(
		[],
	);
	const {messageHistory} = useMessageHistory();
	const {columns} = useTerminal();

	useEffect(() => {
		setViewPortMessages(buildViewPortMessages(messageHistory, columns));
	}, [columns, messageHistory]);

	return (
		<ViewPortMessageContext.Provider
			value={{viewPortMessages, setViewPortMessages}}
		>
			{children}
		</ViewPortMessageContext.Provider>
	);
}
