import React, {useRef} from 'react';
import {Box, Text, type DOMElement, measureElement} from 'ink';
import type {MessageLine} from '../types';
import {useMouse} from '../hooks/useMouse';
import type {MouseEvent} from '../utils/terminal/mouse';
import {renderInlineMarkdown} from '../utils/renderMarkdown';
import {formatDuration} from '../utils/reasoningFormat';

/** Glyph width plus the space after it: continuation lines align under text. */
const GLYPH_INDENT = 2;
const THOUGHT_GLYPH = '\u273B'; // ✻

export interface ReasoningMessageProps {
	/** Wrapped content lines of the reasoning block. */
	lines: MessageLine[];
	/** True while the block is still receiving streamed content. */
	streaming: boolean;
	expanded: boolean;
	onToggle: () => void;
	/** First visible terminal row of this item (1-based). */
	startRow: number;
	/** Rows clipped above the viewport. */
	clipTop: number;
	/** Visible rows of this item in the viewport. */
	visibleRows: number;
	width: number;
	/** Accumulated duration in ms for this reasoning block (sum of entries). */
	durationMs?: number;
	/** Whether this reasoning segment has finished. */
	reasoningDone?: boolean;
	/** Turn-level flag: live reasoning is visible for this turn. */
	liveReasoningVisible?: boolean;
	/** Callback to toggle the turn-level live reasoning flag. */
	onToggleLiveReasoning?: () => void;
}

/**
 * One reasoning block.
 *
 * - While streaming and hidden: renders nothing (zero rows).
 * - While streaming and liveReasoningVisible: shows live reasoning with ✻ glyph.
 * - When done: shows "✻ Thought for X" header; clicking expands to show content.
 * - The bracket (time/tokens) is clickable only while live reasoning is streaming.
 */
export function ReasoningMessage({
	lines,
	streaming,
	expanded,
	onToggle,
	startRow,
	clipTop,
	visibleRows,
	width,
	durationMs = 0,
	reasoningDone = false,
	liveReasoningVisible = false,
	onToggleLiveReasoning,
}: ReasoningMessageProps) {
	const bracketRef = useRef<DOMElement>(null);

	// While streaming and not live-visible: render nothing (zero rows)
	if (streaming && !liveReasoningVisible) {
		return null;
	}

	// Single mouse handler for both header click and bracket click
	useMouse((event: MouseEvent) => {
		if (event.row < startRow || event.row >= startRow + visibleRows) return;
		if (clipTop !== 0) return; // only handle clicks on the first visible row

		const isHeaderRow = event.row === startRow;

		if (event.name === 'left-press' && isHeaderRow) {
			onToggle(); // expand/collapse the reasoning block
			return;
		}

		// Bracket click for live reasoning (only while streaming)
		if (!streaming || !liveReasoningVisible || !onToggleLiveReasoning) return;
		if (event.name !== 'left-press') return; // ignore double-click, move, etc.

		// Measure bracket on demand (synchronous, like Scroll.tsx)
		if (bracketRef.current) {
			const rect = measureElement(bracketRef.current);
			if (!rect) return;
			// Mouse coords are 1-based; measureElement returns 0-based
			const col = event.col - 1;
			const row = event.row - 1;
			if (row === rect.y && col >= rect.x && col < rect.x + rect.width) {
				onToggleLiveReasoning();
			}
		}
	});

	// Done state: show "✻ Thought for X" header, expand on click
	if (reasoningDone && !streaming) {
		const header = `Thought for ${formatDuration(durationMs)}`;
		// Content lines indent under the header; the header owns the only
		// ✻ glyph.
		const headerContent = expanded
			? lines.map((line, index) => (
					<Box
						key={index}
						width={width}
						height={1}
						flexShrink={0}
						flexDirection="row"
					>
						<Text>{' '.repeat(GLYPH_INDENT)}</Text>
						<Box flexGrow={1} height={1}>
							<Text wrap="truncate" dimColor>
								{line.content}
							</Text>
						</Box>
					</Box>
			  ))
			: null;

		return (
			<Box ref={bracketRef} width={width} height={expanded ? Math.max(1, lines.length) + 1 : 1} flexShrink={0} flexDirection="column">
				<Box flexDirection="row" height={1} flexShrink={0}>
					<Text dimColor>{THOUGHT_GLYPH} </Text>
					<Text dimColor>{renderInlineMarkdown(header)}</Text>
				</Box>
				{headerContent}
			</Box>
		);
	}

	// Live streaming state (liveReasoningVisible = true)
	const height = Math.max(1, lines.length);
	return (
		<Box ref={bracketRef} width={width} height={height} flexShrink={0} flexDirection="column">
			{lines.map((line, index) => (
				<Box
					key={index}
					width={width}
					height={1}
					flexShrink={0}
					flexDirection="row"
				>
					{index === 0 ? (
						<>
							<Text dimColor>{THOUGHT_GLYPH}</Text>
							<Text> </Text>
						</>
					) : (
						<Text>{' '.repeat(GLYPH_INDENT)}</Text>
					)}
					<Box flexGrow={1} height={1}>
						<Text wrap="truncate" dimColor>
							{line.content}
						</Text>
					</Box>
				</Box>
			))}
		</Box>
	);
}
