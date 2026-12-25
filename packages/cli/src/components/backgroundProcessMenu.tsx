import React from 'react';
import {Box, Text, useInput} from 'ink';
import wcwidth from 'ts-wcwidth';
import {getInputColumnWidth} from '../layout';
import {useTerminal} from '../hooks/useTerminal';
import {getDisplayWidth} from '../utils/promptLayout';
import {padEndToWidth} from '../utils/slashMenuLayout';
import {MENU_COMMAND, MENU_DESCRIPTION, MENU_ROW_HIGHLIGHT} from '../theme';
import {WsEventTypes} from '@baby-panda/types';
import {useBackgroundProcesses} from '../context/BackgroundProcessContext';
import useSocket from '../hooks/useSocket';

/** Columns the box spends on its left and right borders. */
export const BORDER_COLUMNS = 2;

/**
 * The `/background-process` list: every running background shell with its pid
 * and command, one row per process.
 *
 * It owns up/down/j/k to move the highlight, `c` to kill the selected
 * process, and escape to close — exactly like the `/mcp` menu owns its own
 * keys while open — so the prompt box stays out of the way.
 *
 * The list re-renders automatically whenever the agent pushes the updated
 * (shrinking) list after a kill or killAll, so no refresh round trip is
 * needed here.
 */
export function BackgroundProcessMenu({
	isOpen,
	onClose,
}: {
	/** True while the /background-process list overlay owns the keyboard. */
	isOpen: boolean;
	/** Called when the user cancels with escape. */
	onClose: () => void;
}) {
	const {processes} = useBackgroundProcesses();
	const socket = useSocket();
	const terminal = useTerminal();
	const width = getInputColumnWidth(terminal.columns);
	const [selectedIndex, setSelectedIndex] = React.useState(0);
	const selected = processes[selectedIndex];

	const move = (delta: number) => {
		if (processes.length === 0) return;
		setSelectedIndex(
			previous => (previous + delta + processes.length) % processes.length,
		);
	};

	useInput(
		(_input, key) => {
			if (!isOpen) return;

			// `key.escape` is Ink's parsed Escape key. The raw byte is kept as
			// a fallback so Escape closes the menu even on terminals that
			// deliver it as a lone ESC byte rather than through the parsed key.
			if (key.escape || _input === '\u001b') {
				onClose();
				return;
			}

			if (key.upArrow || _input === 'k') {
				move(-1);
				return;
			}

			if (key.downArrow || _input === 'j') {
				move(1);
				return;
			}

			// `c` kills the selected process; nothing to kill when empty.
			if (_input === 'c' && selected) {
				socket?.send(
					JSON.stringify({
						eventType: WsEventTypes.background,
						action: 'kill',
						processId: selected.processId,
					}),
				);
				return;
			}
		},
		{isActive: isOpen},
	);

	if (!isOpen) return null;

	const header = `Background processes (${processes.length})`;
	// Border columns left/right plus paddingX={1} on each side.
	const contentWidth = Math.max(1, width - BORDER_COLUMNS - 2);

	return (
		<Box flexDirection="column" width={width} flexShrink={0}>
			{/* Titled top rule, mirroring the shell-permission box heading. */}
			<Box height={1} flexShrink={0}>
				<Text color={MENU_COMMAND}>{topRule(header, width)}</Text>
			</Box>

			{/*
			 * Only the side borders come from Ink: the top and bottom rules are
			 * drawn by hand so the title can be set into the top one.
			 */}
			<Box
				flexDirection="column"
				flexShrink={1}
				minHeight={1}
				borderStyle="round"
				borderTop={false}
				borderBottom={false}
				borderColor={MENU_COMMAND}
				paddingX={1}
			>
				<Box height={1} flexShrink={0}>
					<Text> </Text>
				</Box>

				{processes.length === 0 ? (
					<Box height={1} width={contentWidth} flexShrink={0}>
						<Text color={MENU_DESCRIPTION}>
							No background processes running.
						</Text>
					</Box>
				) : (
					processes.map((process, index) => {
						const prefix = `● ${String(process.pid)}  `;
						const prefixWidth = getDisplayWidth(prefix);
						const budget = Math.max(1, contentWidth - prefixWidth);

						// The name is the user-facing context of a background
						// process: show it prominently when one was given,
						// then the command if it fits. Without a name this
						// stays the old pid + command row.
						let namePart: string | undefined;
						let commandPart: string | undefined;

						if (process.name) {
							namePart = fitToWidth(process.name, budget);
							const remaining = budget - getDisplayWidth(namePart) - 2;
							if (remaining >= 1) {
								commandPart = fitToWidth(process.command, remaining);
							}
						} else {
							commandPart = fitToWidth(process.command, budget);
						}

						return (
							<Box
								key={process.processId}
								width={contentWidth}
								height={1}
								flexShrink={0}
								backgroundColor={
									index === selectedIndex ? MENU_ROW_HIGHLIGHT : undefined
								}
							>
								<Text color={MENU_COMMAND} bold={index === selectedIndex}>
									{prefix}
								</Text>
								{namePart ? (
									<Text bold={index === selectedIndex}>{namePart}</Text>
								) : null}
								{commandPart ? <Text> {commandPart}</Text> : null}
							</Box>
						);
					})
				)}
				<Box height={1} flexShrink={0}>
					<Text> </Text>
				</Box>
				<Box height={1} width={contentWidth} flexShrink={0}>
					<Text dimColor>↑↓/j/k move · c kill selected · esc close</Text>
				</Box>
			</Box>

			<Box height={1} flexShrink={0}>
				<Text color={MENU_COMMAND}>{bottomRule(width)}</Text>
			</Box>
		</Box>
	);
}

/**
 * The exit-confirmation dialog shown on Ctrl+C while background processes are
 * still running. It owns the keyboard while open (gated by `isOpen`), so the
 * app's own Ctrl+C/arrow/escape handling stands down.
 */
export function ExitConfirmBox({
	isOpen,
	processCount,
	onCloseAndExit,
	onExitAnyway,
	onCancel,
}: {
	/** True while the exit confirmation owns the keyboard. */
	isOpen: boolean;
	/** How many background processes are still running. */
	processCount: number;
	/** Kill all processes, then let the deferred effect exit once the list is empty. */
	onCloseAndExit: () => void;
	/** Leave the processes running and exit immediately. */
	onExitAnyway: () => void;
	/** Cancel and stay in the app. */
	onCancel: () => void;
}) {
	const items = [
		{
			name: 'Close and exit',
			description: 'kill all background shells first',
			value: 'close' as const,
		},
		{
			name: 'Exit anyway',
			description: 'leave background shells running',
			value: 'exit' as const,
		},
	];
	const [selection, setSelection] = React.useState(0);
	const terminal = useTerminal();
	const width = getInputColumnWidth(terminal.columns);
	// Border columns left/right plus paddingX={1} on each side.
	const contentWidth = Math.max(1, width - BORDER_COLUMNS - 2);
	const nameWidth = Math.min(22, Math.max(10, width - 30));

	useInput(
		(_input, key) => {
			if (!isOpen) return;

			// `key.escape` is Ink's parsed Escape key. The raw byte is kept as
			// a fallback so Escape cancels the dialog even on terminals that
			// deliver it as a lone ESC byte rather than through the parsed key.
			if (key.escape || _input === '\u001b') {
				onCancel();
				return;
			}

			if (key.upArrow || _input === 'k') {
				setSelection(previous => (previous - 1 + items.length) % items.length);
				return;
			}

			if (key.downArrow || _input === 'j') {
				setSelection(previous => (previous + 1) % items.length);
				return;
			}

			if (key.return) {
				if (items[selection].value === 'close') onCloseAndExit();
				else onExitAnyway();
				return;
			}
		},
		{isActive: isOpen},
	);

	if (!isOpen) return null;

	const plural = processCount === 1 ? '' : 'es';
	const heading = `${processCount} background process${plural} still running.`;

	return (
		<Box flexDirection="column" width={width} flexShrink={0}>
			{/* Titled top rule, mirroring the shell-permission box heading. */}
			<Box height={1} flexShrink={0}>
				<Text color={MENU_COMMAND}>{topRule(heading, width)}</Text>
			</Box>

			<Box
				flexDirection="column"
				flexShrink={1}
				minHeight={1}
				borderStyle="round"
				borderTop={false}
				borderBottom={false}
				borderColor={MENU_COMMAND}
				paddingX={1}
			>
				<Box height={1} flexShrink={0}>
					<Text> </Text>
				</Box>
				<Box height={1} flexShrink={0}>
					<Text dimColor>Close them before exiting?</Text>
				</Box>
				{items.map((item, index) => (
					<Box
						key={item.value}
						width={contentWidth}
						height={1}
						flexShrink={0}
						backgroundColor={
							index === selection ? MENU_ROW_HIGHLIGHT : undefined
						}
					>
						<Text color={MENU_COMMAND} bold={index === selection}>
							{padEndToWidth(item.name, nameWidth)}
						</Text>
						<Text color={MENU_DESCRIPTION}>{item.description}</Text>
					</Box>
				))}
				<Box height={1} flexShrink={0}>
					<Text> </Text>
				</Box>
				<Box height={1} width={contentWidth} flexShrink={0}>
					<Text dimColor>↑↓/j/k choose · enter confirm · esc cancel</Text>
				</Box>
			</Box>

			<Box height={1} flexShrink={0}>
				<Text color={MENU_COMMAND}>{bottomRule(width)}</Text>
			</Box>
		</Box>
	);
}

/** Top rule with the title set into it, mirroring the permission box layout. */
function topRule(label: string, width: number): string {
	const padded = ` ${label} `;
	// Three columns are spent before the dashes start: the corner, the rule
	// under it, and the far corner. Getting this wrong by one makes the rule
	// wrap onto a second row and break the box open.
	const dashes = Math.max(0, width - 3 - getDisplayWidth(padded));
	return `╭─${padded}${'─'.repeat(dashes)}╮`;
}

/** `text` truncated to at most `width` display columns. */
function fitToWidth(text: string, width: number): string {
	if (getDisplayWidth(text) <= width) return text;
	let used = 0;
	let cut = 0;
	for (const character of text) {
		const characterWidth = Math.max(1, wcwidth(character));
		if (used + characterWidth > width - 1) break;
		used += characterWidth;
		cut += character.length;
	}
	return `${text.slice(0, cut)}…`;
}

/** Hand-drawn bottom rule matching the top rule's width. */
function bottomRule(width: number): string {
	return `╰${'─'.repeat(Math.max(0, width - 2))}╯`;
}
