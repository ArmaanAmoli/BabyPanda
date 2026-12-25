import React, {useState} from 'react';
import {SessionProvider} from '../context/SessionDetails';
import {SubAgentsProvider} from '../context/SubAgents';
import {PendingPermissionMessagesProvider} from '../context/PendingPermissionMessages';
import {SocketProvider} from '../context/WebSocket';
import {McpProvider} from '../context/McpContext';
import {BackgroundProcessProvider} from '../context/BackgroundProcessContext';
import {MessageHistoryProvider} from '../context/MessageHistory';
import {ViewPortMessageProvider} from '../context/ViewPortMessage';
import {VisibleMessageProvider} from '../context/VisibleMessages';
import {ToolCallsProvider} from '../context/ToolCalls';
import {ToolCallUiProvider} from '../context/ToolCallUi';
import {ReasoningUiProvider} from '../context/ReasoningUi';
import {deleteSession, touchSession} from '@baby-panda/db';
import App from '../app';
import {startSession} from '../services/requests';
import {SessionPicker} from './sessionPicker';
import type {SessionSummary} from '../commands/sessions';

/**
 * Decides what the terminal UI starts on.
 *
 * With a session already resolved — by `babypanda open <id>`, the historical
 * `babypanda <id>` form, or a choice made in the picker — the app mounts as it
 * always has. Without one, the picker is shown instead, and the providers
 * below are deliberately not mounted: every one of them reads the session's
 * messages, model settings or socket, and none of that exists yet.
 */
export function SessionGate({
	sessionId,
	sessions,
	loadError = null,
	onSessionOpened,
}: {
	/** The session to open straight away, when the arguments named one. */
	sessionId: string | null;
	/** The directory's sessions, most recently active first. */
	sessions: SessionSummary[] | null;
	/** Why the session list could not be read, when it could not be. */
	loadError?: string | null;
	/** Called once a session exists, so the host can print its farewell. */
	onSessionOpened: (sessionId: string) => void;
}) {
	const [chosen, setChosen] = useState(sessionId);
	// The picker's list is state so a deletion can drop its row without
	// waiting for the host to re-read the directory.
	const [pickerSessions, setPickerSessions] = useState<SessionSummary[]>(
		sessions ?? [],
	);

	if (chosen !== null) {
		return (
			<SessionProvider id={chosen}>
				{/* Outermost of the transcript providers: the socket feeds it, the
				    focus model walks whichever view it has open, and the app
				    renders it. */}
				<SubAgentsProvider>
					<MessageHistoryProvider>
						<PendingPermissionMessagesProvider>
							<ViewPortMessageProvider>
								<VisibleMessageProvider>
									<ToolCallsProvider>
										<McpProvider>
											<BackgroundProcessProvider>
												<SocketProvider>
													<ToolCallUiProvider>
														<ReasoningUiProvider>
															<App />
														</ReasoningUiProvider>
													</ToolCallUiProvider>
												</SocketProvider>
											</BackgroundProcessProvider>
										</McpProvider>
									</ToolCallsProvider>
								</VisibleMessageProvider>
							</ViewPortMessageProvider>
						</PendingPermissionMessagesProvider>
					</MessageHistoryProvider>
				</SubAgentsProvider>
			</SessionProvider>
		);
	}

	const open = async (id: string) => {
		// Opening a session is using it, so the picker's choice counts as
		// activity exactly as `babypanda open <id>` does.
		await touchSession(id);
		onSessionOpened(id);
		setChosen(id);
	};

	const removeSession = async (id: string) => {
		await deleteSession(id);
		setPickerSessions(prev => prev.filter(s => s.id !== id));
	};

	return (
		<SessionPicker
			sessions={pickerSessions}
			loadError={loadError}
			onOpen={open}
			onNewSession={async () => {
				const id = await startSession();
				onSessionOpened(id);
				setChosen(id);
			}}
			onDelete={removeSession}
		/>
	);
}
