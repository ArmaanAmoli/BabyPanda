import { BabyPandaClient } from './client';
import { z } from 'zod';
import babyPandaInstructions from './memory/BabyPanda/BabyPanda.md' with { type: 'text' };
import type {
  UserPermission,
  MessagesArray,
  UserMessage,
  SystemMessage,
  AssistantMessage,
  ToolMessage,
  WsToolCallRequest,
  WsToolResultEvent,
  ToolResultRecord,
  CompactionEventPayload,
  MultiModalContent,
  BackgroundProcess,
} from '@baby-panda/types';
import {
  ContentType,
  LogType,
  ReasoningEffort,
  ToolError,
  EXA_PROVIDER,
  WsEventTypes,
} from '@baby-panda/types';
import { Role } from '@baby-panda/types';
import type { SkillMessage } from '@baby-panda/types';
import type { UrlApi } from './types';
import { MessageQueueEvents } from './types';
import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'fs';
import { EventEmitter } from 'events';
import {
  getMessages,
  getSession,
  createMessage,
  getMostRecentCompactionSummary,
  getWebApiKeys,
  updateSession,
} from '@baby-panda/db';
import { Models, ProvidersEnum } from '@agent/config/models';
import {
  appendResponse,
  getContent,
  type RawReplyChunkFromLLM,
} from '@/packages/agent/utils/extractFromRawLLMRes';
import { cleanMessages, normalizeToolCalls } from './utils/cleanMessages';
import { ImageWindow, type ImageWindowHost } from './imageWindow';
import { compaction } from '@agent/memory/services/compaction';
import { projectDir, memoryFile, ensureExistanceOfRequiredFolders } from '@agent/memory/constants';
import { readFromMemory } from '@agent/memory/utils/memory';
import {
  logError,
  getSkillsFiles,
  getSkillsInstructions,
  getSkillByName,
  readSkillBody,
  applySkillArguments,
  wrapSkillContent,
  store,
  dataUrlToBlob,
} from '@baby-panda/utils';
import type { SkillEventPayload } from '@baby-panda/types';
import { AgentToolCallSchema, type AgentToolCall } from './config/tools';
import { baseTools, buildTools, type ModelTool } from './config/tools';
import { getAgentInstructions } from './memory/services/fetchAgentInstructions';
import { ToolExecutor, errorToString, type ToolResultPayload } from './tools/executor';
import { McpConnectionManager, type McpToolCallResult } from './mcp/connectionManager';
import {
  loadMcpServers,
  getMcpServer,
  addMcpServer,
  removeMcpServer,
  type AddMcpServerInput,
  type ConfiguredMcpServer,
} from '@baby-panda/utils';
import {
  MCP_TOOL_PREFIX,
  McpConnectionSchema,
  type McpConnection,
  type McpScope,
  type McpServerStatus,
} from '@baby-panda/types';

const MAX_REQUEST_RETRY = 3;
const cwd = process.cwd();

export interface PermissionAwareAgent {
  setPermission(toolCallId: string, granted: boolean): void;
  setAllowAlwaysTrue(): void;
  setBypassPermissions(enabled: boolean): void;
}

/**
 * The handles the agent keeps for a background shell process: enough to stop
 * it and to write a command to it, plus where its output goes.
 */
export interface BackgroundShellProcess {
  /** Where the command's stdout and stderr are written. */
  logFilePath: string;
  /** Stops the process (and the process group it leads). */
  kill: () => boolean;
  /** Writes to the running command's stdin. */
  write: (data: string) => boolean;
  /** OS process id of the spawned command. */
  pid: number;
  /** Command line that was started. */
  command: string;
  /** Short human-readable name the model gave the process, if any. */
  name?: string;
}

/**
 * One user message dequeued in the agent loop: the hash-only form persisted
 * to the DB, and the in-memory form that keeps data URLs for active images.
 */
interface QueuedUserMessage {
  /** Persisted to the DB: image parts carry only the blob-store hash. */
  stored: UserMessage;
  /** Kept in memory: active images keep their data URL (plus the hash). */
  live: UserMessage;
}
const WEB_TOOLS_UNAVAILABLE_INSTRUCTION =
  'Web search and web page fetching are unavailable: no Exa API key has been ' +
  'configured. Do not attempt to browse the web or claim to have searched it. ' +
  'If the task needs current information from the internet, tell the user they ' +
  'can enable it with the /web-api-keys command.';

/**
 * Number of image parts carried by a message list.
 *
 * Used to tell the user when the active model cannot take images but the
 * context still holds them, so an answer that ignores them is never mistaken
 * for the model having looked.
 */
function countImageParts(messages: MessagesArray): number {
  let count = 0;
  for (const message of messages) {
    if (message.role !== Role.user) continue;
    if (typeof message.content === 'string') continue;
    count += message.content.filter((part) => part.type === 'image').length;
  }
  return count;
}

function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through: malformed arguments become an empty object
  }
  return {};
}

export class BabyPandaAgent extends EventEmitter {
  client: BabyPandaClient;
  private isRunning = false;
  private messageQueue: MessageQueueEvents[] = [];
  private userMessageQueue: QueuedUserMessage[] = [];
  protected messages: MessagesArray = [];
  /**
   * Length of the system preamble at the front of this.messages (index 0).
   * The preamble is rebuilt from source every turn, so its length is owned by
   * the agent rather than guessed positionally. System messages are never
   * persisted, so they carry no DB sequence — this is in-memory only.
   */
  private preambleLength = 0;
  /**
   * The image window: which images are active, their data URLs, and the
   * selection/displacement rules that keep them within the active model's
   * caps. It reads the agent's message list and sequence maps through its
   * host and rewrites image parts in place.
   */
  private readonly imageWindow: ImageWindow;
  /**
   * DB `sequence` of each in-memory message, keyed by the message object so
   * the images array can locate the message carrying a given image.
   */
  private readonly messageSequence = new Map<object, number>();
  /**
   * In-memory message carrying each DB `sequence`, so the images array can
   * locate a message from a sequence.
   */
  private readonly sequenceToMessage = new Map<number, MessagesArray[number]>();
  /**
   * Next DB `sequence` to assign. Kept in sync with the session's
   * `messagesCount` so newly persisted messages match the DB numbering.
   */
  private nextSequence = 0;

  private readonly toolExecutor: ToolExecutor;
  private cwd = cwd;
  public projectDirectoryName = '';
  protected contextWindow: number = 0;
  public contextWindowUsed: number = 0;
  protected systemInstructions: SystemMessage;
  private permissionWaiters = new Map<string, (granted: boolean) => void>(); // tool call id - permissionGranted
  private readonly activeSubAgents = new Set<PermissionAwareAgent>();
  private alwaysAllowBash = false; // when close session we reset this variable thats why not stored in db
  /**
   * Handles of the background shell processes this agent started, keyed by
   * the process id handed to the model.
   *
   * The map is the only place that can reach such a process: the model never
   * receives the handles themselves, only the id, and the `kill_shell` and
   * `shell` tools look them up here.
   */
  private readonly backgroundShellProcesses = new Map<string, BackgroundShellProcess>();
  // Session-scoped and in-memory only, never persisted. Unlike alwaysAllowBash,
  // this one is reversible via setBypassPermissions.
  private bypassPermissions = false;

  // Reasoning timing: set at first reasoning_content delta, cleared at
  // reasoning_end or turn end. Used to emit reasoning_end with durationMs.
  private reasoningStartMs: number | null = null;
  private reasoningAccumulatedMs = 0;
  private reasoningEnded = false;

  // Token estimation for the current turn: finished requests + current
  // request estimate. Reset at turn start (idle -> responding).
  protected turnOutputTokens = 0;
  protected currentRequestEstimate = 0;
  private lastUsageReportAt = 0;

  /** Called by applyUsage when provider reports completion_tokens. */
  replaceRequestEstimateWithActual(completionTokens: number): void {
    this.turnOutputTokens = this.turnOutputTokens - this.currentRequestEstimate + completionTokens;
    this.currentRequestEstimate = completionTokens;
    this.emit(WsEventTypes.token_usage, { outputTokens: this.turnOutputTokens });
  }

  instructions: string;
  model: string;
  provider: ProvidersEnum;
  sessionId: string;
  reasoningEffort: ReasoningEffort;
  numberOfMessages: number = 0;
  /**
   * Tools offered to the model for the current turn. Recomputed per turn so a
   * key saved mid-session (via /web-api-keys) takes effect on the next one.
   */
  protected requestTools: ModelTool[] = baseTools;
  private webToolsConfigured = false;
  /**
   * External MCP support. Connections are created only on an explicit user
   * action (via `/mcp`); the set of connected servers is persisted on the
   * session row and restored on the next open.
   */
  private readonly mcp = new McpConnectionManager();
  private mcpConfig: ConfiguredMcpServer[] = [];
  private mcpConnections: McpConnection[] = [];

  constructor({ url, apikey }: UrlApi, sessionId: string) {
    super();
    this.sessionId = sessionId;
    this.projectDirectoryName = process.cwd().replaceAll('/', '-').replace('-', '');
    this.client = new BabyPandaClient({ url, apikey }, sessionId);
    this.provider = ProvidersEnum.Nvidia;
    this.model = 'minimaxai/minimax-m3.1-flash';
    this.instructions = babyPandaInstructions;
    this.reasoningEffort = ReasoningEffort.none;
    const defaultModel = Models.Nvidia.models[this.model];
    if (!defaultModel) {
      throw new Error(`Unknown default model: ${this.model}`);
    }
    this.contextWindow = defaultModel.contextLength;
    // The default effort is `none`, which not every model accepts (MiniMax
    // answers it with a 400), so it has to be validated here exactly as
    // `setModel` does -- otherwise the very first request is rejected.
    if (!defaultModel.reasoningEfforts.includes(this.reasoningEffort)) {
      this.reasoningEffort = defaultModel.reasoningEfforts[0] ?? ReasoningEffort.none;
    }
    if (!(existsSync(projectDir) && lstatSync(projectDir).isDirectory())) {
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(memoryFile, '');
    }

    this.systemInstructions = {
      role: Role.system,
      content: this.instructions + `user current working directory: "${this.cwd}"`,
    };
    this.toolExecutor = new ToolExecutor({
      parent: this,
      onToolResult: (result) => this.persistAndEmitToolResult(result),
      requestPermission: (permission) => this.requestToolPermission(permission),
      onImageMessage: (message) => this.persistImageMessage(message),
    });
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    const host: ImageWindowHost = {
      get messages() { return self.messages; },
      get model() { return self.model; },
      get provider() { return self.provider; },
      messageSequence: self.messageSequence,
      sequenceToMessage: self.sequenceToMessage,
    };
    this.imageWindow = new ImageWindow(host);
  }

  public async init() {
    await ensureExistanceOfRequiredFolders();
    // Restore the model settings persisted on the session row before the
    // context is built, so a resumed session continues with the model and
    // reasoning effort the user last used instead of the defaults.
    await this.restoreModelSettings();
    // Reconnect the MCP servers this session had connected when it was last
    // closed, so a resumed session keeps its external tools.
    await this.restoreMcpConnections();
    // Sequence numbers are stable DB keys: thread them onto in-memory
    // messages so the images array can locate images by sequence.
    this.nextSequence = (await getSession(this.sessionId))?.[0]?.messagesCount ?? 0;
    this.messages = await this.createContext();
    await this.imageWindow.verify();
  }

  /**
   * Reads the persisted connected set, drops entries whose server is no
   * longer configured (pruning them from the session row too), and connects
   * the rest. A server that fails to connect is remembered as failed and
   * simply contributes no tools.
   */
  private async restoreMcpConnections() {
    const [session] = await getSession(this.sessionId);
    const stored = this.parseStoredMcpConnections(session?.mcpServers);
    const configured = await loadMcpServers();
    this.mcpConfig = configured;
    const configuredNames = new Set(configured.map((server) => server.name));
    const restorable = stored.filter((connection) => configuredNames.has(connection.name));
    this.mcpConnections = restorable;
    if (restorable.length !== stored.length) {
      await this.persistMcpConnections();
    }
    for (const connection of restorable) {
      const server = configured.find((item) => item.name === connection.name);
      if (!server) continue;
      await this.mcp.connect(server.name, server.config);
    }
  }

  private parseStoredMcpConnections(raw: string | null | undefined): McpConnection[] {
    if (raw == null) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    const validated = z.array(McpConnectionSchema).safeParse(parsed);
    return validated.success ? validated.data : [];
  }

  private async persistMcpConnections() {
    await updateSession(this.sessionId, {
      mcpServers: JSON.stringify(this.mcpConnections),
    });
  }

  /**
   * Re-reads the merged MCP configuration and reconciles the live state:
   * servers removed from the config are disconnected, servers whose entry
   * was edited are disconnected (the user reconnects to pick up the change),
   * and persisted connections to servers that no longer exist are pruned
   * from the session row.
   */
  private async syncMcpConfig(): Promise<void> {
    const configured = await loadMcpServers();
    this.mcpConfig = configured;
    const byName = new Map(configured.map((server) => [server.name, server]));

    for (const name of [...this.mcp.getConnectedNames()]) {
      const server = byName.get(name);
      if (server === undefined) {
        await this.mcp.disconnect(name);
        continue;
      }
      const connectedConfig = this.mcp.getConnectedConfig(name);
      if (
        connectedConfig !== undefined &&
        JSON.stringify(connectedConfig) !== JSON.stringify(server.config)
      ) {
        await this.mcp.disconnect(name);
      }
    }

    const kept = this.mcpConnections.filter((connection) => byName.has(connection.name));
    if (kept.length !== this.mcpConnections.length) {
      this.mcpConnections = kept;
      await this.persistMcpConnections();
    }
  }

  /**
   * Refreshes the advertised tool list for this turn: the base list (with the
   * web/image gating the caller already applied) plus the tools of every
   * connected MCP server as `mcp__<server>__<tool>` entries.
   */
  private async refreshMcpTools(): Promise<void> {
    await this.syncMcpConfig();
    const withoutMcp = this.requestTools.filter(
      (tool) => !tool.function.name.startsWith(MCP_TOOL_PREFIX),
    );
    this.requestTools = [...withoutMcp, ...this.mcp.buildModelTools()];
  }

  /** Connects a configured server and persists it on the session row. */
  async connectMcpServer(name: string): Promise<void> {
    const server = this.mcpConfig.find((item) => item.name === name) ?? (await getMcpServer(name));
    if (!server) {
      throw new Error(`MCP server "${name}" is not configured`);
    }
    const connection = await this.mcp.connect(name, server.config);
    if (connection.status === 'connected') {
      this.mcpConnections = [
        ...this.mcpConnections.filter((item) => item.name !== name),
        { name, scope: server.scope },
      ];
      await this.persistMcpConnections();
    }
    this.emitMcpStatus();
  }

  /** Disconnects a server and drops it from the session row. */
  async disconnectMcpServer(name: string): Promise<void> {
    await this.mcp.disconnect(name);
    this.mcpConnections = this.mcpConnections.filter((item) => item.name !== name);
    await this.persistMcpConnections();
    this.emitMcpStatus();
  }

  /** Writes a server into the config, then reconciles the live state. */
  async addMcpServerConfig(input: AddMcpServerInput): Promise<void> {
    await addMcpServer(input);
    await this.syncMcpConfig();
    this.emitMcpStatus();
  }

  /** Removes a server from the config, then reconciles the live state. */
  async removeMcpServerConfig(name: string, scope?: McpScope): Promise<void> {
    await removeMcpServer(name, scope);
    await this.syncMcpConfig();
    this.emitMcpStatus();
  }

  /**
   * The status of every configured server plus any persisted connection whose
   * server is no longer configured, for the `/mcp` menu.
   */
  getMcpStatuses(): McpServerStatus[] {
    const statuses = this.mcp.buildStatuses(this.mcpConfig);
    const configuredNames = new Set(this.mcpConfig.map((server) => server.name));
    for (const connection of this.mcpConnections) {
      if (configuredNames.has(connection.name)) continue;
      statuses.push({
        name: connection.name,
        scope: connection.scope,
        status: 'not-configured',
      });
    }
    return statuses;
  }

  private emitMcpStatus() {
    this.emit('mcp', { servers: this.getMcpStatuses() });
  }

  /** Executes one MCP tool call on behalf of the tool executor. */
  async callMcpTool(
    server: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    return this.mcp.callTool(server, tool, args);
  }

  /** Registers the handles of a background shell process. */
  registerBackgroundShellProcess(processId: string, process: BackgroundShellProcess): void {
    this.backgroundShellProcesses.set(processId, process);
    this.emitBackgroundProcesses();
  }

  /** Drops a background shell process that exited on its own. */
  unregisterBackgroundShellProcess(processId: string): void {
    this.backgroundShellProcesses.delete(processId);
    this.emitBackgroundProcesses();
  }

  /**
   * The handles of a background shell process, or undefined when the id is
   * unknown — the process was never started by this agent, or it exited and
   * was dropped from the registry.
   */
  getBackgroundShellProcess(processId: string): BackgroundShellProcess | undefined {
    return this.backgroundShellProcesses.get(processId);
  }

  /**
   * Stops a background shell process by the id the model was given.
   *
   * `found` is false when the id is unknown — the process was never started
   * by this agent, or it exited and was dropped from the registry. `killed` is
   * false when the process was known but had already exited.
   */
  killBackgroundShellProcess(processId: string): { found: boolean; killed: boolean } {
    const process = this.backgroundShellProcesses.get(processId);
    if (process === undefined) return { found: false, killed: false };
    const killed = process.kill();
    this.backgroundShellProcesses.delete(processId);
    this.emitBackgroundProcesses();
    return { found: true, killed };
  }

  /** Snapshot of every tracked background shell process, for the CLI list view. */
  public getBackgroundShellProcesses(): BackgroundProcess[] {
    return Array.from(this.backgroundShellProcesses.entries()).map(([processId, p]) => ({
      processId,
      pid: p.pid,
      command: p.command,
      logFilePath: p.logFilePath,
      name: p.name,
    }));
  }

  /** Stops every tracked background shell process and refreshes the CLI list. */
  public killAllBackgroundShellProcesses(): void {
    for (const processId of [...this.backgroundShellProcesses.keys()]) {
      this.killBackgroundShellProcess(processId);
    }
  }

  private emitBackgroundProcesses(): void {
    this.emit(WsEventTypes.background, { processes: this.getBackgroundShellProcesses() });
  }

  private async getNoMessages() {
    const session = await getSession(this.sessionId);
    if (!session[0] || session[0].messagesCount == null) {
      throw new Error('Session Id no found');
    }
    this.numberOfMessages = session[0].messagesCount;
  }
  private async getMessageHistory(index: number = 0): Promise<MessagesArray> {
    const messageHistoryFromDb = await getMessages(this.sessionId, index);
    // Stored rows may miss `role` (or hold legacy tool-message content), so
    // every entry is normalized before the history is used for LLM requests.
    const messages = cleanMessages(messageHistoryFromDb);
    // Thread the stable DB sequence onto each in-memory message so the
    // images array can locate messages by sequence, not array position.
    for (let position = 0; position < messageHistoryFromDb.length; position += 1) {
      const message = messages[position];
      const row = messageHistoryFromDb[position];
      if (!message || !row) continue;
      this.messageSequence.set(message, row.sequence);
      this.sequenceToMessage.set(row.sequence, message);
    }
    return messages;
  }

  /**
   * Persists one message row and returns the stable DB `sequence` it was
   * assigned. Every createMessage call site goes through here so the
   * in-memory sequence counter stays in sync with the session's messagesCount.
   */
  private async persistMessage(content: string, role: Role): Promise<number> {
    await createMessage(this.sessionId, content, role);
    return this.nextSequence++;
  }

  private async createContext(): Promise<MessagesArray> {
    this.webToolsConfigured = await this.refreshWebTools();
    const preamble = await this.buildSystemPreamble();
    this.preambleLength = preamble.length;

    let summary: Awaited<ReturnType<typeof getMostRecentCompactionSummary>> | undefined = undefined;
    try {
      summary = await getMostRecentCompactionSummary(this.sessionId);
    } catch (err) {
      logError(
        LogType.agent,
        this.projectDirectoryName,
        this.sessionId,
        'failed to load compaction summary',
        err,
      );
    }

    const messageHistory: MessagesArray = [];
    if (summary) {
      messageHistory.push(JSON.parse(summary.content));
      messageHistory.push(...(await this.getMessageHistory(summary.sequence + 1)));
    } else {
      messageHistory.push(...(await this.getMessageHistory()));
    }

    return [...preamble, ...messageHistory];
  }

  /**
   * Builds the skills system message (SKILLS.md instructions + the list of
   * model-visible skills), or null when no skill is visible to the model.
   * Shared by createContext / buildSystemPreamble so both always agree.
   */
  private async buildSkillsInstruction(): Promise<string | null> {
    const listOfAvailableSkills = (await getSkillsFiles())
      .filter((skill) => !skill.disableModelInvocation) // user-only skills are never listed for the model
      .map((skill) => {
        const hint = skill.argumentHint ? ` ${skill.argumentHint}` : '';
        return `- ${skill.name}${hint} : ${skill.description} (${skill.source})`;
      })
      .join('\n');
    if (listOfAvailableSkills.length === 0) return null;
    return (await getSkillsInstructions()) + '\n' + listOfAvailableSkills;
  }

  /**
   * Builds the leading system preamble: babypanda instructions, optional
   * web-tools-unavailable notice, memory, AGENTS.md / BABYPANDA.md
   * instructions, and skills. All messages are re-read from source every
   * call, so edits take effect without a session restart.
   */
  private async buildSystemPreamble(): Promise<SystemMessage[]> {
    const preamble: SystemMessage[] = [this.systemInstructions];
    if (!this.webToolsConfigured) {
      preamble.push({
        role: Role.system,
        content: WEB_TOOLS_UNAVAILABLE_INSTRUCTION,
      });
    }
    const memory = await readFromMemory();
    if (memory) {
      preamble.push({ role: Role.system, content: memory });
    }
    preamble.push(...(await getAgentInstructions({ cwd: this.cwd })));
    const skillsInstructionContent = await this.buildSkillsInstruction();
    if (skillsInstructionContent !== null) {
      preamble.push({ role: Role.system, content: skillsInstructionContent });
    }
    return preamble;
  }

  /**
   * Rebuilds the leading system preamble in place each turn so edits to
   * AGENTS.md / BABYPANDA.md (and memory / skills) take effect without a
   * session restart. Owns the preamble via preambleLength instead of
   * guessing positions.
   */
  private async refreshSystemPreamble(): Promise<void> {
    const preamble = await this.buildSystemPreamble();
    this.messages.splice(0, this.preambleLength, ...preamble);
    this.preambleLength = preamble.length;
  }

  /** Re-reads the web credential and rebuilds the tool list for this request. */
  protected async refreshWebTools(): Promise<boolean> {
    try {
      const configured = await getWebApiKeys();
      const hasExaKey = configured.some(
        (item) => item.provider?.toLowerCase() === EXA_PROVIDER.toLowerCase() && item.hasKey,
      );
      this.requestTools = buildTools(hasExaKey, this.modelSupportsImages());
      return hasExaKey;
    } catch (err) {
      // A failed lookup must not break the turn: fall back to no web tools,
      // which is the safe direction (the tools would fail anyway).
      await logError(
        LogType.agent,
        this.projectDirectoryName,
        this.sessionId,
        'failed to load web api keys',
        err,
      );
      this.requestTools = buildTools(false, this.modelSupportsImages());
      return false;
    }
  }

  private async waitForPermission(toolCallId: string) {
    return new Promise<boolean>((resolve) => {
      this.permissionWaiters.set(toolCallId, resolve);
      /* We put the resolve function inside the waiters map,
      now untile we use this function like resolve(true/false),
      the promise will keep the agent loop pause (ofc we will use await)
      to do that as soon as we get the permission from CLI we will
      resolve the promise to the user's decision by using the 
      setPermission() method */
    });
  }

  public async setPermission(toolCallId: string, granted: boolean) {
    const resolve = this.permissionWaiters.get(toolCallId);
    if (resolve) {
      resolve(granted);
      this.permissionWaiters.delete(toolCallId);
    }
    for (const subAgent of this.activeSubAgents) {
      subAgent.setPermission(toolCallId, granted);
    }
  }

  /** Registers a running subagent so permission decisions reach it too. */
  registerActiveSubAgent(subAgent: PermissionAwareAgent) {
    this.activeSubAgents.add(subAgent);
    // Replay the current bypass state so a subagent registered while bypass
    // is on starts with it on, before it does any work.
    subAgent.setBypassPermissions(this.bypassPermissions);
  }

  /** Removes a subagent once its run is finished. */
  unregisterActiveSubAgent(subAgent: PermissionAwareAgent) {
    this.activeSubAgents.delete(subAgent);
  }

  /**
   * Tool channel for the executor: persists the tool result, pushes it onto
   * the in-flight message list and notifies the CLI, so the status of a call
   * is visible live and after reload. A successful addSkill also refreshes
   * the skills system message so the new skill is listed for the model right
   * away instead of after the next compaction.
   */
  private async persistAndEmitToolResult(result: ToolResultPayload) {
    const { call, content, success, error, before, stats, pages } = result;
    const record: ToolResultRecord = {
      role: Role.tool,
      tool_call_id: call.id,
      content,
      success,
      ...(error !== undefined ? { error } : {}),
      ...(before !== undefined ? { before } : {}),
      ...(stats !== undefined ? { stats } : {}),
      ...(pages !== undefined ? { pages } : {}),
    };
    await this.persistMessage(JSON.stringify(record), Role.tool);
    this.messages.push(record);
    const event: WsToolResultEvent = {
      id: call.id,
      name: call.name,
      success,
      ...(error !== undefined ? { error } : {}),
      ...(before !== undefined ? { before } : {}),
      ...(stats !== undefined ? { stats } : {}),
      ...(pages !== undefined ? { pages } : {}),
    };
    this.emit(ContentType.tool_result, event);
  }

  /**
   * Permission channel for the executor: emits the request and waits for the
   * user's decision (unless always-allow or bypass mode is on). Kept on the
   * agent so the CLI keeps calling `setPermission` / `setAllowAlwaysTrue`
   * unchanged.
   */
  private async requestToolPermission(permission: UserPermission): Promise<boolean> {
    if (this.alwaysAllowBash === true || this.bypassPermissions === true) {
      return true;
    }
    this.emit(ContentType.permission, permission);
    return this.waitForPermission(permission.toolCallId);
  }

  /**
   * Image channel for the executor: persists a view_image image message and
   * appends it after the batch's tool messages, because tool results must
   * directly follow the assistant message that called them (images ride on
   * user messages in the chat-completions tool role).
   *
   * The image goes through the blob store just like a pasted image: the DB
   * row carries `{type:'image', hash}` (no data URL), the in-memory copy
   * keeps the data URL, and the image is tracked in the `images` array so it
   * counts toward the caps and can itself be displaced.
   */
  private async persistImageMessage(message: UserMessage) {
    // view_image results go through the same model-capability boundary as
    // pasted images: a text-only model must not have image parts persisted.
    if (countImageParts([message]) > 0 && !this.modelSupportsImages()) {
      return;
    }
    const storedContent: MultiModalContent = [];
    const liveContent: MultiModalContent = [];
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === 'image' && typeof part.image === 'string') {
          const blob = dataUrlToBlob(part.image);
          const hash = await store(blob);
          storedContent.push({ type: 'image', hash });
          liveContent.push({ type: 'image', image: part.image, hash });
        } else {
          storedContent.push(part);
          liveContent.push(part);
        }
      }
    }
    const stored: UserMessage = { ...message, isInjected: true, content: storedContent };
    const live: UserMessage = { ...message, isInjected: true, content: liveContent };
    const sequence = await this.persistMessage(JSON.stringify(stored), Role.user);
    this.messageSequence.set(live, sequence);
    this.sequenceToMessage.set(sequence, live);
    this.messages.push(live);
    const newBatch: Array<{ hash: string; sequence: number; dataUrl: string }> = [];
    if (Array.isArray(live.content)) {
      for (const part of live.content) {
        if (
          part.type === 'image' &&
          typeof part.hash === 'string' &&
          typeof part.image === 'string'
        ) {
          newBatch.push({ hash: part.hash, sequence, dataUrl: part.image });
        }
      }
    }
    await this.imageWindow.admit(newBatch);
  }

  private llmRawReplyIsEmpty(reply: RawReplyChunkFromLLM) {
    return reply.content === '' && reply.reasoning_content === '' && reply.tool_calls.length === 0;
  }

  /**
   * Reports a failure the loop cannot recover from, and ends the turn.
   *
   * Every terminal error path goes through here so the CLI always gets both
   * halves: the message on the error stream (rendered as a separate red
   * message) and the `end` event that clears its "responding" spinner.
   * Emitting only one of the two is what left users with an explanation and a
   * spinner still turning -- or, when neither was emitted, a spinner that never
   * stopped at all.
   */
  private failTurn(message: string) {
    this.emit(ContentType.error, `\n[${message}]\n`);
    this.emit('end');
    this.isRunning = false;
  }

  /** Estimate output tokens from character count (ceil(chars / 4)). */
  private estimateTokens(chars: number): number {
    return Math.ceil(chars / 4);
  }

  /** Emit token_usage if ~250ms have passed since last report. */
  private maybeEmitTokenUsage(): void {
    const now = Date.now();
    if (now - this.lastUsageReportAt >= 250) {
      this.lastUsageReportAt = now;
      this.emit(WsEventTypes.token_usage, { outputTokens: this.turnOutputTokens });
    }
  }

  private async loop() {
    // Reset turn-scoped state at the start of a new turn (idle -> responding)
    this.turnOutputTokens = 0;
    this.currentRequestEstimate = 0;
    this.lastUsageReportAt = 0;
    this.reasoningAccumulatedMs = 0;
    this.reasoningEnded = false;

    // let finalBreak: boolean = false;
    const continuePrompt: UserMessage = {
      role: Role.user,
      content: 'Continue',
    };
    let isRetrying = false;
    let retryAttempts = 0;
    let injectContinuePrompt: boolean = false;
    let lastIterationError: string | null = null;
    while (true) {
      let errorInThisIteration = false;
      if (isRetrying && retryAttempts >= MAX_REQUEST_RETRY) {
        // Retrying is exhausted: report it on the dedicated error stream so the
        // CLI renders it as a separate red message, then end the turn.
        const reason = lastIterationError ?? 'the model did not produce a usable reply';
        this.failTurn(`request failed after ${MAX_REQUEST_RETRY} retries: ${reason}`);
        isRetrying = false;
        retryAttempts = 0;
        break;
      }
      this.isRunning = true;
      const userInput = this.messageQueue.at(0);

      if (
        userInput !== MessageQueueEvents.errorInLastIteration &&
        userInput !== MessageQueueEvents.lastReplyFromLLMWasEmpty
        // userInput !== MessageQueueEvents.answerMessageBreakPreventer
      ) {
        if (this.userMessageQueue.length >= 1) {
          const newBatch: Array<{ hash: string; sequence: number; dataUrl: string }> = [];
          for (const msg of this.userMessageQueue) {
            const sequence = await this.persistMessage(JSON.stringify(msg.stored), Role.user);
            this.messageSequence.set(msg.live, sequence);
            this.sequenceToMessage.set(sequence, msg.live);
            this.messages.push(msg.live);
            if (Array.isArray(msg.live.content)) {
              for (const part of msg.live.content) {
                if (
                  part.type === 'image' &&
                  typeof part.hash === 'string' &&
                  typeof part.image === 'string'
                ) {
                  newBatch.push({ hash: part.hash, sequence, dataUrl: part.image });
                }
              }
            }
          }
          this.userMessageQueue.length = 0;
          await this.imageWindow.admit(newBatch);
          // this.messageQueue.push(MessageQueueEvents.answerMessageBreakPreventer);
        }
      }
      this.messageQueue.splice(0, 1);

      if (this.contextWindowUsed >= this.contextWindow * 0.75) {
        // notify the CLI that compaction started; the finally below always
        // clears the indicator again, even when compaction fails
        const compactionEvent: CompactionEventPayload = { compacting: true };
        this.emit('compaction', compactionEvent);
        try {
          const summary = await compaction(this);
          if (summary) {
            /* Storing compaction result as tool because provider only support native roles user , tool , assistant , system */
            const compactionMessage: UserMessage = {
              role: Role.user,
              content: summary.content,
              // reasoning_content: '',
              // tool_calls: [],
            };

            await this.persistMessage(JSON.stringify(compactionMessage), Role.compaction);
            this.messages.length = 0;
            this.messages.push(...(await this.createContext()));
            // The context was rebuilt from the database, so the image window
            // must be re-derived from the new message list: images that were
            // compacted away drop out, and the survivors are re-materialized
            // and re-capped. (Blobs stay on disk either way.)
            await this.imageWindow.verify();
            this.contextWindowUsed = 0;
          }
          continue;
        } catch (err) {
          await logError(
            LogType.agent,
            this.projectDirectoryName,
            this.sessionId,
            'compaction failed',
            err,
          );
          // Compaction failing is terminal for this turn, and it used to be
          // logged only: the user got no message and no `end`, so the CLI's
          // spinner never stopped.
          this.failTurn(`context compaction failed: ${errorToString(err)}`);
          break;
        } finally {
          const compactionDoneEvent: CompactionEventPayload = { compacting: false };
          this.emit('compaction', compactionDoneEvent);
        }
      }

      // const messages = await this.createContext();
      // some models dont validate assistant prompt at the end. They only allow role: user | tool as the last message
      if (injectContinuePrompt) {
        this.messages.push(continuePrompt);
        injectContinuePrompt = false;
      }

      // The Exa key can be added after this agent's initial context was built.
      // Refresh both halves of the contract: the advertised tools and the
      // system instruction that previously told the model browsing was off.
      this.webToolsConfigured = await this.refreshWebTools();
      // Rebuild the system preamble from source every turn so edits to
      // AGENTS.md / BABYPANDA.md (and memory / skills) take effect without
      // a session restart.
      await this.refreshSystemPreamble();
      // External MCP tools ride on the same per-turn refresh: a config change
      // made in another terminal, or a connect/disconnect from /mcp, applies
      // from the next turn on.
      await this.refreshMcpTools();

      // History can still carry images the active model cannot take: a session
      // resumed after a multimodal model, or a mid-session `/model` switch.
      // They are dropped from this request (see `toProviderMessages`), so say
      // so -- otherwise an answer that ignores them reads as the model having
      // looked and found nothing.
      const omittedImages = this.modelSupportsImages() ? 0 : countImageParts(this.messages);
      if (omittedImages > 0) {
        this.emit(
          ContentType.error,
          `\n[omitted ${omittedImages} image(s) from the context: ${this.model} does not support image input. Switch to a multimodal model to include them.]\n`,
        );
      }

      const response = await this.client.chatCompletion(
        this.messages,
        this.model,
        this.provider,
        this.reasoningEffort,
        this.requestTools,
      );
      if (response.systemError) {
        await logError(
          LogType.agent,
          this.projectDirectoryName,
          this.sessionId,
          `chat completion request failed: ${this.client.url}`,
          response.error,
        );
        lastIterationError = errorToString(response.error);
        // A deterministic failure -- the request could not even be built, e.g.
        // an image sent to a text-only model -- is reported straight away.
        // Retrying it reproduces the identical error, so spending the retry
        // budget only delays the message the user needs in order to fix it.
        if (response.permanent) {
          this.failTurn(`request failed: ${lastIterationError}`);
          isRetrying = false;
          retryAttempts = 0;
          break;
        }
        this.messageQueue.push(MessageQueueEvents.errorInLastIteration);
        // eslint-disable-next-line no-useless-assignment
        errorInThisIteration = true;
        isRetrying = isRetrying ? isRetrying : true;
        retryAttempts = isRetrying ? retryAttempts + 1 : retryAttempts;
        continue;
      }

      let toBreak = false;

      await new Promise((resolve, reject) => {
        let toolCall = false;
        let fullReply: RawReplyChunkFromLLM = {
          content: '',
          reasoning_content: '',
          tool_calls: [],
          finish_reason: null,
        };
        let buffer: string = '';
        let finalized = false;
        let firstChunkAt: number | null = null;
        const regex = /^data:\s/;

        const emitReasoningEnd = () => {
          if (this.reasoningStartMs !== null && !this.reasoningEnded) {
            this.reasoningAccumulatedMs += Date.now() - this.reasoningStartMs;
            const durationMs = this.reasoningAccumulatedMs;
            this.reasoningStartMs = null;
            this.reasoningEnded = true;
            this.emit(WsEventTypes.reasoning_end, { durationMs });
          }
        };

        const processLine = (rawLine: string) => {
          let line = rawLine.trim();
          if (!regex.test(line)) return;
          line = line.slice(6);
          if (line === '[DONE]') return;
          let content: RawReplyChunkFromLLM;
          try {
            content = getContent(line, this);
          } catch (err) {
            // A malformed chunk must never kill the whole turn; log it and continue.
            void logError(
              LogType.agent,
              this.projectDirectoryName,
              this.sessionId,
              'skipping unparseable stream chunk',
              err,
            );
            return;
          }
          fullReply = appendResponse(fullReply, content);

          // Track reasoning timing: start at first reasoning_content delta
          if (content.reasoning_content.length > 0) {
            if (this.reasoningStartMs === null && !this.reasoningEnded) {
              this.reasoningStartMs = Date.now();
            }
            this.emit(ContentType.reasoning_content, content.reasoning_content);
            // Estimate tokens from reasoning content
            const delta = this.estimateTokens(content.reasoning_content.length);
            this.currentRequestEstimate += delta;
            this.turnOutputTokens += delta;
            this.maybeEmitTokenUsage();
          }

          // First content or tool-call delta after reasoning ends the segment
          if (content.content.length > 0) {
            emitReasoningEnd();
            this.emit(ContentType.content, content.content);
            const delta = this.estimateTokens(content.content.length);
            this.currentRequestEstimate += delta;
            this.turnOutputTokens += delta;
            this.maybeEmitTokenUsage();
          }

          // Tool call arguments also count toward tokens
          if (content.tool_calls.length > 0) {
            emitReasoningEnd();
            for (const tc of content.tool_calls) {
              if (tc.function?.arguments) {
                const delta = this.estimateTokens(tc.function.arguments.length);
                this.currentRequestEstimate += delta;
                this.turnOutputTokens += delta;
              }
            }
            this.maybeEmitTokenUsage();
          }
        };

        response.response?.data.on('data', (chunk: Buffer | string) => {
          const now = Date.now();
          if (firstChunkAt == null) {
            firstChunkAt = now;
          }
          const encodedChunk = typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
          buffer += encodedChunk;
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) processLine(line);
        });
        const finalizeStream = async (): Promise<void> => {
          if (finalized) {
            return;
          }
          finalized = true;
          // Release the socket so aborted connections do not linger.
          response.response?.data.destroy?.();
          processLine(buffer);
          buffer = '';
          // If reasoning was still ongoing when the stream ended, close it now
          if (this.reasoningStartMs !== null && !this.reasoningEnded) {
            this.reasoningAccumulatedMs += Date.now() - this.reasoningStartMs;
            this.reasoningStartMs = null;
            this.reasoningEnded = true;
            this.emit(WsEventTypes.reasoning_end, { durationMs: this.reasoningAccumulatedMs });
          }
          if (fullReply.tool_calls.length > 0) toolCall = true;

          if (this.llmRawReplyIsEmpty(fullReply)) {
            await logError(
              LogType.agent,
              this.projectDirectoryName,
              this.sessionId,
              'LLM reply was empty, retrying',
            );
            this.messageQueue.push(MessageQueueEvents.lastReplyFromLLMWasEmpty);
            // An empty reply is a failed attempt, not progress: count it
            // against MAX_REQUEST_RETRY so a provider that keeps answering
            // with an empty body (e.g. an unhandled HTTP 202) can never make
            // the loop spin forever.
            lastIterationError = 'the model returned an empty reply';
            errorInThisIteration = true;
            isRetrying = true;
            retryAttempts += 1;
            resolve('empty reply');
            return;
          }

          const assistantMessage: AssistantMessage = {
            role: Role.assistant,
            content: fullReply.content,
            reasoning_content: fullReply.reasoning_content,
            tool_calls: normalizeToolCalls(fullReply.tool_calls),
          };
          // Persist reasoning duration in the assistant message JSON for resume
          const assistantMessageWithDuration = {
            ...assistantMessage,
            reasoning_duration_ms: this.reasoningAccumulatedMs > 0 ? this.reasoningAccumulatedMs : undefined,
          };
          await this.persistMessage(JSON.stringify(assistantMessageWithDuration), Role.assistant);
          this.messages.push(assistantMessage);

          if (toolCall) {
            try {
              const toolCalls = fullReply.tool_calls;
              const toolCallsT: AgentToolCall[] = toolCalls.filter(Boolean).map((tool) => {
                const parsedTool = AgentToolCallSchema.safeParse(tool);
                if (parsedTool.success) {
                  return parsedTool.data;
                } else {
                  /*
                   add this error as tool result for agent
                  */
                  const errorMessage = `Tool Call Syntax Error : id -> ${tool.id}  , error -> ${parsedTool.error}, If ID is undefined here is the index of that tool_call from the tool call array you sended before this message index=${tool.index}`;
                  const toolErrorMessage: ToolMessage = {
                    tool_call_id: tool.id ?? 'undefined',
                    role: Role.tool,
                    content: errorMessage,
                  };
                  void this.persistMessage(JSON.stringify(toolErrorMessage), Role.tool);
                  this.messages.push(toolErrorMessage);
                  throw new ToolError(errorMessage);
                }
              });

              // One request batch per assistant message, all tools included
              // (write/edit included so the CLI can render their diffs).
              const toolCallRequests: WsToolCallRequest[] = toolCallsT.map((tool) => ({
                id: tool.id,
                name: tool.function.name,
                arguments: parseToolArguments(tool.function.arguments),
              }));
              this.emit(ContentType.tool_call, toolCallRequests);

              await this.toolExecutor.executeTool(toolCallsT);

              this.messageQueue.push(MessageQueueEvents.toolCallDone);
            } catch (err) {
              if (err! instanceof ToolError) {
                // tool specific errors were already added.
                const fullErrMessage = `An error occurred while resolving tool call: ${err instanceof Error ? `${err.message} ${err.cause}` : err}`;
                void logError(
                  LogType.agent,
                  this.projectDirectoryName,
                  this.sessionId,
                  'error while resolving tool call',
                  err,
                );
                reject(fullErrMessage);
              } else {
                void logError(
                  LogType.agent,
                  this.projectDirectoryName,
                  this.sessionId,
                  'tool call failed',
                  err,
                );
                reject(`${err}`);
              }
            }
          }

          if (
            fullReply.tool_calls.length === 0 &&
            fullReply.finish_reason !== 'length' &&
            fullReply.finish_reason !== null
          ) {
            // The model produced a final answer without tool calls or
            // reaches end of turn, so this
            // turn is complete and the loop may end.
            toBreak = true;
          } else {
            if (
              (fullReply.tool_calls.length === 0 && fullReply.finish_reason == 'length') ||
              fullReply.finish_reason == null
            ) {
              // inject continue prompt
              injectContinuePrompt = true;
            }
          }

          resolve('single iteration of loop done.');
        };
        response.response?.data.on('end', async () => {
          await finalizeStream();
        });
        response.response?.data.on('error', async (err: Error) => {
          void logError(
            LogType.agent,
            this.projectDirectoryName,
            this.sessionId,
            'LLM stream error',
            err,
          );
          if (this.llmRawReplyIsEmpty(fullReply)) {
            void logError(
              LogType.agent,
              this.projectDirectoryName,
              this.sessionId,
              'no usable data received before the stream error; failing this attempt',
            );
            reject(err);
            return;
          }
          // NVIDIA closes the stream without sending `data: [DONE]`, which Node
          // surfaces as `Error: aborted`. If deltas were already received the
          // reply must be salvaged, persisted and its tool calls executed,
          // instead of discarding everything and re-sending the request.
          void logError(
            LogType.agent,
            this.projectDirectoryName,
            this.sessionId,
            'salvaging already-received reply despite the stream error',
          );
          await finalizeStream();
        });
      }).catch(async (err) => {
        await logError(
          LogType.agent,
          this.projectDirectoryName,
          this.sessionId,
          'unhandled rejection while processing the reply',
          err,
        );
        lastIterationError = errorToString(err);
        this.messageQueue.push(MessageQueueEvents.errorInLastIteration);
        errorInThisIteration = true;
        isRetrying = isRetrying ? isRetrying : true;
        retryAttempts = isRetrying ? retryAttempts + 1 : retryAttempts;
      });

      // Emit final token_usage for this request
      this.emit(WsEventTypes.token_usage, { outputTokens: this.turnOutputTokens });

      // Reset per-request estimate for the next request in the same turn
      this.currentRequestEstimate = 0;
      // Reasoning can resume in a later request: allow a new segment
      this.reasoningEnded = false;

      // if no errors occured and we were in retry attemp reset retry settings
      if (!errorInThisIteration) {
        isRetrying = false;
        retryAttempts = 0;
      }
      // only abort if userMessage queue is empty
      if (this.userMessageQueue.length === 0 && toBreak) {
        // Mark all reasoning entries as done at turn end (including errors)
        this.isRunning = false;
        this.emit('end');
        break;
      }
    }
  }

  /**
   * Whether the active model accepts image input.
   *
   * Read from the catalogue on every call rather than cached: `/model` can
   * change it mid-session, and a stale answer would either reject a valid
   * image or send one the endpoint refuses.
   */
  protected modelSupportsImages(): boolean {
    return Models[this.provider].models[this.model]?.multimodal ?? false;
  }

  /**
   * Queues one user message and starts the loop when idle.
   *
   * A message carrying images is refused up front when the active model is
   * text-only, instead of being persisted and then failing on every following
   * turn. The refusal is reported on the error stream and the message is
   * dropped entirely -- nothing is written to the database, so the session
   * stays clean and switching to a multimodal model needs no cleanup.
   */
  async message(msg: UserMessage) {
    if (countImageParts([msg]) > 0 && !this.modelSupportsImages()) {
      this.emit(
        ContentType.error,
        `\n[${this.model} does not support image input. Remove the image or switch to a multimodal model.]\n`,
      );
      // The CLI marks itself "responding" before it sends a message and only an
      // `end` event clears that, so refusing the message without ending the
      // turn leaves the spinner spinning forever with no reply coming. A turn
      // that is already in flight owns that spinner, so it is left alone.
      if (!this.isRunning) {
        this.emit('end');
      }
      return;
    }
    // Intake: convert inline images to content-addressed blobs so the DB never
    // holds a data URL. The in-memory copy keeps the data URL for active images.
    let stored: UserMessage = msg;
    let live: UserMessage = msg;
    if (Array.isArray(msg.content)) {
      const storedContent: MultiModalContent = [];
      const liveContent: MultiModalContent = [];
      for (const part of msg.content) {
        if (part.type === 'image' && typeof part.image === 'string') {
          const blob = dataUrlToBlob(part.image);
          const hash = await store(blob);
          storedContent.push({ type: 'image', hash });
          liveContent.push({ type: 'image', image: part.image, hash });
        } else {
          storedContent.push(part);
          liveContent.push(part);
        }
      }
      stored = { role: Role.user, content: storedContent };
      live = { role: Role.user, content: liveContent, isInjected: msg.isInjected };
    }
    this.userMessageQueue.push({ stored, live });
    if (this.isRunning) {
      return;
    } else {
      await this.loop();
    }
  }

  /**
   * Activates a skill on behalf of the user (`/<skill-name> [args...]` from the
   * CLI). The SKILL.md body (frontmatter stripped, `$arg` placeholders filled)
   * is wrapped in a <skill> tag and persisted as a role='skill' row, keeping
   * its sequence position in the history. Emits a 'skill' event with a
   * SkillEventPayload so the server can notify the CLI; the CLI sends any text
   * that followed the declared arguments as a user message once it receives
   * that confirmation, so it is never queued from here. On failure nothing is
   * persisted.
   */
  async injectSkill(name: string, args?: string) {
    try {
      const skill = await getSkillByName(name);
      if (!skill) {
        throw new Error(`unknown skill "${name}"`);
      }
      const body = await readSkillBody(skill.filePath);
      const { content } = applySkillArguments(body, skill.arguments ?? [], args ?? '');
      const wrapped = wrapSkillContent(skill.name, content);
      const stored: SkillMessage = { role: Role.user, name: skill.name, content: wrapped };
      await this.persistMessage(JSON.stringify(stored), Role.skill);
      this.messages.push({ role: Role.user, content: wrapped });
      const payload: SkillEventPayload = { name: skill.name, ok: true };
      this.emit('skill', payload);
    } catch (err) {
      await logError(
        LogType.agent,
        this.projectDirectoryName,
        this.sessionId,
        `failed to load skill: ${name}`,
        err,
      );
      const payload: SkillEventPayload = {
        name,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      this.emit('skill', payload);
    }
  }

  async setModel(model: string, provider: ProvidersEnum) {
    const modelDetails = Models[provider].models[model];
    if (!modelDetails) {
      throw new Error(`Unknown model "${model}" for provider "${provider}"`);
    }
    const previousMaxImages = Models[this.provider].models[this.model]?.maxImages ?? 4;
    this.model = model;
    this.provider = provider;
    this.contextWindow = modelDetails.contextLength;
    if (!modelDetails.reasoningEfforts.includes(this.reasoningEffort)) {
      this.reasoningEffort = modelDetails.reasoningEfforts[0] ?? ReasoningEffort.none;
    }
    await this.persistModelSettings();
    // A model that allows fewer images can't keep the current window: re-run
    // selection so excess images are displaced to placeholders right away.
    const newMaxImages = modelDetails.maxImages ?? 4;
    if (newMaxImages < previousMaxImages) {
      await this.imageWindow.verify();
    }
  }

  setReasoningEffort(reasoningEffort: ReasoningEffort) {
    this.reasoningEffort = reasoningEffort;
    void this.persistModelSettings();
  }

  /**
   * Applies the model settings stored on the session row, if any. A stored
   * provider/model that is no longer in the config (or an effort the model
   * does not accept) falls back to the defaults, mirroring `setModel`, so a
   * stale row can never leave the agent in an unusable state.
   */
  private async restoreModelSettings() {
    const [session] = await getSession(this.sessionId);
    if (!session) return;
    const storedProvider = session.provider as ProvidersEnum | null;
    const storedModel = session.model;
    const storedDetails =
      storedProvider && storedModel && storedProvider in Models
        ? Models[storedProvider].models[storedModel]
        : undefined;
    if (storedProvider && storedModel && storedDetails) {
      this.provider = storedProvider;
      this.model = storedModel;
      this.contextWindow = storedDetails.contextLength;
    }
    const efforts = Models[this.provider].models[this.model]?.reasoningEfforts ?? [];
    const storedEffort = session.reasoningEffort;
    if (storedEffort && efforts.includes(storedEffort)) {
      this.reasoningEffort = storedEffort;
    } else if (!efforts.includes(this.reasoningEffort)) {
      this.reasoningEffort = efforts[0] ?? ReasoningEffort.none;
    }
  }

  /**
   * Writes the current provider/model/reasoning effort onto the session row
   * so the next time this session is opened the same settings are restored.
   * Never rejects: a failed write must not break the running session.
   */
  private async persistModelSettings() {
    try {
      await updateSession(this.sessionId, {
        provider: this.provider,
        model: this.model,
        reasoningEffort: this.reasoningEffort,
      });
    } catch (err) {
      await logError(
        LogType.agent,
        this.projectDirectoryName,
        this.sessionId,
        'failed to persist model settings',
        err,
      );
    }
  }

  getModelState() {
    return {
      provider: this.provider,
      model: this.model,
      contextWindow: this.contextWindow,
      contextWindowUsed: this.contextWindowUsed,
      reasoningEffort: this.reasoningEffort,
      reasoningEfforts: Models[this.provider].models[this.model]?.reasoningEfforts ?? [
        ReasoningEffort.none,
      ],
      bypassPermissions: this.bypassPermissions,
    };
  }

  setAllowAlwaysTrue() {
    this.alwaysAllowBash = true;
    for (const resolve of this.permissionWaiters.values()) {
      resolve(true);
    }
    this.permissionWaiters.clear();
    for (const subAgent of this.activeSubAgents) {
      subAgent.setAllowAlwaysTrue();
    }
  }

  /**
   * Reversible counterpart to `setAllowAlwaysTrue`: while on, shell
   * permission requests resolve as granted without prompting. Enabling
   * resolves every pending waiter as granted (like Always Allow) and
   * propagates to the active subagents; disabling leaves any pending
   * waiters alone and simply restores prompting for new requests.
   */
  setBypassPermissions(enabled: boolean) {
    this.bypassPermissions = enabled;
    if (enabled) {
      for (const resolve of this.permissionWaiters.values()) {
        resolve(true);
      }
      this.permissionWaiters.clear();
    }
    for (const subAgent of this.activeSubAgents) {
      subAgent.setBypassPermissions(enabled);
    }
  }
}
