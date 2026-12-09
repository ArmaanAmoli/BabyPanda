import React, {useCallback, useState, createContext, useEffect} from 'react';
import {useStdout} from 'ink';
import type {FilteredStdin} from '../utils/terminal/filterStdin';
import {
	TERMINAL_BACKGROUND_QUERY,
	TERMINAL_FOREGROUND_QUERY,
	type RgbColor,
} from '../utils/terminal/color';

interface TerminalContextValue {
	rows: number;
	columns: number;
	backgroundColor: RgbColor | null;
	foregroundColor: RgbColor | null;
	refreshTerminalColors: () => void;
}
export const TerminalContext = createContext<TerminalContextValue | null>(null);

export function TerminalProvider({
	children,
	filteredStdin,
}: {
	children: React.ReactNode;
	filteredStdin?: FilteredStdin;
}) {
	const {stdout} = useStdout();
	const [{rows, columns}, setTerminal] = useState<{
		rows: number;
		columns: number;
	}>({rows: stdout.rows, columns: stdout.columns});
	const [backgroundColor, setBackgroundColor] = useState<RgbColor | null>(null);
	const [foregroundColor, setForegroundColor] = useState<RgbColor | null>(null);

	const refreshTerminalColors = useCallback(() => {
		if (!filteredStdin || !stdout.isTTY) return;
		stdout.write(TERMINAL_BACKGROUND_QUERY);
		stdout.write(TERMINAL_FOREGROUND_QUERY);
	}, [filteredStdin, stdout]);

	useEffect(() => {
		const handleResize = () => {
			setTerminal({
				columns: stdout.columns,
				rows: stdout.rows,
			});
		};
		stdout.on('resize', handleResize);
		return () => {
			stdout.off('resize', handleResize);
		};
	}, [stdout]);

	useEffect(() => {
		if (!filteredStdin) return;
		const unsubscribe = filteredStdin.onTerminalColor((kind, color) => {
			if (kind === 'background') {
				setBackgroundColor(color);
			} else {
				setForegroundColor(color);
			}
		});
		refreshTerminalColors();
		return unsubscribe;
	}, [filteredStdin, refreshTerminalColors]);

	return (
		<TerminalContext.Provider
			value={{
				rows,
				columns,
				backgroundColor,
				foregroundColor,
				refreshTerminalColors,
			}}
		>
			{children}
		</TerminalContext.Provider>
	);
}
