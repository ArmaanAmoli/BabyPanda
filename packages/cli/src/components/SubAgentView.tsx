import React, {useMemo} from 'react';
import {Box, Text} from 'ink';
import {useTerminal} from '../hooks/useTerminal';
import {STATUS_DONE, STATUS_FAILED, STATUS_RUNNING, TEXT_WHITE} from '../theme';
import {buildViewPortMessages} from '../utils/viewPortMessages';
import type {SubAgentState, SubAgentStatus} from '../utils/subAgentTranscript';
import {TranscriptList} from './TranscriptList';

/** Height of the header row that names the run. */
const HEADER_HEIGHT = 1;

function statusColor(status: SubAgentStatus): string {
	if (status === 'running') return STATUS_RUNNING;
	if (status === 'failed') return STATUS_FAILED;
	return STATUS_DONE;
}

/**
 * One subagent's private transcript.
 *
 * The parent session only ever keeps the subagent's aggregate result, so this
 * view is the only place its work is visible: the prompt it was given, its
 * reasoning, its prose and every tool call it made, live. It renders through
 * the same TranscriptList as the parent's chat, so a tool call reads exactly
 * the same in both.
 */
export function SubAgentView({
	subagent,
	height,
}: {
	subagent: SubAgentState;
	height: number;
}) {
	const {columns} = useTerminal();
	const viewPortMessages = useMemo(
		() => buildViewPortMessages(subagent.messages, columns),
		[subagent.messages, columns],
	);
	const listHeight = Math.max(1, height - HEADER_HEIGHT);

	return (
		<Box flexDirection="column" overflow="hidden" height={height}>
			<Box height={HEADER_HEIGHT} width="100%" flexShrink={0}>
				<Text wrap="truncate">
					<Text color={statusColor(subagent.status)}>●</Text>
					<Text> </Text>
					<Text color={TEXT_WHITE}>{subagent.name}</Text>
					<Text dimColor>
						{` · ${subagent.purpose} · ${subagent.model} · ${subagent.reasoningEffort} · ${subagent.status}`}
					</Text>
				</Text>
			</Box>
			<TranscriptList
				messages={subagent.messages}
				viewPortMessages={viewPortMessages}
				height={listHeight}
				responding={subagent.status === 'running'}
				// The subagent's own transcript owns its expand state: without
				// the prefix its first reasoning block would share a key with
				// the parent's.
				keyPrefix={`${subagent.callId}-`}
			/>
		</Box>
	);
}
