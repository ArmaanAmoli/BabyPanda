import React, {useMemo} from 'react';
import {useViewPortMessage} from '../hooks/useViewPortMessage';
import {useTerminal} from '../hooks/useTerminal';
import {PADDING_APP} from '../layout';
import {useVisibleMessages} from '../hooks/useVisibleMessages';
import {useMessageHistory} from '../hooks/useMessageHistroy';
import {useSettings} from '../hooks/useSettings';
import {pandaBannerRows} from '../utils/pandaBanner';
import {TranscriptList} from './TranscriptList';

/**
 * The parent session's transcript.
 *
 * All of the rendering lives in TranscriptList, which the subagent view shares;
 * this component only supplies the parent's messages, its banner and the
 * message the keyboard focus is on.
 */
export function ChatBox({
	height,
	sessionId,
}: {
	height: number;
	sessionId: string;
}) {
	const {viewPortMessages} = useViewPortMessage();
	const {messageHistory} = useMessageHistory();
	const {columns} = useTerminal();
	const {focusedMessageIndex} = useVisibleMessages();
	const settings = useSettings();

	const chatWidth = Math.max(10, columns - 2 * PADDING_APP);

	const bannerRows = useMemo(
		() => pandaBannerRows(sessionId, chatWidth),
		[sessionId, chatWidth],
	);

	return (
		<TranscriptList
			messages={messageHistory}
			viewPortMessages={viewPortMessages}
			height={height}
			banner={bannerRows}
			responding={settings.responding.responding}
			focusMessageIndex={focusedMessageIndex}
		/>
	);
}
