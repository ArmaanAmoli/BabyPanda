import React, {createContext, useContext} from 'react';
import type {MarkdownTheme} from '../utils/markdown/theme';

const MarkdownThemeContext = createContext<MarkdownTheme | null>(null);

/**
 * The styling vocabulary the transcript renders with.
 *
 * It is resolved once, before the first paint, because resolving it means
 * asking the terminal what its own colours are. Everything downstream reads it
 * from here rather than reaching for the environment again.
 */
export function MarkdownThemeProvider({
	theme,
	children,
}: {
	theme: MarkdownTheme;
	children: React.ReactNode;
}) {
	return (
		<MarkdownThemeContext.Provider value={theme}>
			{children}
		</MarkdownThemeContext.Provider>
	);
}

export function useMarkdownTheme(): MarkdownTheme {
	const theme = useContext(MarkdownThemeContext);
	if (theme == null) {
		throw new Error(
			'useMarkdownTheme was not used under <MarkdownThemeProvider>',
		);
	}
	return theme;
}
