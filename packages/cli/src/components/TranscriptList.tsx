import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Box, Text} from 'ink';
import {VirtualizedList} from './VirtualizedList';
import {useTerminal} from '../hooks/useTerminal';
import {PADDING_APP} from '../layout';
import {useToolCallUi} from '../hooks/useToolCallUi';
import {useReasoningUi} from '../hooks/useReasoningUi';
import {ContentType, Role} from '@baby-panda/types';
import type {
	ChatMessage,
	MessageLine,
	ToolCallBatch,
	ViewPortMessage,
} from '../types';
import {decodeToolCallBatch} from '../types';
import {buildTranscriptBoxes} from '../utils/responseSlots';
import {buildToolCallLayout} from '../utils/toolCallLayout';
import {ToolCallMessage} from './ToolCallMessage';
import {ReasoningMessage} from './ReasoningMessage';
import {ASSISTANT_GLYPH, ERROR_TEXT, TEXT_WHITE} from '../theme';

/** Glyph width plus the space after it: continuation lines align under text. */
const GLYPH_INDENT = 2;

type ChatItem =
	| {kind: 'banner'; rows: string[]}
	| {
			kind: 'text';
			messageIndices: number[];
			role: Role | ContentType;
			lines: MessageLine[];
			user: boolean;
	  }
	| {
			kind: 'reasoning';
			messageIndices: number[];
			key: string;
			lines: MessageLine[];
			durationMs: number;
			reasoningDone: boolean;
	  }
	| {
			kind: 'content';
			messageIndices: number[];
			role: Role | ContentType;
			lines: MessageLine[];
	  }
	| {
			kind: 'tool';
			messageIndices: number[];
			key: string;
			batch: ToolCallBatch | null;
	  };

const EMPTY_ROW = ' ';

/** Leading glyph of a plain text message. */
function roleGlyph(role: Role | ContentType): string {
	if (role === Role.user) return '>';
	if (role === Role.skill) return '⚡';
	if (role === Role.tool || role === ContentType.tool_call) return '●';
	if (role === ContentType.error) return '✖';
	return '◆';
}

function roleGlyphColor(role: Role | ContentType): string {
	if (role === Role.user || role === Role.skill) return TEXT_WHITE;
	if (role === ContentType.error) return ERROR_TEXT;
	return ASSISTANT_GLYPH;
}

export interface TranscriptListProps {
	/** The transcript's messages, in arrival order. */
	messages: ChatMessage[];
	/** The same messages, wrapped to the terminal width. */
	viewPortMessages: ViewPortMessage[];
	height: number;
	/** Rows drawn above the transcript (the panda banner in the main view). */
	banner?: string[];
	/** A response is streaming, so the spinner and auto-expand apply. */
	responding?: boolean;
	/** Message index the keyboard focus is on, kept inside the viewport. */
	focusMessageIndex?: number | null;
	/**
	 * Namespaces the reasoning keys. Two transcripts on screen at different
	 * times would otherwise share `reasoning-<index>` expand state, so the
	 * subagent view prefixes its keys with its call id.
	 */
	keyPrefix?: string;
}

/**
 * Renders one transcript: the parent session's, or a subagent's.
 *
 * Everything that makes a transcript readable lives here — the box grouping,
 * the height cache and the virtualization — so both views render identically
 * and neither can drift from the other. Only the source of the messages and
 * the decoration around them differ.
 */
export function TranscriptList({
	messages,
	viewPortMessages,
	height,
	banner,
	responding = false,
	focusMessageIndex = null,
	keyPrefix = '',
}: TranscriptListProps) {
	const {columns} = useTerminal();
	const {
		isGroupExpanded,
		toggleGroup,
		isDiffExpanded,
		toggleDiff,
		expandGroup,
		isCommandExpanded,
		toggleCommand,
	} = useToolCallUi();
	const {isReasoningExpanded, toggleReasoning} = useReasoningUi();

	const chatWidth = Math.max(10, columns - 2 * PADDING_APP);

	// One item per box: the banner, then the transcript boxes in display
	// order. Each item renders exactly one block plus one trailing blank row,
	// so the height cache and the rendered content can never disagree.
	const items = useMemo<ChatItem[]>(() => {
		const linesOf = (indices: number[]): MessageLine[] =>
			indices.flatMap(index => viewPortMessages[index]?.lines ?? []);
		const roleOf = (index: number): Role | ContentType =>
			viewPortMessages[index]?.role ?? ContentType.content;
		const messageOf = (index: number): ChatMessage | undefined =>
			messages[index];

		return [
			...(banner ? [{kind: 'banner' as const, rows: banner}] : []),
			...buildTranscriptBoxes(viewPortMessages).map(box => {
				switch (box.kind) {
					case 'user':
						return {
							kind: 'text' as const,
							messageIndices: [box.index],
							role: roleOf(box.index),
							lines: linesOf([box.index]),
							user: true,
						};
					case 'prefix':
						return {
							kind: 'text' as const,
							messageIndices: [box.index],
							role: roleOf(box.index),
							lines: linesOf([box.index]),
							user: false,
						};
					case 'reasoning': {
						// Sum durationMs and check if all entries are done
						let totalDurationMs = 0;
						let allDone = true;
						for (const idx of box.indices) {
							const msg = messageOf(idx);
							if (msg?.durationMs) totalDurationMs += msg.durationMs;
							if (msg?.reasoningDone !== true) allDone = false;
						}
						return {
							kind: 'reasoning' as const,
							messageIndices: box.indices,
							key: `reasoning-${keyPrefix}${box.indices[0] ?? 0}`,
							lines: linesOf(box.indices),
							durationMs: totalDurationMs,
							reasoningDone: allDone,
						};
					}
					case 'content':
						return {
							kind: 'content' as const,
							messageIndices: box.indices,
							role: roleOf(box.indices[0]!),
							lines: linesOf(box.indices),
						};
					case 'tool':
						return {
							kind: 'tool' as const,
							messageIndices: [box.index],
							key: `tool-${box.index}`,
							batch: decodeToolCallBatch(messages[box.index]?.content ?? ''),
						};
				}
			}),
		];
	}, [viewPortMessages, messages, banner, keyPrefix]);

	// The latest reasoning block spins until the whole run finishes: any box
	// can receive data at any time, so the run — not the block — is the
	// streaming unit. Past iterations keep their settled marker.
	const streamingReasoningKey = useMemo(() => {
		if (!responding) return null;
		for (let index = items.length - 1; index >= 0; index--) {
			const item = items[index]!;
			if (item.kind === 'reasoning') return item.key;
		}
		return null;
	}, [items, responding]);

	// Turn-level live reasoning visibility: toggled by clicking the bracket.
	// Resets to false when the turn ends (responding goes false).
	const [liveReasoningVisible, setLiveReasoningVisible] = useState(false);
	useEffect(() => {
		if (!responding) setLiveReasoningVisible(false);
	}, [responding]);

	// Height cache: keyed by the items, the expand state and the terminal
	// size, so it is invalidated exactly when content, expanded/collapsed
	// state, or width changes. Every item adds one blank separator row.
	const itemHeights = useMemo(
		() =>
			items.map(item => {
				if (item.kind === 'banner') return item.rows.length + 1;
				if (item.kind === 'reasoning') {
					// Streaming & hidden = 0 rows (no separator)
					const isStreaming = streamingReasoningKey === item.key;
					if (isStreaming && !liveReasoningVisible) return 0;
					// Done: header (1) + content lines if expanded
					if (item.reasoningDone) {
						return (isReasoningExpanded(item.key) ? Math.max(1, item.lines.length) + 1 : 1) + 1;
					}
					// Streaming & live: content lines (no header yet)
					return Math.max(1, item.lines.length) + 1;
				}
				if (item.kind === 'tool') {
					// an undecodable batch still costs its separator row
					if (item.batch == null) return 2;
					return (
						buildToolCallLayout(item.batch, {
							expanded: isGroupExpanded(item.batch.id),
							isDiffExpanded,
							isCommandExpanded,
							chatHeight: height,
							width: chatWidth,
						}).height + 1
					);
				}
				const lineCount = Math.max(1, item.lines.length);
				// User messages add a rule above and below the text.
				return lineCount + (item.kind === 'text' && item.user ? 3 : 1);
			}),
		[
			items,
			isGroupExpanded,
			isDiffExpanded,
			isCommandExpanded,
			isReasoningExpanded,
			streamingReasoningKey,
			liveReasoningVisible,
			height,
			chatWidth,
		],
	);

	const getItemHeight = useCallback(
		(_item: ChatItem, index: number) => itemHeights[index] ?? 1,
		[itemHeights],
	);

	// the latest tool-call batch auto-expands while the agent is responding
	const activeToolBatch = useMemo(() => {
		if (!responding) return null;
		for (let index = items.length - 1; index >= 0; index--) {
			const item = items[index]!;
			if (item.kind === 'tool') return item.batch;
		}
		return null;
	}, [items, responding]);

	useEffect(() => {
		if (activeToolBatch) {
			expandGroup(activeToolBatch.id);
		}
	}, [activeToolBatch, expandGroup]);

	return (
		<Box
			height={height}
			overflow="hidden"
			flexDirection="column"
			justifyContent="flex-end"
		>
			<VirtualizedList
				data={items}
				height={height}
				forceStickToBottom={activeToolBatch != null}
				ensureVisibleIndex={
					focusMessageIndex == null
						? null
						: items.findIndex(
								item =>
									item.kind !== 'banner' &&
									item.messageIndices.includes(focusMessageIndex),
							)
				}
				getItemHeight={getItemHeight}
				keyExtractor={(item, index) =>
					item.kind === 'banner'
						? 'banner'
						: item.kind === 'reasoning'
							? item.key
							: item.kind === 'tool'
								? item.key
								: `text-${item.messageIndices[0] ?? index}`
				}
				renderItem={({item, startRow, clipTop, visibleRows}) => {
					if (item.kind === 'banner') {
						return (
							<>
								{item.rows.map((row, rowIndex) => (
									<Text key={rowIndex}>{row}</Text>
								))}
								<Box height={1} flexShrink={0} />
							</>
						);
					}

					if (item.kind === 'reasoning') {
						const isStreaming = streamingReasoningKey === item.key;
						// Streaming & hidden: render nothing (height is 0, but VirtualizedList
						// still calls renderItem; return null to render zero rows)
						if (isStreaming && !liveReasoningVisible) {
							return <></>;
						}
						return (
							<>
								<ReasoningMessage
									lines={item.lines}
									streaming={isStreaming}
									expanded={isReasoningExpanded(item.key)}
									onToggle={() => toggleReasoning(item.key)}
									startRow={startRow}
									clipTop={clipTop}
									visibleRows={visibleRows}
									width={chatWidth}
									durationMs={item.durationMs}
									reasoningDone={item.reasoningDone}
									liveReasoningVisible={isStreaming && liveReasoningVisible}
									onToggleLiveReasoning={() => setLiveReasoningVisible(v => !v)}
								/>
								<Box height={1} flexShrink={0} />
							</>
						);
					}

					if (item.kind === 'tool') {
						return (
							<>
								{/* an undecodable batch renders nothing rather than throwing */}
								{item.batch == null ? (
									<Box height={1} flexShrink={0} />
								) : (
									<ToolCallMessage
										batch={item.batch}
										expanded={isGroupExpanded(item.batch.id)}
										onToggleGroup={() => toggleGroup(item.batch!.id)}
										isDiffExpanded={isDiffExpanded}
										onToggleDiff={toggleDiff}
										isCommandExpanded={isCommandExpanded}
										onToggleCommand={toggleCommand}
										startRow={startRow}
										clipTop={clipTop}
										visibleRows={visibleRows}
										chatHeight={height}
										width={chatWidth}
									/>
								)}
								<Box height={1} flexShrink={0} />
							</>
						);
					}

					if (item.kind === 'text' || item.kind === 'content') {
						return (
							<GlyphBlock
								role={item.role}
								lines={item.lines}
								user={item.kind === 'text' && item.user}
								width={chatWidth}
							/>
						);
					}

					return <></>;
				}}
			/>
		</Box>
	);
}

/**
 * A plain text message: glyph on the first row, wrapped continuation lines
 * indenting to align under the text. User messages get a subtle, thin solid
 * rule above and below instead of a background band.
 */
function GlyphBlock({
	role,
	lines,
	user,
	width,
}: {
	role: Role | ContentType;
	lines: MessageLine[];
	user: boolean;
	width: number;
}) {
	const rule = (
		<Box width="100%" height={1} flexShrink={0}>
			<Text dimColor>{'─'.repeat(Math.max(1, width - 1))}</Text>
		</Box>
	);
	// the dedicated error stream renders red, as its own message
	const textColor = role === ContentType.error ? ERROR_TEXT : undefined;

	return (
		<>
			{user && rule}
			{lines.map((line, lineIndex) => (
				<Box
					key={lineIndex}
					width="100%"
					height={1}
					flexShrink={0}
					flexDirection="row"
				>
					{/* The glyph marks the first row only; wrapped lines
					    indent to align under the text. */}
					{lineIndex === 0 ? (
						<>
							<Text color={roleGlyphColor(role)}>{roleGlyph(role)}</Text>
							<Text> </Text>
						</>
					) : (
						<Text>{' '.repeat(GLYPH_INDENT)}</Text>
					)}
					<Box flexGrow={1} height={1}>
						<Text wrap="truncate" color={textColor}>
							{line.content || EMPTY_ROW}
						</Text>
					</Box>
				</Box>
			))}
			{user && rule}
			<Box height={1} flexShrink={0} />
		</>
	);
}
