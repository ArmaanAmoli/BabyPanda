import React from 'react';
import {Box, Text, useInput} from 'ink';
import {getInputColumnWidth} from '../layout';
import {useTerminal} from '../hooks/useTerminal';
import {MENU_COMMAND, MENU_DESCRIPTION, MENU_ROW_HIGHLIGHT} from '../theme';
import {padEndToWidth} from '../utils/slashMenuLayout';
import {SlashCommandMenu} from './commandMenu';
import type {SlashMenuEntry} from '../utils/slashMenuLayout';
import type {McpScope, McpServerStatus} from '@baby-panda/types';

/**
 * One row of the `/mcp` menu: a configured server (from the merged config)
 * merged with its live status (from the server's status pushes).
 */
export interface McpMenuRow {
	name: string;
	scope: McpScope;
	status: McpServerStatus['status'];
	transport?: 'stdio' | 'remote';
	/** The command line (stdio) or URL (remote), when configured. */
	target?: string;
	toolCount?: number;
	tools?: {name: string; description?: string}[];
	error?: string;
}

/** Tool rows visible in the detail view at once; the rest scroll. */
export const TOOL_ROWS = 5;

const STATUS_LABEL: Record<McpServerStatus['status'], string> = {
	connected: 'connected',
	disconnected: 'disconnected',
	failed: 'failed',
	'not-configured': 'not configured',
};

const STATUS_COLOR: Record<McpServerStatus['status'], string> = {
	connected: '#7fc7a4',
	disconnected: '#8b8f9a',
	failed: '#f08a8a',
	'not-configured': '#f0c674',
};

function statusText(row: McpMenuRow): string {
	switch (row.status) {
		case 'connected':
			return `connected · ${row.toolCount ?? 0} tools`;
		case 'failed':
			return `failed · ${row.error ?? 'unknown error'}`;
		default:
			return STATUS_LABEL[row.status];
	}
}

/**
 * The `/mcp` menu: every configured server with its live status. Enter opens
 * the detail view (command/URL and the discovered tools), `c` connects or
 * disconnects, `x` removes the server from its config, escape goes back and
 * then closes.
 *
 * The detail view's tool list reuses the slash-command menu element — one
 * tool per row, five rows at a time, the highlight following the arrows —
 * except that Enter does nothing: a tool is a listing, not an action.
 *
 * It owns up/down/enter/escape while it is open, exactly like the slash
 * menu, so the prompt box stays out of the way.
 */
export function McpMenu({
	rows,
	detailName,
	onOpenDetail,
	onCloseDetail,
	onClose,
	onConnect,
	onDisconnect,
	onRemove,
	limit,
	width: widthProp,
	isFocused = true,
}: {
	rows: McpMenuRow[];
	/** Server whose detail view is open, or null for the list. */
	detailName: string | null;
	onOpenDetail: (name: string) => void;
	onCloseDetail: () => void;
	onClose: () => void;
	onConnect: (name: string) => void;
	onDisconnect: (name: string) => void;
	onRemove: (name: string) => void;
	/** Terminal rows the menu may occupy. */
	limit?: number;
	width?: number;
	isFocused?: boolean;
}) {
	const terminal = useTerminal();
	const width = widthProp ?? getInputColumnWidth(terminal.columns);
	const rowBudget = Math.max(4, limit ?? Number.MAX_SAFE_INTEGER);
	const [selection, setSelection] = React.useState({rows, index: 0});
	const selectedIndex = selection.rows === rows ? selection.index : 0;
	const selected = rows[selectedIndex];
	const detail =
		detailName === null ? undefined : rows.find(row => row.name === detailName);

	// Keyed on the rows array (stable across keystrokes) so the slash menu's
	// highlight survives re-renders instead of resetting to the top.
	const toolEntries = React.useMemo<SlashMenuEntry[]>(() => {
		const tools =
			detailName === null
				? []
				: (rows.find(row => row.name === detailName)?.tools ?? []);
		return tools.map(tool => ({
			name: tool.name,
			description: tool.description ?? '',
			value: tool.name,
		}));
	}, [rows, detailName]);

	const move = (delta: number) => {
		setSelection(current => {
			const index = current.rows === rows ? current.index : 0;
			return {rows, index: (index + delta + rows.length) % rows.length};
		});
	};

	useInput(
		(_input, key) => {
			if (key.escape) {
				// Back out of the detail view first, then close the menu.
				if (detailName !== null) {
					onCloseDetail();
					return;
				}
				onClose();
				return;
			}
			if (detailName !== null) {
				// The detail view owns only its own actions; arrows and enter
				// belong to the tool list below.
				if (_input === 'c' && detail) {
					if (detail.status === 'connected') onDisconnect(detail.name);
					else onConnect(detail.name);
				}
				if (_input === 'x' && detail) onRemove(detail.name);
				return;
			}
			if (key.upArrow) {
				move(-1);
				return;
			}
			if (key.downArrow) {
				move(1);
				return;
			}
			if (key.return && selected) {
				onOpenDetail(selected.name);
				return;
			}
			if (_input === 'c' && selected) {
				if (selected.status === 'connected') onDisconnect(selected.name);
				else onConnect(selected.name);
				return;
			}
			if (_input === 'x' && selected) {
				onRemove(selected.name);
			}
		},
		{isActive: isFocused},
	);

	const visibleRows = rows.slice(0, Math.max(1, rowBudget - 3));

	if (detail) {
		return (
			<Box flexDirection="column" width={width} flexShrink={0}>
				<Box height={1} width={width}>
					<Text color={MENU_COMMAND} bold>
						{padEndToWidth(detail.name, Math.min(24, Math.max(8, width - 40)))}
					</Text>
					<Text color={STATUS_COLOR[detail.status]}>{statusText(detail)}</Text>
				</Box>
				<Text dimColor>
					{detail.scope} · {detail.transport ?? 'unknown transport'}
					{detail.target ? ` · ${detail.target}` : ''}
				</Text>
				{toolEntries.length > 0 ? (
					<SlashCommandMenu
						items={toolEntries}
						// A tool is a listing, not an action: enter does nothing.
						onSelect={() => {}}
						limit={TOOL_ROWS}
						width={width}
					/>
				) : (
					<Text dimColor>no tools discovered</Text>
				)}
				<Text dimColor>
					↑↓ scroll tools · c connect/disconnect · x remove · esc back
				</Text>
			</Box>
		);
	}

	if (rows.length === 0) {
		return (
			<Box flexDirection="column" width={width} flexShrink={0}>
				<Text color={MENU_DESCRIPTION}>
					no MCP servers configured — add one with /mcp add {'<name>'} --{' '}
					{'<command>'}
				</Text>
				<Text dimColor>esc close</Text>
			</Box>
		);
	}

	return (
		<Box flexDirection="column" width={width} flexShrink={0}>
			{visibleRows.map((row, index) => (
				<Box
					key={row.name}
					width={width}
					height={1}
					flexShrink={0}
					backgroundColor={
						index === selectedIndex ? MENU_ROW_HIGHLIGHT : undefined
					}
				>
					<Text color={MENU_COMMAND} bold={index === selectedIndex}>
						{padEndToWidth(row.name, 20)}
					</Text>
					<Text dimColor>{padEndToWidth(row.scope, 8)}</Text>
					<Text color={STATUS_COLOR[row.status]}>{statusText(row)}</Text>
				</Box>
			))}
			<Text dimColor>
				enter details · c connect/disconnect · x remove · esc close
			</Text>
		</Box>
	);
}
