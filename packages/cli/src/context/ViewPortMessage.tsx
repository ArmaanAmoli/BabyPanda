import React, {SetStateAction, useEffect, useRef, useState} from 'react';
import {createContext} from 'react';
import {ContentType} from '@baby-panda/types';
import {useMessageHistory} from '../hooks/useMessageHistroy';
import {useTerminal} from '../hooks/useTerminal';
import {breakMessageIntoLines} from '../utils/breakIntoLines';
import {useMarkdownTheme} from './MarkdownTheme';
import type {ViewPortMessage} from '../types';
import {getTranscriptTextWidth} from '../layout';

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
	const theme = useMarkdownTheme();

	// Rendering a message is pure in its content, its width and the theme, so
	// the result is cached per message object. Streaming replaces only the
	// message that grew, which means a long transcript costs one render per
	// chunk instead of one render per message per chunk.
	const cache = useRef<{
		width: number;
		theme: typeof theme;
		lines: WeakMap<object, ViewPortMessage['lines']>;
	}>({width: -1, theme, lines: new WeakMap()});

	const maxWidth = getTranscriptTextWidth(columns);

	useEffect(() => {
		if (cache.current.width !== maxWidth || cache.current.theme !== theme) {
			cache.current = {width: maxWidth, theme, lines: new WeakMap()};
		}

		setViewPortMessages(
			messageHistory.map(message => {
				const cached = cache.current.lines.get(message);
				if (cached !== undefined) {
					return {
						role: message.role,
						createdAt: message.createdAt,
						lines: cached,
					};
				}

				const lines =
					message.role === ContentType.tool_call
						? []
						: breakMessageIntoLines(message, maxWidth, theme);
				cache.current.lines.set(message, lines);
				return {role: message.role, createdAt: message.createdAt, lines};
			}),
		);
	}, [columns, messageHistory, maxWidth, theme]);

	return (
		<ViewPortMessageContext.Provider
			value={{viewPortMessages, setViewPortMessages}}
		>
			{children}
		</ViewPortMessageContext.Provider>
	);
}
