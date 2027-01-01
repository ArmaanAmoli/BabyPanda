import React from 'react';
import {Box, Text, useApp} from 'ink';
import {useState, useEffect, useRef} from 'react';
import PromptBox from './components/promptBox';
import {
	GAP_CHAT_BOX_PROMPT_BOX,
	GAP_MENU_STATUS_BAR,
	PADDING_APP,
	getCommandMenuMaxHeight,
	getInputColumnWidth,
} from './layout';
import {getPromptLineCount, getPromptWrapWidth} from './utils/promptLayout';
import {
	getImageSegments,
	initializeImageIdFromHistory,
	isEmptyPrompt,
	promptText,
	textValue,
	type PromptValue,
} from './utils/promptValue';
import {buildUserContent, userContentToDisplay} from './utils/userContent';
import {
	ProviderSetupBox,
	SlashCommandMenu,
	WebApiKeyBox,
} from './components/commandMenu';
import {ChatBox} from './components/ChatBox';
import {SubAgentView} from './components/SubAgentView';
import {StatusBar} from './components/statusBar';
import {BypassBadge} from './components/bypassBadge';
import {
	ContentType,
	ReasoningEffort,
	Role,
	WsEventTypes,
	EXA_PROVIDER,
} from '@baby-panda/types';
import type {WsEventMessage} from '@baby-panda/types';
import {getMessages, getProviders, saveProviderKey} from './services/requests';
import {getSessionName, renameSession} from './services/requests';
import {getWebApiKeys, saveWebApiKey} from './services/requests';
import {useSession} from './hooks/useSession';
import {
	PermissionBox,
	getPermissionBoxHeight,
	usePermissionModal,
} from './components/permissionBox';
import usePendingPermissionMessages from './hooks/usePendingPermissionMessages';
import {useMessageHistory} from './hooks/useMessageHistroy';
import useSocket from './hooks/useSocket';
import {useTerminal} from './hooks/useTerminal';
import type {Focused} from './types';
import {decodeToolCallBatch} from './types';
import {useToolCallUi} from './hooks/useToolCallUi';
import {useReasoningUi} from './hooks/useReasoningUi';
import {useInput} from 'ink';
import {useVisibleMessages} from './hooks/useVisibleMessages';
import {copyToClipboard} from './utils/copyToClipboard';
import {executeCommand} from './utils/commands/executeCommands';
import {parseMcpCommand} from './utils/commands/mcpCommand';
import {getSkillsFiles, loadMcpServers} from '@baby-panda/utils';
import type {SkillFile, ConfiguredMcpServer} from '@baby-panda/utils';
import {McpMenu, TOOL_ROWS, type McpMenuRow} from './components/mcpMenu';
import {
	BackgroundProcessMenu,
	ExitConfirmBox,
} from './components/backgroundProcessMenu';
import {useMcp} from './context/McpContext';
import {useBackgroundProcesses} from './context/BackgroundProcessContext';
import {splitSkillInvocation} from './utils/skillInvocation';
import {enqueuePendingSkillMessage} from './utils/pendingSkillMessages';
import {useSettings} from './hooks/useSettings';
import {RespondingStatus} from './components/respondingStatus';
import {activityLabel} from './utils/activityLabel';
import {activitySignature} from './utils/activitySignature';
import {useToolCalls} from './hooks/useToolCalls';
import {getMessageGroups} from './utils/messageGroups';
import {buildTranscriptBoxes} from './utils/responseSlots';
import {getSlashMenuHeight, type SlashMenuEntry} from './utils/slashMenuLayout';
import {useSubAgents} from './context/SubAgents';
import {
	buildViewOptions,
	hasMultipleViews,
	isViewSelectorActive,
	MAIN_VIEW,
} from './utils/viewSelector';
import {nextBypassPermissions} from './utils/bypass';

const SLASH_COMMANDS: {name: string; description: string}[] = [
	{name: 'provider', description: 'switch provider'},
	{name: 'model', description: 'switch model'},
	{name: 'efforts', description: 'set reasoning effort'},
	{
		name: 'web-api-keys',
		description: 'add or change the Exa key for web search',
	},
	{name: 'api-key', description: 'change the Nvidia or Exa API key'},
	{name: 'rename-session', description: 'rename this session'},
	{
		name: 'mcp',
		description: 'manage external MCP servers (add, remove, connect)',
	},
	{
		name: 'background-process',
		description: 'list and manage background shell processes',
	},
	{
		name: 'bypass',
		description: 'toggle bypass mode for shell permissions',
	},
];
export default function App() {
	const {exit} = useApp();
	const [focus, setFocus] = useState<Focused | null>('PromptBox');
	const socket = useSocket();
	const sessionState = useSession();
	const {pendingPermissionMessages} = usePendingPermissionMessages();
	const sessionId = sessionState.sessionId;
	// The label at the right edge of the status bar. It is read once and then
	// kept locally, so a rename is reflected without another round trip.
	const [sessionName, setSessionName] = useState('');
	const {messageHistory, setMessageHistory, lastRole} = useMessageHistory();
	const {
		subagents,
		activeView,
		pendingView,
		cyclePendingView,
		applyPendingView,
	} = useSubAgents();
	const viewOptions = React.useMemo(
		() => buildViewOptions(subagents),
		[subagents],
	);
	const activeSubAgent =
		activeView === MAIN_VIEW
			? undefined
			: subagents.find(subagent => subagent.callId === activeView);
	// The prompt belongs to the parent agent, so it is only usable in `main`.
	const promptEnabled = activeSubAgent == null;
	// Everything the keyboard acts on belongs to the transcript on screen, so
	// the handlers below read the active view rather than the parent's history.
	const viewMessages = activeSubAgent?.messages ?? messageHistory;
	// The rendered view namespaces its reasoning keys with the subagent's call
	// id, so the toggle below has to build the same key.
	const reasoningKeyPrefix = activeSubAgent ? `${activeSubAgent.callId}-` : '';
	const messageGroups = getMessageGroups(viewMessages);
	const [prompt, setPrompt] = useState<PromptValue>(() => textValue(''));
	const [isCommand, setIsCommand] = useState(false);
	const [skills, setSkills] = useState<SkillFile[]>([]);
	const [slashMenuOpen, setSlashMenuOpen] = useState(false);
	const [providersLoaded, setProvidersLoaded] = useState(false);
	const [providerLoadError, setProviderLoadError] = useState<string | null>(
		null,
	);
	const [setupProviderName, setSetupProviderName] = useState<string>();
	// Web tools are opt-in. `null` = still loading, `true` = a key is saved,
	// `false` = none saved (the prompt shows once, then the notice stays).
	const [webKeyConfigured, setWebKeyConfigured] = useState<boolean | null>(
		null,
	);
	const [showWebKeyPrompt, setShowWebKeyPrompt] = useState(false);
	// `/mcp`: the interactive server menu, plus the merged config it renders
	// (re-read whenever the menu opens, so out-of-TUI `babypanda mcp` changes
	// show up). The open detail view lives here too, because it changes how
	// much room the menu needs.
	const [mcpMenuOpen, setMcpMenuOpen] = useState(false);
	const [mcpDetailName, setMcpDetailName] = useState<string | null>(null);
	const [mcpConfig, setMcpConfig] = useState<ConfiguredMcpServer[]>([]);
	const mcp = useMcp();
	const backgroundProcesses = useBackgroundProcesses();
	// `/background-process`: the interactive process list, owned by the
	// keyboard while it is open.
	const [backgroundMenuOpen, setBackgroundMenuOpen] = useState(false);
	// Exit confirmation when the user presses Ctrl+C with processes still
	// running.
	const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
	// Set when "Close and exit" chose killAll: exit only once the agent
	// pushes the empty list, so stopServer() cannot run before the WS message
	// is sent.
	const [pendingExitAfterKill, setPendingExitAfterKill] = useState(false);
	// const [webKeyPromptDismissed, setWebKeyPromptDismissed] = useState(false);
	// `/api-key` flow: which credential is being changed — a model provider
	// name (e.g. Nvidia) or EXA_PROVIDER. `null` = no key-change box open.
	const [keyChangeTarget, setKeyChangeTarget] = useState<string | null>(null);
	const [clipboardStatus, setClipboardStatus] = useState<string>();
	const clipboardStatusTimer = useRef<
		ReturnType<typeof setTimeout> | undefined
	>(undefined);
	// While a permission prompt is up this takes the app's own keypresses, so
	// Tab, the chat shortcuts and the escape handler cannot act on a tree the
	// user is not looking at.
	usePermissionModal();
	const {rows, columns} = useTerminal();
	const {focusMessage, moveFocus, focusedMessageIndex} = useVisibleMessages();
	const settings = useSettings();
	// The bypass badge flips optimistically on send and is then reconciled
	// by the server's setting push. The ref mirrors the latest intended
	// value so two rapid /bypass invocations compute opposite targets even
	// before React re-renders or the first acknowledgement arrives.
	const bypassTargetRef = useRef(settings.bypass.bypassPermissions);
	const {clearToolCalls} = useToolCalls();
	const {toggleGroup} = useToolCallUi();
	const {toggleReasoning} = useReasoningUi();
	const responding = settings.responding.responding;
	const statusLabel = activityLabel(
		settings.compaction.compacting,
		pendingPermissionMessages.length > 0,
	);

	// Turn-scoped state for the bracket: start time and token count.
	// Reset when responding goes false -> true (new turn).
	const [turnStartTime, setTurnStartTime] = useState<number | null>(null);
	useEffect(() => {
		if (responding) {
			setTurnStartTime(Date.now());
		} else {
			setTurnStartTime(null);
		}
	}, [responding]);

	// Token count from the agent (via token_usage WS event -> settings.model.turnOutputTokens)
	const turnOutputTokens = settings.model.turnOutputTokens ?? 0;
	// The responding verb rotates only when this changes: the stream switching
	// between prose and thinking, or a new tool call being appended. Derived
	// purely from the history, so it is memoised rather than recomputed (with a
	// tool-batch JSON decode) on every render.
	const activityKey = React.useMemo(
		() => activitySignature(messageHistory),
		[messageHistory],
	);
	// Whether the view selector owns the arrows and Enter right now. The
	// responding row draws the hint from this, and the prompt box answers the
	// keys from the same predicate, so the two can never disagree.
	const selectorActive = isViewSelectorActive(
		viewOptions,
		isEmptyPrompt(prompt),
		!promptEnabled,
	);
	const transcriptBoxes = buildTranscriptBoxes(viewMessages);
	const refreshSkills = () => {
		getSkillsFiles()
			.then(setSkills)
			.catch(error =>
				showClipboardStatus(`Skill loading failed: ${String(error)}`),
			);
	};
	const onChange = (value: PromptValue) => {
		const text = promptText(value);
		if (text.startsWith('/') && !promptText(prompt).startsWith('/')) {
			// entering slash mode: pick up skills added since startup and open the menu
			refreshSkills();
			setSlashMenuOpen(true);
		} else if (!text.startsWith('/')) {
			setSlashMenuOpen(false);
		}
		setIsCommand(text.startsWith('/'));
		setPrompt(value);
	};
	const activeProvider =
		settings.providers.providers.find(
			provider => provider.provider === settings.model.provider,
		) ?? settings.providers.providers[0];
	const needsProviderKey =
		providersLoaded && activeProvider != null && !activeProvider.hasKey;
	const setupProvider = settings.providers.providers.find(
		provider => provider.provider === setupProviderName,
	);
	const command = promptText(prompt).trim().split(/\s+/)[0];
	// Every menu below is driven by what is typed in the prompt box, so they
	// all stand down while it is disabled: a menu left open would take the
	// arrows and Enter for itself and strand the user in the subagent view.
	const showProviderMenu =
		isCommand && promptEnabled && command === '/provider';
	const showModelMenu =
		isCommand &&
		promptEnabled &&
		command === '/model' &&
		activeProvider != null;
	const showEffortMenu =
		isCommand &&
		promptEnabled &&
		command === '/efforts' &&
		activeProvider != null;
	const showKeyMenu = isCommand && promptEnabled && command === '/api-key';
	const keyMenuItems = React.useMemo(() => {
		const items: SlashMenuEntry[] = settings.providers.providers.map(
			provider => ({
				name: provider.provider,
				description: `model provider${
					provider.hasKey ? ' · key saved' : ' · no key yet'
				}`,
				value: provider.provider,
			}),
		);
		items.push({
			name: EXA_PROVIDER,
			description: `web search${
				webKeyConfigured ? ' · key saved' : ' · no key yet'
			}`,
			value: EXA_PROVIDER,
		});
		return items;
	}, [settings.providers.providers, webKeyConfigured]);
	const changeKeyProvider =
		keyChangeTarget != null && keyChangeTarget !== EXA_PROVIDER
			? settings.providers.providers.find(
					provider => provider.provider === keyChangeTarget,
			  )
			: undefined;
	// The change box only makes sense once the mandatory provider setup is
	// done, so it never competes with the first-run provider prompt.
	const showChangeKeyBox =
		keyChangeTarget != null &&
		!needsProviderKey &&
		(changeKeyProvider != null || keyChangeTarget === EXA_PROVIDER);
	const slashQuery = isCommand ? (command ?? '').slice(1).toLowerCase() : '';
	const slashItems = React.useMemo(() => {
		const items: SlashMenuEntry[] = [];
		for (const cmd of SLASH_COMMANDS) {
			if (cmd.name.includes(slashQuery)) {
				items.push({
					name: cmd.name,
					description: cmd.description,
					value: `command:${cmd.name}`,
				});
			}
		}
		for (const skill of skills) {
			if (skill.name.includes(slashQuery)) {
				// The argument hint belongs to the explanation, not the name: in
				// the name column it stretches the column until every name has to
				// be cut short to make room for one long one.
				const hint = skill.argumentHint ? ` ${skill.argumentHint}` : '';
				items.push({
					name: skill.name,
					description: `${skill.description}${hint} (${skill.source})`,
					value: `skill:${skill.name}`,
				});
			}
		}
		return items;
	}, [skills, slashQuery]);
	// The provider list is shared by the first-run setup and `/provider`: both
	// are picking a model provider, and the key state is what differs.
	const providerItems = React.useMemo(
		() =>
			settings.providers.providers.map(provider => ({
				name: provider.provider,
				description: provider.hasKey
					? 'model provider'
					: 'model provider · API key required',
				value: provider.provider,
			})),
		[settings.providers.providers],
	);
	const modelItems = React.useMemo(
		() =>
			(activeProvider?.models ?? []).map(model => ({
				name: model.model,
				description: `${model.contextLength.toLocaleString()} context${
					model.model === settings.model.model ? ' · in use' : ''
				}`,
				value: model.model,
			})),
		[activeProvider, settings.model.model],
	);
	const effortItems = React.useMemo(
		() =>
			settings.model.reasoningEfforts.map(effort => ({
				name: effort,
				description: effort === settings.model.reasoningEffort ? 'in use' : '',
				value: effort,
			})),
		[settings.model.reasoningEfforts, settings.model.reasoningEffort],
	);
	// The /mcp menu rows: the merged config provides the target (command or
	// URL), the server's status pushes provide the live state. A status whose
	// server is no longer configured still shows, as "not configured".
	const mcpRows = React.useMemo<McpMenuRow[]>(() => {
		const statusByName = new Map(
			mcp.servers.map(server => [server.name, server]),
		);
		const rows: McpMenuRow[] = mcpConfig.map(server => {
			const status = statusByName.get(server.name);
			const target =
				server.config.transport === 'stdio'
					? [server.config.command, ...server.config.args].join(' ')
					: server.config.url;
			return {
				name: server.name,
				scope: server.scope,
				status: status?.status ?? 'disconnected',
				transport: server.config.transport,
				target,
				...(status?.status === 'connected'
					? {toolCount: status.toolCount, tools: status.tools}
					: {}),
				...(status?.status === 'failed' ? {error: status.error} : {}),
			};
		});
		for (const status of mcp.servers) {
			if (mcpConfig.some(server => server.name === status.name)) continue;
			rows.push({
				name: status.name,
				scope: status.scope,
				status: status.status,
			});
		}
		return rows;
	}, [mcpConfig, mcp.servers]);
	const showSlashMenu =
		slashMenuOpen &&
		promptEnabled &&
		!showProviderMenu &&
		!showModelMenu &&
		!showEffortMenu &&
		!showKeyMenu &&
		slashItems.length > 0;
	const statusHeight = 1;
	// The responding status row sits just above the prompt box. It only needs a
	// row of its own while there is something to say: a live activity, or a view
	// to switch to.
	const showRespondingRow = responding || hasMultipleViews(viewOptions);
	const respondingRowHeight = showRespondingRow ? 1 : 0;
	const promptMaxHeight = Math.min(8, Math.max(3, Math.floor(rows * 0.25)));
	// While a paste chip is expanded the box grows so the pasted text is actually
	// readable, still leaving the chat area and status bar at least four rows.
	const expandedPromptMaxHeight = Math.max(
		promptMaxHeight,
		Math.min(Math.floor(rows * 0.6), Math.max(4, rows - 4)),
	);
	const hasExpandedPaste = prompt.segments.some(
		segment => segment.kind === 'paste' && !segment.collapsed,
	);
	const promptCeiling = hasExpandedPaste
		? expandedPromptMaxHeight
		: promptMaxHeight;
	const promptWidth = getPromptWrapWidth(columns, PADDING_APP);
	const promptLineCount = getPromptLineCount(prompt, promptWidth);
	// The prompt box draws a rule above and below the input, so it is exactly
	// that tall. The view selector row now lives above the box, not inside it.
	const promptHeight = Math.min(promptCeiling, promptLineCount + 2);
	// the permission box grows with the command length so every option
	// stays visible; it is capped so the prompt and status bar keep room
	const permissionContent = pendingPermissionMessages.at(-1)?.content;
	const permissionBoxWidth = getInputColumnWidth(columns);
	const permissionContentHeight =
		permissionContent == null
			? 0
			: getPermissionBoxHeight(permissionContent, permissionBoxWidth);
	// A permission prompt is modal: the prompt box and the command menu step out
	// of the way while it is up. Their state lives here, not in them, so hiding
	// them loses nothing — the prompt text is still in `prompt` when they return.
	const permissionPending = pendingPermissionMessages.length > 0;
	const permissionMaxHeight = Math.max(
		4,
		rows - statusHeight - promptHeight - GAP_CHAT_BOX_PROMPT_BOX - 1,
	);
	// The bottom activity area is reserved for permission prompts. Thinking
	// and compaction are signalled by the status-bar indicator, so ordinary
	// streaming hands these rows back to the chat.
	const activityHeight =
		pendingPermissionMessages.length > 0
			? Math.min(permissionContentHeight, permissionMaxHeight)
			: 0;
	const setupLimit = getCommandMenuMaxHeight(
		rows - statusHeight - promptHeight - activityHeight - 2,
	);
	// Every menu is measured at the width it draws at, because its height is
	// the wrapped description lines of its entries rather than the entry count.
	const menuWidth = getInputColumnWidth(columns);
	const setupMenuHeight =
		needsProviderKey && !setupProvider
			? getSlashMenuHeight(providerItems, menuWidth, setupLimit)
			: 0;
	// The first-run key prompt carries a title, an escape hint and the input.
	const setupBoxHeight = needsProviderKey && setupProvider ? 4 : 0;
	const setupHeight = setupMenuHeight + setupBoxHeight;
	// The Exa prompt is optional and comes second: while a provider key is
	// still missing it stays hidden, so the two never compete for keystrokes
	// and the provider is always resolved first.
	const webKeyPromptVisible =
		showWebKeyPrompt &&
		providersLoaded &&
		!needsProviderKey &&
		!providerLoadError;
	const webKeyPromptHeight = webKeyPromptVisible ? 5 : 0;
	// Both change-key boxes carry a title, an escape hint and the input, so
	// they need 5 rows (the first-run provider setup box stays at 4).
	const changeKeyHeight = showChangeKeyBox ? 5 : 0;
	const menuLimit = getCommandMenuMaxHeight(
		rows -
			statusHeight -
			promptHeight -
			activityHeight -
			setupHeight -
			changeKeyHeight -
			1,
	);
	const providerMenuHeight =
		showProviderMenu &&
		!permissionPending &&
		!backgroundMenuOpen &&
		!exitConfirmOpen
			? getSlashMenuHeight(providerItems, menuWidth, menuLimit)
			: 0;
	const modelMenuHeight =
		showModelMenu &&
		!permissionPending &&
		!backgroundMenuOpen &&
		!exitConfirmOpen
			? getSlashMenuHeight(modelItems, menuWidth, menuLimit)
			: 0;
	const effortMenuHeight =
		showEffortMenu &&
		!permissionPending &&
		!backgroundMenuOpen &&
		!exitConfirmOpen
			? getSlashMenuHeight(effortItems, menuWidth, menuLimit)
			: 0;
	const keyMenuHeight =
		showKeyMenu && !permissionPending && !backgroundMenuOpen && !exitConfirmOpen
			? getSlashMenuHeight(keyMenuItems, menuWidth, menuLimit)
			: 0;
	const slashMenuVisible =
		showSlashMenu &&
		!permissionPending &&
		!backgroundMenuOpen &&
		!exitConfirmOpen;
	const slashMenuHeight = slashMenuVisible
		? getSlashMenuHeight(slashItems, menuWidth, menuLimit)
		: 0;
	const mcpMenuVisible =
		mcpMenuOpen &&
		!permissionPending &&
		!backgroundMenuOpen &&
		!exitConfirmOpen;
	// The detail view is taller: header, target, up to five tool rows and the
	// hint line. The list is its rows plus the hint.
	const mcpDetailRow =
		mcpDetailName === null
			? undefined
			: mcpRows.find(row => row.name === mcpDetailName);
	const mcpMenuHeight = mcpMenuVisible
		? mcpDetailRow === undefined
			? Math.min(mcpRows.length + 2, menuLimit)
			: Math.min(
					3 + Math.min(mcpDetailRow.tools?.length ?? 0, TOOL_ROWS) + 1,
					menuLimit,
			  )
		: 0;
	// The menu is the last thing above the status bar, so it is the one that
	// owes the gap.
	const slashMenuGap = slashMenuVisible ? GAP_MENU_STATUS_BAR : 0;
	const fixedBottomRows =
		setupMenuHeight +
		providerMenuHeight +
		modelMenuHeight +
		effortMenuHeight +
		keyMenuHeight +
		slashMenuHeight +
		mcpMenuHeight +
		slashMenuGap +
		respondingRowHeight +
		activityHeight +
		setupBoxHeight +
		webKeyPromptHeight +
		changeKeyHeight;

	// Cap a panel so the chat area keeps a few rows even when the terminal
	// is short and a panel asks for more rows than are left.
	const overlayRoom = Math.max(2, rows - fixedBottomRows - 4);

	const backgroundMenuHeight = backgroundMenuOpen
		? Math.min(
				// top rule + air row + process rows (at least one) + gap +
				// hint line + bottom rule
				5 + Math.max(1, backgroundProcesses.processes.length),
				overlayRoom,
		  )
		: 0;
	const exitConfirmHeight = exitConfirmOpen
		? Math.min(
				// top rule + air row + subtitle + two options + gap +
				// hint line + bottom rule
				8,
				overlayRoom,
		  )
		: 0;
	const overlayOpen = backgroundMenuOpen || exitConfirmOpen;
	const overlayHeight = backgroundMenuHeight + exitConfirmHeight;
	// When an overlay is open it replaces the prompt box and the status bar
	// in the bottom section, so bottomHeight grows by the panel's height
	// instead of by those two. The chat formula below stays the same and
	// returns to normal as soon as the overlay closes.
	const bottomHeight =
		fixedBottomRows +
		(overlayOpen ? overlayHeight : promptHeight + statusHeight);
	const chatHeight = Math.max(1, rows - bottomHeight - GAP_CHAT_BOX_PROMPT_BOX);

	useEffect(() => {
		refreshSkills();
	}, []);

	// Authoritative pushes (ack, reconnect, or context update) win over the
	// optimistic value once they land.
	useEffect(() => {
		bypassTargetRef.current = settings.bypass.bypassPermissions;
	}, [settings.bypass.bypassPermissions]);

	useEffect(() => {
		let cancelled = false;
		const loadProviders = async () => {
			try {
				const providers = await getProviders();
				if (cancelled) return;
				settings.providers.setProviders(providers);
				setProviderLoadError(null);
				if (!providers.some(provider => provider.hasKey)) {
					setSetupProviderName(undefined);
				}
				setProvidersLoaded(true);
			} catch (error) {
				if (cancelled) return;
				setProviderLoadError(String(error));
				// Don't set providersLoaded = true so the provider prompt
				// can still be shown on retry.
			}
		};
		loadProviders();
		return () => {
			cancelled = true;
		};
	}, []);

	// Web search is optional, so a missing key is not an error: prompt once at
	// startup and leave a notice behind if the user skips it.
	// Only check after providers have loaded so the NVIDIA key prompt
	// always appears first.
	useEffect(() => {
		if (!providersLoaded) return;
		void getWebApiKeys()
			.then(keys => {
				const configured = keys.some(
					key =>
						key.provider?.toLowerCase() === EXA_PROVIDER.toLowerCase() &&
						key.hasKey,
				);
				setWebKeyConfigured(configured);
				if (!configured) setShowWebKeyPrompt(true);
			})
			.catch(error => {
				setWebKeyConfigured(false);
				setShowWebKeyPrompt(true);
				showClipboardStatus(`Web key check failed: ${String(error)}`);
			});
	}, [providersLoaded]);

	const selectProvider = (providerName: string) => {
		const provider = settings.providers.providers.find(
			item => item.provider === providerName,
		);
		const model = provider?.models[0];
		if (!provider || !model) return;
		settings.model.setModelState({
			provider: provider.provider,
			model: model.model,
			contextWindow: model.contextLength,
			contextWindowUsed: 0,
		});
		if (provider.hasKey) {
			socket?.send(
				JSON.stringify({
					eventType: WsEventTypes.setting,
					setting: {provider: provider.provider, model: model.model},
				}),
			);
		}
		setPrompt(textValue(''));
		setIsCommand(false);
	};

	const selectModel = (modelName: string) => {
		const model = activeProvider?.models.find(item => item.model === modelName);
		if (!activeProvider || !model) return;
		settings.model.setModelState({
			provider: activeProvider.provider,
			model: model.model,
			contextWindow: model.contextLength,
			contextWindowUsed: 0,
			reasoningEfforts: model.reasoningEfforts,
			reasoningEffort: model.reasoningEfforts[0] ?? ReasoningEffort.none,
		});
		socket?.send(
			JSON.stringify({
				eventType: WsEventTypes.setting,
				setting: {
					provider: activeProvider.provider,
					model: model.model,
					reasoningEffort: model.reasoningEfforts[0] ?? ReasoningEffort.none,
				},
			}),
		);
		setPrompt(textValue('/efforts'));
		setIsCommand(true);
	};

	const selectEffort = (reasoningEffort: string) => {
		const selectedEffort = reasoningEffort as ReasoningEffort;
		settings.model.setModelState({reasoningEffort: selectedEffort});
		socket?.send(
			JSON.stringify({
				eventType: WsEventTypes.setting,
				setting: {reasoningEffort: selectedEffort},
			}),
		);
		setPrompt(textValue(''));
		setIsCommand(false);
	};

	// `/mcp`: the menu re-reads the config on open, so a server added by
	// `babypanda mcp add` in another terminal shows up without a restart.
	const openMcpMenu = () => {
		void loadMcpServers()
			.then(setMcpConfig)
			.catch(error =>
				showClipboardStatus(`MCP config failed: ${String(error)}`),
			);
		setMcpMenuOpen(true);
	};

	const sendMcpAction = (message: Record<string, unknown>) => {
		socket?.send(JSON.stringify({eventType: WsEventTypes.mcp, ...message}));
	};

	const onSlashSelect = (value: string) => {
		setSlashMenuOpen(false);
		if (value.startsWith('skill:')) {
			// complete the input, do not submit; the user presses enter to send
			setPrompt(textValue(`/${value.slice('skill:'.length)} `));
			setIsCommand(true);
		} else {
			setPrompt(textValue(`/${value.slice('command:'.length)}`));
			setIsCommand(true);
		}
	};

	const onKeyMenuSelect = (value: string) => {
		setKeyChangeTarget(value);
		setSlashMenuOpen(false);
		setPrompt(textValue(''));
		setIsCommand(false);
	};

	const onSubmit = async () => {
		if (isEmptyPrompt(prompt)) {
			return;
		}
		const images = getImageSegments(prompt);
		if (isCommand) {
			if (showProviderMenu || showModelMenu || showEffortMenu || showKeyMenu)
				return;
			// Image chips are never skill arguments: the invocation is parsed
			// from the text only, with an image acting as a space so tokens
			// never merge across one. The images ride on the user message.
			const invocationText = prompt.segments
				.map(segment => (segment.kind === 'image' ? ' ' : segment.text))
				.join('');
			const parts = invocationText.trim().split(/\s+/);
			const token = (parts[0] ?? '').substring(1);
			// commands win collisions; otherwise a matching skill name activates the skill
			const skill = skills.find(item => item.name === token);
			if (skill) {
				setSlashMenuOpen(false);
				// only the declared positional arguments belong to the skill; the
				// leftover text is the user's message and waits for the skill to load
				const {args, message} = splitSkillInvocation(
					parts.slice(1),
					skill.arguments?.length ?? 0,
				);
				if (message || images.length > 0) {
					const placeholders = images.map(image => image.text).join(' ');
					const messageText = [message, placeholders].filter(Boolean).join(' ');
					enqueuePendingSkillMessage(
						skill.name,
						buildUserContent(messageText, prompt),
					);
				}
				const skillMessage: WsEventMessage = {
					eventType: WsEventTypes.skill,
					name: skill.name,
					...(args ? {args} : {}),
				};
				socket?.send(JSON.stringify(skillMessage));
				setPrompt(textValue(''));
				setIsCommand(false);
				return;
			}
			// Commands take text only; dropping pasted images silently would
			// surprise the user, so the submit is blocked instead.
			if (images.length > 0) {
				showClipboardStatus("Commands can't carry images — remove them first");
				return;
			}
			if (token === 'bypass') {
				// Without a socket there is nothing to send, so the badge must
				// not flip either; the user keeps the current state.
				if (!socket) {
					showClipboardStatus('Not connected — cannot toggle bypass mode');
				} else {
					// Optimistic flip: the ref holds the latest intended value, so
					// rapid invocations alternate even before the ack arrives.
					const target = nextBypassPermissions(bypassTargetRef.current);
					bypassTargetRef.current = target;
					settings.bypass.setBypassPermissions(target);
					socket.send(
						JSON.stringify({
							eventType: WsEventTypes.setting,
							setting: {bypassPermissions: target},
						}),
					);
				}
				setPrompt(textValue(''));
				setIsCommand(false);
				setSlashMenuOpen(false);
				return;
			}
			// execute command
			if (token === 'rename-session') {
				// everything after the command word, so a name may contain spaces
				const requested = invocationText
					.trim()
					.slice(token.length + 1)
					.trim();
				if (requested.length === 0) {
					showClipboardStatus('Usage: /rename-session <name>');
				} else {
					void renameSession(sessionId, requested)
						.then(name => {
							setSessionName(name);
							showClipboardStatus(`Session renamed to ${name}`);
						})
						.catch(error =>
							showClipboardStatus(`Rename failed: ${String(error)}`),
						);
				}
				setPrompt(textValue(''));
				setIsCommand(false);
				setSlashMenuOpen(false);
				return;
			}
			if (token === 'web-api-keys') {
				setPrompt(textValue(''));
				setIsCommand(false);
				setSlashMenuOpen(false);
				setShowWebKeyPrompt(true);
				return;
			}
			if (token === 'mcp') {
				// Same grammar as `babypanda mcp ...`: add/remove write the
				// config through the agent (single writer), connect/disconnect
				// act on the live session, and a bare /mcp (or /mcp list) opens
				// the interactive menu.
				const command = parseMcpCommand(parts.slice(1));
				switch (command.kind) {
					case 'list':
						openMcpMenu();
						break;
					case 'add':
						sendMcpAction({
							action: 'add',
							name: command.name,
							scope: command.scope,
							config: command.config,
							force: command.force,
						});
						showClipboardStatus(`Adding MCP server "${command.name}"…`);
						break;
					case 'remove':
						sendMcpAction({
							action: 'remove',
							name: command.name,
							...(command.scope !== undefined ? {scope: command.scope} : {}),
						});
						showClipboardStatus(`Removing MCP server "${command.name}"…`);
						break;
					case 'connect':
						sendMcpAction({action: 'connect', name: command.name});
						showClipboardStatus(`Connecting MCP server "${command.name}"…`);
						break;
					case 'disconnect':
						sendMcpAction({action: 'disconnect', name: command.name});
						showClipboardStatus(`Disconnecting MCP server "${command.name}"…`);
						break;
					case 'error':
						showClipboardStatus(command.message);
						break;
				}
				setPrompt(textValue(''));
				setIsCommand(false);
				setSlashMenuOpen(false);
				return;
			}
			if (token === 'background-process') {
				setPrompt(textValue(''));
				setIsCommand(false);
				setSlashMenuOpen(false);
				setBackgroundMenuOpen(true);
				socket?.send(
					JSON.stringify({
						eventType: WsEventTypes.background,
						action: 'list',
					}),
				);
				return;
			}
			try {
				const setting = executeCommand(promptText(prompt));
				const wsMessage: WsEventMessage = {
					eventType: WsEventTypes.setting,
					setting,
				};

				if (setting.reasoningEffort !== undefined) {
					settings.model.setModelState({
						reasoningEffort: setting.reasoningEffort,
					});
				}
				socket?.send(JSON.stringify(wsMessage));
			} catch (error) {
				// unknown slash input: local error only, nothing is sent
				showClipboardStatus(`Unknown command or skill: ${String(error)}`);
			}
			setPrompt(textValue(''));
			setIsCommand(false);
			setSlashMenuOpen(false);
			return;
		}
		const content = buildUserContent(promptText(prompt), prompt);
		setMessageHistory(prev => [
			...prev,
			{
				role: Role.user,
				content: userContentToDisplay(content),
				createdAt: Date.now(),
			},
		]);
		lastRole.current = Role.user;
		setPrompt(textValue(''));
		settings.responding.setResponding(true);
		clearToolCalls();

		const wsMessage: WsEventMessage = {
			eventType: WsEventTypes.message,
			role: Role.user,
			content,
		};
		socket?.send(JSON.stringify(wsMessage));
	};

	useEffect(() => {
		const loadSessionName = async () => {
			try {
				setSessionName(await getSessionName(sessionId));
			} catch (error) {
				// The status bar simply stays without a label; the session id
				// next to it still identifies the session.
				showClipboardStatus(`Session name unavailable: ${String(error)}`);
			}
		};
		loadSessionName();
	}, []);

	useEffect(() => {
		const getHistory = async () => {
			const history = await getMessages(sessionId);
			// Continue image numbering after the highest chip already in the
			// transcript, so a paste after a reload never reuses a name.
			initializeImageIdFromHistory(history.map(message => message.content));
			setMessageHistory(history);
		};
		getHistory();
	}, []);

	useEffect(
		() => () => {
			if (clipboardStatusTimer.current) {
				clearTimeout(clipboardStatusTimer.current);
			}
		},
		[],
	);

	const showClipboardStatus = (status: string) => {
		setClipboardStatus(status);
		if (clipboardStatusTimer.current) {
			clearTimeout(clipboardStatusTimer.current);
		}
		clipboardStatusTimer.current = setTimeout(() => {
			setClipboardStatus(undefined);
		}, 2000);
	};

	// The server pushes a fresh status list after every connect/disconnect/
	// remove; re-read the merged config then too, so a server removed with
	// `x` disappears from the open menu right away instead of lingering as a
	// stale row built from the config snapshot taken when the menu opened.
	const mcpServers = mcp.servers;
	useEffect(() => {
		let cancelled = false;
		loadMcpServers()
			.then(config => {
				if (cancelled) return;
				setMcpConfig(config);
				setMcpDetailName(current =>
					current && !config.some(server => server.name === current)
						? null
						: current,
				);
			})
			.catch(error => {
				if (!cancelled) {
					showClipboardStatus(`MCP config failed: ${String(error)}`);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [mcpServers]);

	// Exit was deferred while background processes were still running: once
	// the agent pushes the empty list after killAll, actually leave. This
	// avoids stopServer() running before process.exit() and dropping the
	// fire-and-forget killAll WS message.
	useEffect(() => {
		if (pendingExitAfterKill && backgroundProcesses.processes.length === 0) {
			exit();
		}
	}, [pendingExitAfterKill, backgroundProcesses.processes.length, exit]);

	useInput((_input, key) => {
		// Ctrl+C is handled here rather than left to Ink's `exitOnCtrlC`,
		// which compares the raw chunk with `input === '\x03'`. That misses
		// two real cases: a terminal reporting the key through the Kitty
		// keyboard protocol sends `ESC [ 99 ; 5 u` instead, and a chunk that
		// carries Ctrl+C alongside any other byte fails the exact match too.
		// `useInput` parses the keypress either way, so both arrive here as
		// ctrl + c.
		if (key.ctrl && _input === 'c') {
			// With processes still running, ask before closing them: a bare
			// exit() would kill the server before the killAll WS message is
			// sent, dropping it. Defer the real exit until the empty list is
			// pushed back.
			if (backgroundProcesses.processes.length > 0 && !pendingExitAfterKill) {
				// Close any open background-process list so only the exit
				// confirmation owns the keyboard.
				setBackgroundMenuOpen(false);
				setExitConfirmOpen(true);
				return;
			}
			exit();
			return;
		}
		// A chunk carrying Ctrl+C alongside any other byte parses as a single
		// unnamed keypress, so `key.ctrl` is false and the check above misses
		// it. The ETX byte is unambiguous wherever it appears.
		if (_input.includes('\u0003')) {
			if (backgroundProcesses.processes.length > 0 && !pendingExitAfterKill) {
				setBackgroundMenuOpen(false);
				setExitConfirmOpen(true);
				return;
			}
			exit();
			return;
		}
		// The /mcp menu, the /background-process list and the exit
		// confirmation each own the keyboard while open.
		if (mcpMenuOpen || backgroundMenuOpen || exitConfirmOpen) {
			return;
		}
		if (key.tab) {
			const newFocus: Focused = focus === 'ChatBox' ? 'PromptBox' : 'ChatBox';
			setFocus(newFocus);
			const recentMessage = viewMessages.at(-1);
			if (newFocus === 'ChatBox' && recentMessage) {
				focusMessage(viewMessages.length - 1);
			} else if (newFocus === 'PromptBox') {
				focusMessage(null);
			}
		}

		if (key.upArrow) {
			if (focus === 'ChatBox') {
				moveFocus(-1);
			}
		}
		if (key.downArrow) {
			if (focus === 'ChatBox') {
				moveFocus(1);
			}
		}
		if (_input === 'y' && focus === 'ChatBox') {
			const selectedGroup =
				focusedMessageIndex === null
					? undefined
					: messageGroups.find(group => group.includes(focusedMessageIndex));
			if (selectedGroup) {
				const content = selectedGroup
					.map(index => viewMessages[index]?.content)
					.filter((value): value is string => value !== undefined)
					.join('\n');
				void copyToClipboard(content)
					.then(() => {
						showClipboardStatus('Copied to clipboard');
					})
					.catch(error => {
						showClipboardStatus(`Copy failed: ${String(error)}`);
					});
			}
		}
		if (_input === ' ' && focus === 'ChatBox' && focusedMessageIndex !== null) {
			// expand/collapse the focused reasoning block or tool-call group
			const focusedMessage = viewMessages[focusedMessageIndex];
			if (focusedMessage?.role === ContentType.reasoning_content) {
				// the reasoning key is the owning box's first message index,
				// prefixed exactly as the rendered view prefixes it
				const box = transcriptBoxes.find(
					candidate =>
						candidate.kind === 'reasoning' &&
						candidate.indices.includes(focusedMessageIndex),
				);
				if (box?.kind === 'reasoning') {
					toggleReasoning(`reasoning-${reasoningKeyPrefix}${box.indices[0]}`);
				}
				return;
			}
			if (focusedMessage?.role === ContentType.tool_call) {
				const batch = decodeToolCallBatch(focusedMessage.content);
				if (batch) {
					toggleGroup(batch.id);
				}
			}
		}
		if (key.escape) {
			// Only the visible prompt is dismissible. Testing the raw flag
			// here would let an escape meant for the provider setup (or for
			// blurring focus) silently cancel the Exa prompt that is still
			// waiting its turn.
			if (webKeyPromptVisible) {
				setShowWebKeyPrompt(false);
				return;
			}
			if (showChangeKeyBox) {
				// cancel the change; the saved key is untouched
				setKeyChangeTarget(null);
				return;
			}
			if (showChangeKeyBox) {
				// cancel the change; the saved key is untouched
				setKeyChangeTarget(null);
				return;
			}
			if (slashMenuOpen) {
				setSlashMenuOpen(false);
				return;
			}
			if (focus != null) {
				setFocus(null);
				focusMessage(null);
			}
		}
	});

	return (
		<Box flexDirection="column" width={columns} height={rows} padding={0}>
			<Box
				height="100%"
				width="100%"
				paddingX={PADDING_APP}
				flexDirection="column"
				gap={GAP_CHAT_BOX_PROMPT_BOX}
			>
				<Box height={chatHeight} flexDirection="column" overflow="hidden">
					{/* Mouse rows are 1-based, so the chat region starts at row 1.
					    This also keeps the visible line count (end - start + 1)
					    equal to the container height (rows - HEIGHT_OF_PROMPT_BOX).
					    The banner is the first item inside ChatBox, so it scrolls
					    up with the transcript rather than being erased on input.
					    A subagent view replaces the whole region: its transcript
					    is the only place that work is visible. */}
					{activeSubAgent ? (
						<SubAgentView subagent={activeSubAgent} height={chatHeight} />
					) : (
						<ChatBox height={chatHeight} sessionId={sessionId} />
					)}
				</Box>

				<Box
					flexDirection={'column'}
					width="100%"
					height={bottomHeight}
					justifyContent={'flex-end'}
					overflow="hidden"
				>
					{permissionPending && (
						<Box height={activityHeight} width="100%">
							<PermissionBox />
						</Box>
					)}

					{needsProviderKey && !setupProvider && (
						<Box height={setupMenuHeight} width="100%">
							<SlashCommandMenu
								items={providerItems}
								onSelect={setSetupProviderName}
								limit={setupLimit}
							/>
						</Box>
					)}

					{webKeyPromptVisible && (
						<Box height={webKeyPromptHeight} width="100%">
							<WebApiKeyBox
								onSubmit={key => {
									void saveWebApiKey(key)
										.then(() => {
											setWebKeyConfigured(true);
											setShowWebKeyPrompt(false);
											showClipboardStatus(
												'Exa API key saved — web search is enabled',
											);
										})
										.catch(error => {
											showClipboardStatus(
												`Could not save Exa key: ${String(error)}`,
											);
										});
								}}
							/>
						</Box>
					)}

					{showChangeKeyBox && changeKeyProvider && (
						<Box height={changeKeyHeight} width="100%">
							<ProviderSetupBox
								provider={changeKeyProvider}
								changeMode
								onSubmit={key => {
									void saveProviderKey(
										changeKeyProvider.provider,
										changeKeyProvider.endpoint,
										key,
									)
										.then(() => {
											settings.providers.setProviders(previous =>
												previous.map(provider =>
													provider.provider === changeKeyProvider.provider
														? {...provider, hasKey: true}
														: provider,
												),
											);
											// Only the active provider's key is held by the
											// running agent, so push it over the socket to apply
											// the change without a restart. Other providers pick
											// the new key up from the database when /provider
											// selects them.
											if (
												settings.model.provider === changeKeyProvider.provider
											) {
												socket?.send(
													JSON.stringify({
														eventType: WsEventTypes.setting,
														setting: {apiKey: key},
													}),
												);
											}
											setKeyChangeTarget(null);
											showClipboardStatus(
												`${changeKeyProvider.provider} API key updated`,
											);
										})
										.catch(error => {
											showClipboardStatus(
												`Could not save ${
													changeKeyProvider.provider
												} key: ${String(error)}`,
											);
										});
								}}
							/>
						</Box>
					)}

					{showChangeKeyBox && keyChangeTarget === EXA_PROVIDER && (
						<Box height={changeKeyHeight} width="100%">
							<WebApiKeyBox
								changeMode
								onSubmit={key => {
									void saveWebApiKey(key)
										.then(() => {
											setWebKeyConfigured(true);
											setKeyChangeTarget(null);
											showClipboardStatus(
												'Exa API key updated — web search is enabled',
											);
										})
										.catch(error => {
											showClipboardStatus(
												`Could not save Exa key: ${String(error)}`,
											);
										});
								}}
							/>
						</Box>
					)}

					{needsProviderKey && setupProvider && (
						<Box height={setupBoxHeight} width="100%">
							<ProviderSetupBox
								provider={setupProvider}
								onSubmit={key => {
									void saveProviderKey(
										setupProvider.provider,
										setupProvider.endpoint,
										key,
									)
										.then(() => {
											settings.providers.setProviders(previous =>
												previous.map(provider =>
													provider.provider === setupProvider.provider
														? {...provider, hasKey: true}
														: provider,
												),
											);
											const model = setupProvider.models[0];
											if (model) {
												settings.model.setModelState({
													provider: setupProvider.provider,
													model: model.model,
													contextWindow: model.contextLength,
													contextWindowUsed: 0,
												});
											}
											socket?.send(
												JSON.stringify({
													eventType: WsEventTypes.setting,
													setting: {
														apiKey: key,
														provider: setupProvider.provider,
														model: model?.model,
													},
												}),
											);
											setSetupProviderName(undefined);
										})
										.catch(error => {
											setClipboardStatus(
												`Provider setup failed: ${String(error)}`,
											);
										});
								}}
							/>
						</Box>
					)}

					{!needsProviderKey && !showWebKeyPrompt && (
						<>
							{showProviderMenu && !permissionPending && (
								<Box height={providerMenuHeight} width="100%">
									<SlashCommandMenu
										items={providerItems}
										onSelect={selectProvider}
										limit={menuLimit}
									/>
								</Box>
							)}
							{showModelMenu && !permissionPending && (
								<Box height={modelMenuHeight} width="100%">
									<SlashCommandMenu
										items={modelItems}
										onSelect={selectModel}
										limit={menuLimit}
									/>
								</Box>
							)}
							{showEffortMenu && !permissionPending && (
								<Box height={effortMenuHeight} width="100%">
									<SlashCommandMenu
										items={effortItems}
										onSelect={selectEffort}
										limit={menuLimit}
									/>
								</Box>
							)}
							{showKeyMenu && !permissionPending && (
								<Box height={keyMenuHeight} width="100%">
									<SlashCommandMenu
										items={keyMenuItems}
										onSelect={onKeyMenuSelect}
										limit={menuLimit}
									/>
								</Box>
							)}
						</>
					)}

					{/* The live activity sits just above the prompt box: the verb
					    (or the compaction / permission state) on the left, and the
					    view selector on the right once there is somewhere to go. */}
					{showRespondingRow && (
						<Box height={1} width="100%">
							<RespondingStatus
								responding={responding}
								statusLabel={statusLabel}
								activityKey={activityKey}
								viewOptions={viewOptions}
								pendingView={pendingView}
								selectorActive={selectorActive}
								turnStartTime={turnStartTime ?? undefined}
								turnOutputTokens={turnOutputTokens}
							/>
						</Box>
					)}

					{!needsProviderKey &&
						!showWebKeyPrompt &&
						!showChangeKeyBox &&
						!permissionPending &&
						!backgroundMenuOpen &&
						!exitConfirmOpen && (
							<Box height={promptHeight} width="100%">
								<PromptBox
									placeholder={'Write a message... '}
									value={prompt}
									onChange={onChange}
									onSubmit={onSubmit}
									active={
										focus === 'PromptBox' &&
										!mcpMenuOpen &&
										!backgroundMenuOpen &&
										!exitConfirmOpen
									}
									maxHeight={promptHeight}
									menuOpen={showSlashMenu || mcpMenuOpen}
									onStatus={showClipboardStatus}
									selectorActive={selectorActive}
									onCycleView={cyclePendingView}
									onApplyView={applyPendingView}
									// The prompt is the parent agent's, so it stays
									// out of the way while a subagent's transcript
									// is on screen.
									disabled={!promptEnabled}
								/>
							</Box>
						)}

					{/* The slash menu hangs off the bottom of the prompt box: the
					    box's own rule separates the input from the list, exactly as
					    the reference layout does. */}
					{slashMenuVisible && (
						<Box height={slashMenuHeight} width="100%">
							<SlashCommandMenu
								items={slashItems}
								onSelect={onSlashSelect}
								limit={menuLimit}
							/>
						</Box>
					)}

					{/* Breathing room between the menu's last row and the status
					    bar, so a wrapped continuation does not read as part of it. */}
					{slashMenuGap > 0 && <Box height={slashMenuGap} width="100%" />}

					{mcpMenuVisible && (
						<Box height={mcpMenuHeight} width="100%">
							<McpMenu
								rows={mcpRows}
								detailName={mcpDetailName}
								onOpenDetail={setMcpDetailName}
								onCloseDetail={() => setMcpDetailName(null)}
								onClose={() => {
									setMcpMenuOpen(false);
									setMcpDetailName(null);
								}}
								onConnect={name => sendMcpAction({action: 'connect', name})}
								onDisconnect={name =>
									sendMcpAction({action: 'disconnect', name})
								}
								onRemove={name => {
									const row = mcpRows.find(item => item.name === name);
									sendMcpAction({
										action: 'remove',
										name,
										...(row ? {scope: row.scope} : {}),
									});
								}}
								limit={menuLimit}
							/>
						</Box>
					)}
					{backgroundMenuOpen && (
						<Box width="100%">
							<BackgroundProcessMenu
								isOpen
								onClose={() => setBackgroundMenuOpen(false)}
							/>
						</Box>
					)}
					{exitConfirmOpen && (
						<Box width="100%">
							<ExitConfirmBox
								isOpen
								processCount={backgroundProcesses.processes.length}
								onCloseAndExit={() => {
									setExitConfirmOpen(false);
									setPendingExitAfterKill(true);
									socket?.send(
										JSON.stringify({
											eventType: WsEventTypes.background,
											action: 'killAll',
										}),
									);
								}}
								onExitAnyway={() => {
									setExitConfirmOpen(false);
									exit();
								}}
								onCancel={() => setExitConfirmOpen(false)}
							/>
						</Box>
					)}
					{!needsProviderKey &&
						!showWebKeyPrompt &&
						!showChangeKeyBox &&
						!backgroundMenuOpen &&
						!exitConfirmOpen && (
							<Box height={statusHeight}>
								<StatusBar
									sessionId={sessionId}
									sessionName={sessionName}
									provider={settings.model.provider}
									model={settings.model.model}
									reasoningEffort={settings.model.reasoningEffort}
									contextWindow={settings.model.contextWindow}
									contextWindowUsed={settings.model.contextWindowUsed}
									webSearchOff={webKeyConfigured === false}
								/>
							</Box>
						)}
				</Box>
			</Box>
			{/* Anchored to the top-right corner like the clipboard toast, but
			    always visible while bypass mode is on. */}
			<BypassBadge enabled={settings.bypass.bypassPermissions} />
			{clipboardStatus && (
				<Box
					position="absolute"
					top={4}
					right={2}
					paddingX={1}
					paddingY={0}
					borderStyle="round"
					borderColor={
						clipboardStatus.startsWith('Copy failed') ? '#d66b6b' : '#7fc7a4'
					}
				>
					<Text
						color={
							clipboardStatus.startsWith('Copy failed') ? '#f08a8a' : '#9fe3bd'
						}
					>
						{clipboardStatus}
					</Text>
				</Box>
			)}
		</Box>
	);
}
