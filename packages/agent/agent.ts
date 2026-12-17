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
} from '@baby-panda/types';
import { ContentType, LogType, ReasoningEffort, ToolError, EXA_PROVIDER } from '@baby-panda/types';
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
  deleteMostRecentMessage,
  updateSession,
} from '@baby-panda/db';
import { Models, ProvidersEnum } from '@agent/config/models';
import {
  appendResponse,
  getContent,
  type RawReplyChunkFromLLM,
} from '@/packages/agent/utils/extractFromRawLLMRes';
import { cleanMessages, normalizeToolCalls } from './utils/cleanMessages';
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
}
const CONTENT_SAFETY_REJECTION = 'input rejected by content safety screening';
const CONTENT_SAFETY_RECOVERY_INSTRUCTION =
  'The previous message was rejected by NVIDIA content safety screening and has been ' +
  'removed from the conversation. Do not repeat or refer to its contents. Continue ' +
  'with the most recent valid user request, or ask the user for a new request if none remains.';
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

function isContentSafetyRejection(error: unknown): boolean {
  return errorToString(error).toLowerCase().includes(CONTENT_SAFETY_REJECTION);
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
  private userMessageQueue: UserMessage[] = [];
  protected messages: MessagesArray = [];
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
    this.messages = await this.createContext();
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
  }

  /** Drops a background shell process that exited on its own. */
  unregisterBackgroundShellProcess(processId: string): void {
    this.backgroundShellProcesses.delete(processId);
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
    return { found: true, killed };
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
    return cleanMessages(messageHistoryFromDb);
  }

  private async createContext(): Promise<MessagesArray> {
    const context: MessagesArray = [this.systemInstructions];

    // Web tools are opt-in: without a saved Exa key they are not offered to
    // the model at all, and it is told why so it does not invent a workaround.
    this.webToolsConfigured = await this.refreshWebTools();
    if (!this.webToolsConfigured) {
      context.push({
        role: Role.system,
        content: WEB_TOOLS_UNAVAILABLE_INSTRUCTION,
      });
    }

    const memory = (await readFromMemory()) ?? null;

    if (memory) {
      context.push({ role: Role.system, content: memory });
    }

    //fetch AGENT.md | BABYPANDA.md and insert it in the context.
    const instructions = await getAgentInstructions();
    context.push(...instructions);

    //fetch metadata of all SKILL.md in ./.babypanda folder

    const skillsInstructionContent = await this.buildSkillsInstruction();
    if (skillsInstructionContent !== null) {
      const listOfAvailableSkillsWithInstructions: SystemMessage = {
        role: Role.system,
        content: skillsInstructionContent,
      };
      context.push(listOfAvailableSkillsWithInstructions);
    }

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

    context.push(...messageHistory);
    return context;
  }

  /**
   * Builds the skills system message (SKILLS.md instructions + the list of
   * model-visible skills), or null when no skill is visible to the model.
   * Shared by createContext and syncSkillsInstruction so both always agree.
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
   * Re-reads the skills from disk and updates the skills system message in
   * place. A successful addSkill changes what getSkillsFiles() returns, so
   * without this the new skill stays invisible to the model until the next
   * compaction (or forever, when no skills existed at session start and the
   * message was never added). The message is identified by its embedded
   * SKILLS.md prefix.
   */
  private async syncSkillsInstruction() {
    const prefix = await getSkillsInstructions();
    const content = await this.buildSkillsInstruction();
    const index = this.messages.findIndex(
      (message) =>
        message.role === Role.system &&
        typeof message.content === 'string' &&
        message.content.startsWith(prefix),
    );
    if (content === null) {
      if (index !== -1) this.messages.splice(index, 1);
      return;
    }
    const message: SystemMessage = { role: Role.system, content };
    if (index === -1) {
      this.messages.splice(this.messages[0]?.role === Role.system ? 1 : 0, 0, message);
    } else {
      this.messages[index] = message;
    }
  }

  /** Keeps the model instructions in sync with the credentials found for this request. */
  private syncWebToolsInstruction() {
    const instructionIndex = this.messages.findIndex(
      (message) =>
        message.role === Role.system && message.content === WEB_TOOLS_UNAVAILABLE_INSTRUCTION,
    );
    if (this.webToolsConfigured) {
      if (instructionIndex !== -1) this.messages.splice(instructionIndex, 1);
      return;
    }
    if (instructionIndex === -1) {
      this.messages.splice(this.messages[0]?.role === Role.system ? 1 : 0, 0, {
        role: Role.system,
        content: WEB_TOOLS_UNAVAILABLE_INSTRUCTION,
      });
    }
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
    await createMessage(this.sessionId, JSON.stringify(record), Role.tool);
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
    if (call.name === 'addSkill' && success) {
      await this.syncSkillsInstruction();
    }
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
   */
  private async persistImageMessage(message: UserMessage) {
    await createMessage(this.sessionId, JSON.stringify(message), Role.user);
    this.messages.push(message);
  }

  private llmRawReplyIsEmpty(reply: RawReplyChunkFromLLM) {
    return reply.content === '' && reply.reasoning_content === '' && reply.tool_calls.length === 0;
  }

  /**
   * Removes the message NVIDIA rejected from both history stores and replaces
   * it with an instruction that lets the model continue without resending the
   * rejected content. The caller permits this at most once per turn.
   */
  private async recoverFromContentSafetyRejection(): Promise<boolean> {
    const rejectedMessage = this.messages.at(-1);
    if (!rejectedMessage || rejectedMessage.role === Role.system) return false;

    const deletedMessage = await deleteMostRecentMessage(this.sessionId);
    if (!deletedMessage) return false;
    // Rebuild from the database instead of popping by position. Ephemeral
    // messages such as "Continue" can sit after the rejected persisted row,
    // and transformed tool rows need not match the stored JSON byte-for-byte.
    this.messages = await this.createContext();
    const recoveryMessage: UserMessage = {
      role: Role.user,
      content: CONTENT_SAFETY_RECOVERY_INSTRUCTION,
    };
    await createMessage(this.sessionId, JSON.stringify(recoveryMessage), Role.user);
    this.messages.push(recoveryMessage);
    this.emit(
      ContentType.error,
      '\n[NVIDIA content safety screening rejected the last message. That message has been deleted. Retrying with a recovery instruction.]\n',
    );
    return true;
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

  private async loop() {
    // let finalBreak: boolean = false;
    const continuePrompt: UserMessage = {
      role: Role.user,
      content: 'Continue',
    };
    let isRetrying = false;
    let retryAttempts = 0;
    let injectContinuePrompt: boolean = false;
    let lastIterationError: string | null = null;
    let contentSafetyRecoveryAttempted = false;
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
          for (const msg of this.userMessageQueue) {
            await createMessage(this.sessionId, JSON.stringify(msg) ?? '', Role.user);
            this.messages.push(msg);
          }
          this.userMessageQueue.length = 0;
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

            await createMessage(this.sessionId, JSON.stringify(compactionMessage), Role.compaction);
            this.messages.length = 0;
            this.messages.push(...(await this.createContext()));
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
      this.syncWebToolsInstruction();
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
        if (isContentSafetyRejection(response.error)) {
          if (!contentSafetyRecoveryAttempted) {
            contentSafetyRecoveryAttempted = true;
            try {
              if (await this.recoverFromContentSafetyRejection()) {
                isRetrying = false;
                retryAttempts = 0;
                continue;
              }
            } catch (err) {
              await logError(
                LogType.agent,
                this.projectDirectoryName,
                this.sessionId,
                'content safety recovery failed',
                err,
              );
              this.failTurn(`content safety recovery failed: ${errorToString(err)}`);
              break;
            }
          }
          // A second rejection means the remaining context is also unusable.
          // Never keep deleting history in the hope that a later retry works.
          this.failTurn(`request failed: ${lastIterationError}`);
          isRetrying = false;
          retryAttempts = 0;
          break;
        }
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

          if (content.content.length > 0) {
            this.emit(ContentType.content, content.content);
          }
          if (content.reasoning_content.length > 0) {
            this.emit(ContentType.reasoning_content, content.reasoning_content);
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
          await createMessage(this.sessionId, JSON.stringify(assistantMessage), Role.assistant);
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
                  createMessage(this.sessionId, JSON.stringify(toolErrorMessage), Role.tool);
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

      // if no errors occured and we were in retry attemp reset retry settings
      if (!errorInThisIteration) {
        isRetrying = false;
        retryAttempts = 0;
        contentSafetyRecoveryAttempted = false;
      }
      // only abort if userMessage queue is empty
      if (this.userMessageQueue.length === 0 && toBreak) {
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
    this.userMessageQueue.push(msg);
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
      await createMessage(this.sessionId, JSON.stringify(stored), Role.skill);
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
    this.model = model;
    this.provider = provider;
    this.contextWindow = modelDetails.contextLength;
    if (!modelDetails.reasoningEfforts.includes(this.reasoningEffort)) {
      this.reasoningEffort = modelDetails.reasoningEfforts[0] ?? ReasoningEffort.none;
    }
    await this.persistModelSettings();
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
