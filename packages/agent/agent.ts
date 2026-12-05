import { BabyPandaClient } from './client';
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
  WsToolCallStats,
  WsToolPageResult,
  ToolResultRecord,
  CompactionEventPayload,
  ToolName,
} from '@baby-panda/types';
import {
  ContentType,
  LogType,
  ReasoningEffort,
  ShellCallSchema,
  ToolError,
  EXA_PROVIDER,
  ViewImageCallSchema,
} from '@baby-panda/types';
import { Role } from '@baby-panda/types';
import type { SkillMessage } from '@baby-panda/types';
import type { UrlApi, Tool, ToolResult } from './types';
import { MessageQueueEvents } from './types';
import { existsSync, lstatSync, mkdirSync, writeFileSync, promises as fsPromises } from 'fs';
import { EventEmitter } from 'events';
import { MCPClient } from './mcp/client';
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
import { shell } from './mcp/tools/Shell/shell';
import type { ShellResult } from './mcp/tools/Shell/shell';
import { runSandboxed, type SandboxResult } from './mcp/tools/Shell/sandbox';
import { imagePathToURL } from './tools/viewImage';
import { AgentToolCallSchema, type AgentToolCall } from './config/tools';
import { baseTools, buildTools, type ModelTool } from './config/tools';
import { getAgentInstructions } from './memory/services/fetchAgentInstructions';
import { createMCPServer } from './mcp/index';
import { executeSubAgentCall } from './subagent/executeSubAgent';

const MAX_REQUEST_RETRY = 3;
const cwd = process.cwd();

export interface PermissionAwareAgent {
  setPermission(toolCallId: string, granted: boolean): void;
  setAllowAlwaysTrue(): void;
}
const WEB_TOOLS_UNAVAILABLE_INSTRUCTION =
  'Web search and web page fetching are unavailable: no Exa API key has been ' +
  'configured. Do not attempt to browse the web or claim to have searched it. ' +
  'If the task needs current information from the internet, tell the user they ' +
  'can enable it with the /web-api-keys command.';

function countLines(text: string): number {
  if (text.length === 0) return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/** Renders any thrown value as a one-line message for the transcript. */
function errorToString(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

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

/** Extract the concatenated text of an MCP CallToolResult. */
function mcpResultText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result != null && typeof result === 'object' && 'content' in result) {
    const content = (result as { content: unknown }).content;
    if (Array.isArray(content)) {
      return content
        .map((item) =>
          item != null &&
          typeof item === 'object' &&
          'text' in item &&
          typeof (item as { text: unknown }).text === 'string'
            ? (item as { text: string }).text
            : '',
        )
        .join('');
    }
  }
  return JSON.stringify(result ?? '');
}

/** Per-tool stats for the CLI bullets, derived from arguments + result text. */
function computeToolStats(
  name: ToolName,
  args: Record<string, unknown>,
  resultText: string,
  failed: boolean,
): WsToolCallStats | undefined {
  if (failed) return undefined;
  switch (name) {
    case 'write': {
      const content = typeof args['content'] === 'string' ? (args['content'] as string) : '';
      return { lines: countLines(content) };
    }
    case 'edit': {
      const oldStr = typeof args['old_str'] === 'string' ? (args['old_str'] as string) : '';
      const newStr = typeof args['new_str'] === 'string' ? (args['new_str'] as string) : '';
      return { added: countLines(newStr), removed: countLines(oldStr) };
    }
    case 'grep': {
      try {
        const parsed: unknown = JSON.parse(resultText);
        const stdout =
          parsed != null &&
          typeof parsed === 'object' &&
          typeof (parsed as { stdout?: unknown }).stdout === 'string'
            ? ((parsed as { stdout: string }).stdout as string)
            : '';
        return { matches: stdout.split('\n').filter((line) => line.length > 0).length };
      } catch {
        return undefined;
      }
    }
    case 'web_search': {
      try {
        const parsed: unknown = JSON.parse(resultText);
        return Array.isArray(parsed) ? { results: parsed.length } : undefined;
      } catch {
        return undefined;
      }
    }
    default:
      return undefined;
  }
}

/** Per-URL outcomes for get_web_page: one entry per requested URL. */
function computeToolPages(
  name: ToolName,
  args: Record<string, unknown>,
  resultText: string,
  error: string | undefined,
): WsToolPageResult[] | undefined {
  if (name !== 'get_web_page') return undefined;
  const urls = Array.isArray(args['url'])
    ? (args['url'] as unknown[]).filter((item): item is string => typeof item === 'string')
    : [];
  if (error !== undefined) {
    return urls.map((url) => ({ url, success: false, error }));
  }
  try {
    const parsed: unknown = JSON.parse(resultText);
    const returned = new Set(
      Array.isArray(parsed)
        ? parsed
            .map((item) =>
              item != null &&
              typeof item === 'object' &&
              typeof (item as { url?: unknown }).url === 'string'
                ? (item as { url: string }).url
                : undefined,
            )
            .filter((url): url is string => url !== undefined)
        : [],
    );
    return urls.map((url) =>
      returned.has(url)
        ? { url, success: true }
        : { url, success: false, error: 'no content returned for this url' },
    );
  } catch {
    return urls.map((url) => ({ url, success: false, error: 'unparseable result' }));
  }
}

/**
 * File content immediately before a write/edit mutation. Returns null when
 * the file does not exist (new file), undefined for non-file tools.
 */
async function captureBeforeContent(
  name: ToolName,
  args: Record<string, unknown>,
): Promise<string | null | undefined> {
  if (name !== 'write' && name !== 'edit') return undefined;
  const filePath = args['path'];
  if (typeof filePath !== 'string') return undefined;
  try {
    return await fsPromises.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

export class BabyPandaAgent extends EventEmitter {
  client: BabyPandaClient;
  private isRunning = false;
  private messageQueue: MessageQueueEvents[] = [];
  private userMessageQueue: UserMessage[] = [];
  protected messages: MessagesArray = [];
  private mcpClient: MCPClient;
  private cwd = cwd;
  public projectDirectoryName = '';
  private contextWindow: number = 0;
  public contextWindowUsed: number = 0;
  protected systemInstructions: SystemMessage;
  private permissionWaiters = new Map<string, (granted: boolean) => void>(); // tool call id - permissionGranted
  private readonly activeSubAgents = new Set<PermissionAwareAgent>();
  private alwaysAllowBash = false; // when close session we reset this variable thats why not stored in db
  private sandbox = false;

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

  constructor({ url, apikey }: UrlApi, sessionId: string) {
    super();
    this.sessionId = sessionId;
    this.projectDirectoryName = process.cwd().replaceAll('/', '-').replace('-', '');
    this.mcpClient = new MCPClient(this.sessionId, this.projectDirectoryName);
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
  }

  public async init() {
    await ensureExistanceOfRequiredFolders();
    await this.connectToMCP();
    // Restore the model settings persisted on the session row before the
    // context is built, so a resumed session continues with the model and
    // reasoning effort the user last used instead of the defaults.
    await this.restoreModelSettings();
    this.messages = await this.createContext();
  }
  protected async connectToMCP() {
    await this.mcpClient.connectToServer(createMCPServer());
  }
  private async getNoMessages() {
    const session = await getSession(this.sessionId);
    if (!session[0] || session[0].messagesCount == null) {
      throw new Error('Session Id no found');
    }
    this.numberOfMessages = session[0].messagesCount;
  }
  public setSandbox(sandbox: boolean) {
    this.sandbox = sandbox;
  }
  private async getMessageHistory(index: number = 0): Promise<MessagesArray> {
    const messageHistoryFromDb = await getMessages(this.sessionId, index);
    // Stored rows may miss `role` (or hold MCP-shaped content), so every entry
    // is normalized before the history is used for LLM requests.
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
  }

  /** Removes a subagent once its run is finished. */
  unregisterActiveSubAgent(subAgent: PermissionAwareAgent) {
    this.activeSubAgents.delete(subAgent);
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

              // Persists the extended tool row and notifies the CLI, so a
              // call's status/before/stats are visible live and after reload.
              const persistAndEmitResult = async (
                call: Tool,
                content: string,
                success: boolean,
                error: string | undefined,
                before: string | null | undefined,
                stats: WsToolCallStats | undefined,
                pages: WsToolPageResult[] | undefined,
              ) => {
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
              };

              // Executes one non-shell tool and reports the outcome. write/edit
              // always run through here individually so `before` is captured
              // immediately before that mutation (a later edit to the same file
              // must not reuse an older snapshot).
              const executeSingleMcpTool = async (call: Tool) => {
                const args = call.arguments ?? {};
                const before = await captureBeforeContent(call.name, args);
                const raw: ToolResult = await this.mcpClient.callToolRaw(call);
                const content = JSON.stringify(raw);
                const resultText = mcpResultText(raw.result);
                const stats = computeToolStats(call.name, args, resultText, raw.error != null);
                const pages = computeToolPages(call.name, args, resultText, raw.error);
                await persistAndEmitResult(
                  call,
                  content,
                  raw.error == null,
                  raw.error,
                  before,
                  stats,
                  pages,
                );
                // A successful addSkill changes what getSkillsFiles() returns:
                // refresh the skills system message so the new skill is listed
                // for the model right away instead of after the next compaction.
                if (call.name === 'addSkill' && raw.error == null) {
                  await this.syncSkillsInstruction();
                }
              };

              // Executes one shell call: validates the arguments, asks the
              // user for permission (unless always-allow is on), runs the
              // command (sandboxed when enabled) and reports the outcome.
              const executeShellCall = async (call: Tool) => {
                const parsed = ShellCallSchema.safeParse(call.arguments);
                if (!parsed.success) {
                  const errorMessage = `Tool Call Syntax Error : received bad arguments for bash tool here is what you send ${JSON.stringify(call.arguments)} and here is the parsing error ${parsed.error}`;
                  const toolErrorMessage: ToolMessage = {
                    role: Role.tool,
                    tool_call_id: call.id,
                    content: errorMessage,
                  };
                  await createMessage(this.sessionId, JSON.stringify(toolErrorMessage), Role.tool);
                  this.messages.push(toolErrorMessage);
                  throw new ToolError(errorMessage);
                }
                const permissionObject: UserPermission = {
                  toolCallId: call.id,
                  permission: false,
                  content: parsed.data.command,
                };
                let granted: boolean = this.alwaysAllowBash === true;
                if (!granted) {
                  this.emit(ContentType.permission, permissionObject);
                  granted = await this.waitForPermission(permissionObject.toolCallId);
                }

                if (granted) {
                  let rawResult: ShellResult | SandboxResult;

                  if (this.sandbox) {
                    rawResult = await runSandboxed({
                      workspace: process.cwd(),
                      command: parsed.data.command,
                      timeoutMs: parsed.data.timeout,
                    });
                  } else {
                    rawResult = await shell(parsed.data.command, parsed.data.timeout!);
                  }

                  await persistAndEmitResult(
                    call,
                    JSON.stringify(rawResult),
                    true,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                  );
                } else {
                  const deniedMessage =
                    '[PERMISSION DENIED] Command execution denied by user. Ask the user for clarification or alternative instructions.';
                  await persistAndEmitResult(
                    call,
                    deniedMessage,
                    false,
                    deniedMessage,
                    undefined,
                    undefined,
                    undefined,
                  );
                }
              };

              // Executes one view_image call: reads the image off disk, then
              // records a plain status line as the tool result and hands the
              // image itself back to the conversation as a user message — the
              // chat-completions tool role only carries text, so the image has
              // to ride on a user message for the model to see it. The image
              // messages are collected here and appended after every tool
              // result of this batch, because tool messages must immediately
              // follow the assistant message that called them.
              const pendingImageMessages: UserMessage[] = [];
              const executeViewImage = async (call: Tool) => {
                const parsed = ViewImageCallSchema.safeParse(call.arguments);
                if (!parsed.success) {
                  const errorMessage = `Tool Call Syntax Error : received bad arguments for view_image tool here is what you send ${JSON.stringify(call.arguments)} and here is the parsing error ${parsed.error}`;
                  const toolErrorMessage: ToolMessage = {
                    role: Role.tool,
                    tool_call_id: call.id,
                    content: errorMessage,
                  };
                  await createMessage(this.sessionId, JSON.stringify(toolErrorMessage), Role.tool);
                  this.messages.push(toolErrorMessage);
                  throw new ToolError(errorMessage);
                }
                try {
                  const dataUrl = await imagePathToURL(parsed.data.path);
                  const imageMessage: UserMessage = {
                    role: Role.user,
                    isToolResult: true,
                    content: [
                      { type: 'text', text: `[view_image] ${parsed.data.path}` },
                      { type: 'image', image: dataUrl },
                    ],
                  };
                  await persistAndEmitResult(
                    call,
                    `Image loaded: ${parsed.data.path}`,
                    true,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                  );
                  pendingImageMessages.push(imageMessage);
                } catch (error) {
                  const message = errorToString(error);
                  await persistAndEmitResult(
                    call,
                    message,
                    false,
                    message,
                    undefined,
                    undefined,
                    undefined,
                  );
                }
              };

              const executeToolCall = async () => {
                // Tool messages must immediately follow the assistant message
                // that called them, so images are appended only after every
                // tool result of this batch, including subagents. The flush
                // lives in a finally so a mid-batch ToolError does not drop
                // the images that were already collected.
                const flushPendingImages = async () => {
                  for (const imageMessage of pendingImageMessages.splice(0)) {
                    await createMessage(this.sessionId, JSON.stringify(imageMessage), Role.user);
                    this.messages.push(imageMessage);
                  }
                };
                try {
                  const MCPTools: Tool[] = [];
                  const subAgentRuns: { call: Tool; run: Promise<void> }[] = [];
                  const flushBatch = async () => {
                    for (const batched of MCPTools) {
                      await executeSingleMcpTool(batched);
                    }
                    MCPTools.length = 0;
                  };
                  for (const rawcall of toolCallsT) {
                    const call: Tool = {
                      id: rawcall.id,
                      name: rawcall.function.name,
                      arguments: JSON.parse(rawcall.function.arguments),
                    };
                    if (call.name === 'shell') {
                      // run pending non-shell tools first so execution order is
                      // preserved, then handle the shell call itself — it must
                      // never be skipped, otherwise no permission prompt is sent
                      // and the CLI stays stuck on "running"
                      if (MCPTools.length !== 0) {
                        await flushBatch();
                      }
                      await executeShellCall(call);
                    } else if (call.name === 'write' || call.name === 'edit') {
                      // file mutations run individually (after flushing pending
                      // tools) so the before-snapshot is taken right before the
                      // mutation, in execution order
                      await flushBatch();
                      await executeSingleMcpTool(call);
                    } else if (call.name === 'view_image') {
                      // Preserve call order: run any batched MCP tools first,
                      // then read the image. The image itself rides the user
                      // message appended after this batch.
                      await flushBatch();
                      await executeViewImage(call);
                    } else if (call.name === 'sub_agent') {
                      await flushBatch();
                      // Start the subagent without awaiting it here so several
                      // subagent calls in this batch can run concurrently.
                      subAgentRuns.push({
                        call,
                        run: executeSubAgentCall({
                          parent: this,
                          call,
                          persistAndEmitResult,
                        }),
                      });
                    } else {
                      MCPTools.push(call);
                    }
                  }
                  // If their is no shell tool call then just execute all
                  if (MCPTools.length !== 0) {
                    await flushBatch();
                  }
                  if (subAgentRuns.length !== 0) {
                    const settledRuns = await Promise.allSettled(
                      subAgentRuns.map((subAgentRun) => subAgentRun.run),
                    );
                    for (const [index, settledRun] of settledRuns.entries()) {
                      if (settledRun.status !== 'rejected') continue;
                      // A subagent can reject before it persists its own result
                      // (session creation, dynamic import, result persistence).
                      // Record a failed tool result so the call never stays
                      // running and the CLI never shows "no result recorded".
                      const call = subAgentRuns[index]!.call;
                      const errorMessage = `Subagent execution failed before producing a result: ${errorToString(
                        settledRun.reason,
                      )}`;
                      await persistAndEmitResult(
                        call,
                        errorMessage,
                        false,
                        errorMessage,
                        undefined,
                        undefined,
                        undefined,
                      );
                    }
                  }
                } finally {
                  await flushPendingImages();
                }
              };
              await executeToolCall();

              this.messageQueue.push(MessageQueueEvents.toolCallDone);
              // to-do save messages code below this
            } catch (err) {
              if (err! instanceof ToolError) {
                // tool specific errors were already added.
                const fullErrMessage = `An error occurred while resolving tool call: ${err instanceof Error ? `${err.message} ${err.cause}` : err}`;
                void logError(
                  LogType.mcp,
                  this.projectDirectoryName,
                  this.sessionId,
                  'error while resolving tool call',
                  err,
                );
                reject(fullErrMessage);
              } else {
                void logError(
                  LogType.mcp,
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
}
