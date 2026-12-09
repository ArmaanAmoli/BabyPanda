import React, {useMemo, useRef, useState} from 'react';
import {Box, Text, type DOMElement} from 'ink';
import type {ToolCallBatch} from '../types';
import {useMouse} from '../hooks/useMouse';
import {useScroll} from '../hooks/useScroll';
import type {MouseEvent} from '../utils/terminal/mouse';
import {
	buildToolCallLayout,
	type LayoutRow,
	type LayoutRowSpan,
	resolveRowClick,
	rowSpanAtLine,
	COMMAND_GAP,
} from '../utils/toolCallLayout';
import {
	bulletGlyph,
	bulletTargetMax,
	statusColor,
	type BulletView,
} from '../utils/toolCallBullets';
import {
	linkDisplayText,
	osc8Link,
	supportsOsc8Hyperlinks,
	truncateEnd,
} from '../utils/formatLink';
import {DiffViewer} from './DiffViewer';
import {DIFF_ADDED_TEXT, DIFF_REMOVED_TEXT} from '../theme';
import {renderInlineMarkdown} from '../utils/renderMarkdown';

export interface ToolCallMessageProps {
	batch: ToolCallBatch;
	expanded: boolean;
	onToggleGroup: () => void;
	isDiffExpanded: (callId: string) => boolean;
	onToggleDiff: (callId: string) => void;
	isCommandExpanded: (bulletKey: string) => boolean;
	onToggleCommand: (bulletKey: string) => void;
	/** First visible terminal row of this item (1-based). */
	startRow: number;
	/** Rows clipped above the viewport. */
	clipTop: number;
	/** Visible rows of this item in the viewport. */
	visibleRows: number;
	chatHeight: number;
	width: number;
	/** Subtle fill used when this tool-call block is focused by keyboard navigation. */
	backgroundColor?: string;
}

/**
 * One assistant message's tool calls as a bullet block.
 *
 * A batch of several calls renders a square `■ N tools` root that folds the
 * whole batch; a batch of one flattens to a lone `●`. Each bullet is a
 * status-coloured dot plus a white verb and a dim target, and clicking it
 * expands that call's own diff, command or error. Status lives entirely in
 * the dot's colour, so red and green never appear in the text.
 */
export function ToolCallMessage({
	batch,
	expanded,
	onToggleGroup,
	isDiffExpanded,
	onToggleDiff,
	isCommandExpanded,
	onToggleCommand,
	startRow,
	clipTop,
	visibleRows,
	chatHeight,
	width,
	backgroundColor,
}: ToolCallMessageProps) {
	const layout = useMemo(
		() =>
			buildToolCallLayout(batch, {
				expanded,
				isDiffExpanded,
				isCommandExpanded,
				chatHeight,
				width,
			}),
		[batch, expanded, isDiffExpanded, isCommandExpanded, chatHeight, width],
	);
	const height = layout.height;
	const maxGroupScroll = Math.max(0, layout.expandedFullHeight - height);
	const [groupScrollTop, setGroupScrollTop] = useState(0);
	const rootRef = useRef<DOMElement>(null);
	// Content can shrink when a diff collapses; never leave the window past its end.
	const scrollTop = Math.min(groupScrollTop, maxGroupScroll);

	useScroll(
		{
			ref: rootRef,
			getScrollState: () => ({
				scrollTop,
				scrollHeight: layout.expandedFullHeight,
				innerHeight: height,
			}),
			scrollBy: delta => {
				setGroupScrollTop(current =>
					Math.max(0, Math.min(maxGroupScroll, current + delta)),
				);
			},
		},
		expanded && maxGroupScroll > 0,
	);

	const spanAt = (line: number): LayoutRowSpan | undefined =>
		rowSpanAtLine(layout.rowSpans, line);

	useMouse((event: MouseEvent) => {
		if (event.row < startRow || event.row >= startRow + visibleRows) return;
		// map the terminal row to a content line of the (possibly internally
		// scrolled) content, then to the row that occupies that line
		const logicalRow = clipTop + (event.row - startRow) + scrollTop;
		if (event.name === 'left-press') {
			const span = spanAt(logicalRow);
			const action = resolveRowClick(span, logicalRow, layout.hasRoot);
			switch (action.type) {
				case 'toggleGroup':
					onToggleGroup();
					return;
				case 'toggleDiff':
					onToggleDiff(action.callId);
					break;
				case 'toggleCommand':
					onToggleCommand(action.key);
					break;
				case 'ignore':
					return;
			}
			// A collapsed group renders no diff or command rows, so a click
			// that asks for one has to reveal them first.
			if (!expanded) onToggleGroup();
		}
	});

	// Collapsing a rooted batch always hides its bullets, so the hint follows
	// hasRoot. expandedFullHeight is 0 while collapsed, so comparing it to
	// collapsedHeight here would keep the hint hidden exactly when it applies.
	const canExpand = layout.hasRoot;

	const renderRoot = (
		row: Extract<LayoutRow, {type: 'root'}>,
		index: number,
	) => {
		return (
			<Box key={index} height={1} flexShrink={0}>
				<Text color={statusColor(row.status)}>■</Text>
				<Text> </Text>
				<Text wrap="truncate">
					{row.callCount} tool{row.callCount === 1 ? '' : 's'}
				</Text>
				{!expanded && canExpand && (
					<Text dimColor wrap="truncate">
						{' '}
						· click to expand
					</Text>
				)}
			</Box>
		);
	};

	const renderBullet = (bullet: BulletView, index: number) => {
		const targetMax = bulletTargetMax(bullet, width);
		let targetText: string;
		if (bullet.link) {
			const display = linkDisplayText(bullet.link, targetMax);
			targetText = supportsOsc8Hyperlinks()
				? osc8Link(bullet.link, display)
				: display;
		} else {
			targetText = renderInlineMarkdown(truncateEnd(bullet.target, targetMax), {
				literal: bullet.targetKind === 'literal',
			});
		}

		return (
			<Box
				key={index}
				width={width}
				height={1}
				flexShrink={0}
				paddingLeft={bullet.indent}
			>
				<Text color={statusColor(bullet.status)}>
					{bulletGlyph(bullet.status)}
				</Text>
				<Text> </Text>
				<Text wrap="truncate">{bullet.verb}</Text>
				<Text> </Text>
				<Text> </Text>
				{/* literal targets emit no SGR of their own, so ink's dim
				    survives; inline-markdown targets do, so they stay default
				    foreground to avoid half-dimmed output */}
				<Text dimColor={bullet.targetKind === 'literal'} wrap="truncate">
					{targetText}
				</Text>
				{bullet.diffStats !== undefined ? (
					<Text wrap="truncate">
						<Text dimColor> · </Text>
						<Text color={DIFF_ADDED_TEXT}>+{bullet.diffStats.added}</Text>{' '}
						<Text color={DIFF_REMOVED_TEXT}>−{bullet.diffStats.removed}</Text>
					</Text>
				) : (
					bullet.stats !== undefined &&
					bullet.stats.length > 0 && (
						<Text dimColor wrap="truncate">
							{' '}
							{bullet.stats}
						</Text>
					)
				)}
			</Box>
		);
	};

	const renderRow = (
		row: LayoutRow,
		index: number,
		clipTop = 0,
		visibleRows = 1,
	) => {
		switch (row.type) {
			case 'root':
				return renderRoot(row, index);
			case 'bullet':
				return renderBullet(row.bullet, index);
			case 'error':
				return (
					<Box
						key={index}
						height={1}
						flexShrink={0}
						paddingLeft={row.bullet.indent + 2}
					>
						<Text wrap="truncate">
							{renderInlineMarkdown(row.bullet.error ?? 'failed')}
						</Text>
					</Box>
				);
			case 'command':
				// continuation of an expanded shell command: wrapped to the
				// content width so it never crosses the message boundary
				return (
					<Box
						key={index}
						height={1}
						flexShrink={0}
						paddingLeft={row.bullet.indent + COMMAND_GAP}
					>
						<Text dimColor wrap="truncate">
							{renderInlineMarkdown(row.line, {literal: true})}
						</Text>
					</Box>
				);
			case 'diff':
				return (
					<Box key={index} flexShrink={0} paddingLeft={row.indent}>
						<DiffViewer
							diff={row.diff}
							expanded={isDiffExpanded(row.call.id)}
							width={width - row.indent}
							chatHeight={chatHeight}
							clipTop={clipTop}
							visibleRows={visibleRows}
						/>
					</Box>
				);
		}
	};

	return (
		<Box
			ref={rootRef}
			height={height}
			flexShrink={0}
			flexDirection="column"
			width={width}
			backgroundColor={backgroundColor}
		>
			<Box flexShrink={0} flexDirection="column">
				{/* Render only the visible window. Nested overflow clips do not
				    compose in Ink: an inner clip replaces the ancestor's clip,
				    which used to let diff rows paint over neighbouring messages. */}
				{layout.rowSpans.flatMap(span => {
					const start = Math.max(span.start, scrollTop);
					const end = Math.min(span.start + span.lines, scrollTop + height);
					if (end <= start) return [];
					return [
						renderRow(span.row, span.index, start - span.start, end - start),
					];
				})}
			</Box>
		</Box>
	);
}
