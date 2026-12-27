import { promises as fsPromises } from 'fs';
import { z } from 'zod';
import {
  ReadToolSchema,
  GrepToolSchema,
  EditToolSchema,
  GlobToolSchema,
  DeleteToolSchema,
  ListToolSchema,
  WriteToolSchema,
  MkdirSchema,
  WebSearchSchema,
  GetWebPageSchema,
  ReadSkillSchema,
  AddSkillSchema,
  ShellCallSchema,
  KillShellCallSchema,
  ViewImageCallSchema,
  ToolError,
  Role,
  parseMcpToolName,
  type ToolName,
  type UserPermission,
  type UserMessage,
  type WsToolCallStats,
  type WsToolPageResult,
  WsEventTypes,
  ContentType,
} from '@baby-panda/types';
import { getSkillByName, readSkillBody, writeSkill } from '@baby-panda/utils';
import type { AgentToolCall } from '../config/tools';
import type { Tool } from '../types';
import type { BabyPandaAgent } from '../agent';
import { read, edit, glob, del, list, write, mkdir } from './filesystem';
import { grep } from './grep';
import { shell, isBackgroundTask } from './shell';
import { webSearch } from './webSearch';
import { getWebPage } from './getWebPageContent';
import { imagePathToURL } from './viewImage';
import { addToMemory } from '../memory/utils/memory';
import { listNotes, readNotes, writeNotes, editNotes, deleteNotes } from '../memory/utils/notes';
import { executeSubAgentCall } from './subagent/executeSubAgent';
import type { BabyPandaSubAgent } from './subagent/main';

const AddToMemorySchema = z.object({ content: z.string() });
const WriteNotesSchema = z.object({
  fileName: z.string(),
  content: z.string().default(''),
});
const ReadNotesSchema = z.object({
  fileName: z.string(),
  offset: z.number(),
  limit: z.number(),
});
const EditNotesSchema = z.object({
  fileName: z.string(),
  old_str: z.string(),
  new_str: z.string(),
});
const DeleteNotesSchema = z.object({
  fileName: z.string(),
});

/** Payload handed to the tool-result channel for every finished tool call. */
export interface ToolResultPayload {
  call: Tool;
  content: string;
  success: boolean;
  error?: string;
  before?: string | null;
  stats?: WsToolCallStats;
  pages?: WsToolPageResult[];
}

export interface ToolExecutorDeps {
  /**
   * Tool channel: called once per finished tool call, in completion order.
   * The agent persists the result, pushes it onto the in-flight message list
   * and notifies the CLI. `call.name === 'addSkill'` with `success` also
   * refreshes the skills instruction.
   */
  onToolResult: (result: ToolResultPayload) => Promise<void>;
  /**
   * Permission channel: asks the user to approve a shell command. The agent
   * emits the prompt and resolves once the CLI answers; true runs the
   * command, false reports a permission denial as the tool result.
   */
  requestPermission: (permission: UserPermission) => Promise<boolean>;
  /**
   * Image channel: called once per `view_image` image after the whole batch
   * has settled, because tool results must directly follow the assistant
   * message that called them (images ride on user messages).
   */
  onImageMessage: (message: UserMessage) => Promise<void>;
  /** Owning agent, handed to sub-agent runs so they report through the same plumbing. */
  parent: BabyPandaAgent;
}

/** Renders any thrown value as a one-line message for the transcript. */
export function errorToString(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  const split = text.split('\n');
  return split.length - (split.at(-1) != '\n' ? 0 : 1);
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
        const matches =
          parsed != null && typeof parsed === 'object'
            ? (parsed as { matches?: unknown }).matches
            : undefined;
        return typeof matches === 'number' ? { matches } : undefined;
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

function ok(output: unknown): { content: string; success: true } {
  return {
    content: typeof output === 'string' ? output : (JSON.stringify(output) ?? 'null'),
    success: true,
  };
}

function invalidArgs(
  name: string,
  error: z.ZodError,
): { content: string; success: false; error: string } {
  const message = `Invalid arguments for tool "${name}": ${error.message}`;
  return { content: message, success: false, error: message };
}

/**
 * The timeout a shell call runs under.
 *
 * A background command runs until it finishes or is stopped with
 * `kill_shell`, so it has no timeout at all. The timeout the model sent is
 * not applied to it: that argument is filled in on its own — a schema
 * default, or a model that copies the number out of the description — and
 * a cap the model never really asked for would stop a dev server after
 * two minutes.
 */
export function resolveShellTimeout(
  parsedTimeout: number | undefined,
  isAsync: boolean,
): number | undefined {
  return isAsync ? undefined : parsedTimeout;
}

/**
 * Executes tool calls against the native in-process tool implementations.
 *
 * One batch per assistant message. The executor owns call ordering and
 * concurrency: consecutive "regular" tools run as one sequential batch, while
 * shell (permission semantics), write/edit (before-snapshots), view_image
 * (image flush ordering) and sub_agent (concurrent runs) run individually.
 * Results are reported through the tool channel as each call finishes.
 */
export class ToolExecutor {
  private readonly onToolResult: ToolExecutorDeps['onToolResult'];
  private readonly requestPermission: ToolExecutorDeps['requestPermission'];
  private readonly onImageMessage: ToolExecutorDeps['onImageMessage'];
  private readonly parent: BabyPandaAgent;

  constructor(deps: ToolExecutorDeps) {
    this.onToolResult = deps.onToolResult;
    this.requestPermission = deps.requestPermission;
    this.onImageMessage = deps.onImageMessage;
    this.parent = deps.parent;
  }

  async executeTool(calls: AgentToolCall[]): Promise<void> {
    const pending: Tool[] = [];
    const subAgentRuns: { call: Tool; run: Promise<void> }[] = [];
    const imageMessages: UserMessage[] = [];

    const flushPending = async () => {
      for (const batched of pending.splice(0)) {
        await this.executeBuiltinTool(batched);
      }
    };

    // Tool messages must immediately follow the assistant message that
    // called them, so images are appended only after every tool result of
    // this batch, including subagents. The flush lives in a finally so a
    // mid-batch ToolError does not drop the images already collected.
    try {
      for (const rawcall of calls) {
        const call: Tool = {
          id: rawcall.id,
          name: rawcall.function.name,
          arguments: JSON.parse(rawcall.function.arguments),
        };
        switch (call.name) {
          case 'shell':
            // Run pending tools first so execution order is preserved, then
            // handle the shell call itself — it must never be skipped,
            // otherwise no permission prompt is sent and the CLI stays stuck
            // on "running".
            await flushPending();
            await this.executeShellCall(call);
            break;
          case 'write':
          case 'edit':
            // File mutations run individually (after flushing pending tools)
            // so the before-snapshot is taken right before the mutation, in
            // execution order.
            await flushPending();
            await this.executeBuiltinTool(call);
            break;
          case 'view_image':
            // Preserve call order: run any batched tools first, then read the
            // image. The image itself rides the user message flushed after
            // this batch.
            await flushPending();
            await this.executeViewImage(call, imageMessages);
            break;
          case 'sub_agent':
            // Start the subagent without awaiting it here so several
            // subagent calls in this batch can run concurrently.
            await flushPending();

            const registerSubAgent = (subAgent: BabyPandaSubAgent) => {
              this.parent.registerActiveSubAgent(subAgent);
            };
            const unRegisterSubAgent = (subAgent: BabyPandaSubAgent) => {
              this.parent.unregisterActiveSubAgent(subAgent);
            };

            const emit = (contentType: WsEventTypes, payload: any) => {
              this.parent.emit(contentType, payload);
            };

            const onPermission = (permission: UserPermission) => {
              this.parent.emit(ContentType.permission, permission);
            };

            subAgentRuns.push({
              call,
              run: executeSubAgentCall({
                url: this.parent.client.url,
                apikey: this.parent.client.apikey,
                call,
                emit,
                onPermission,
                sessionId: this.parent.sessionId,
                registerSubAgent,
                unRegisterSubAgent,

                persistAndEmitResult: (
                  persistedCall,
                  content,
                  success,
                  error,
                  before,
                  stats,
                  pages,
                ) =>
                  this.onToolResult({
                    call: persistedCall,
                    content,
                    success,
                    ...(error !== undefined ? { error } : {}),
                    ...(before !== undefined ? { before } : {}),
                    ...(stats !== undefined ? { stats } : {}),
                    ...(pages !== undefined ? { pages } : {}),
                  }),
              }),
            });
            break;
          default:
            pending.push(call);
        }
      }
      await flushPending();
      if (subAgentRuns.length > 0) {
        const settledRuns = await Promise.allSettled(
          subAgentRuns.map((subAgentRun) => subAgentRun.run),
        );
        for (const [index, settledRun] of settledRuns.entries()) {
          if (settledRun.status !== 'rejected') continue;
          // A subagent can reject before it persists its own result (session
          // creation, dynamic import, result persistence). Record a failed
          // tool result so the call never stays running and the CLI never
          // shows "no result recorded".
          const call = subAgentRuns[index]!.call;
          const errorMessage = `Subagent execution failed before producing a result: ${errorToString(
            settledRun.reason,
          )}`;
          await this.onToolResult({
            call,
            content: errorMessage,
            success: false,
            error: errorMessage,
          });
        }
      }
    } finally {
      for (const imageMessage of imageMessages.splice(0)) {
        await this.onImageMessage(imageMessage);
      }
    }
  }

  /** Executes one tool and reports the outcome through the tool channel. */
  private async executeBuiltinTool(call: Tool): Promise<void> {
    const args = (call.arguments ?? {}) as Record<string, unknown>;
    const before = await captureBeforeContent(call.name, args);
    const { content, success, error } = await this.invokeNativeTool(call.name, args);
    const stats = computeToolStats(call.name, args, content, !success);
    const pages = computeToolPages(call.name, args, content, error);
    await this.onToolResult({
      call,
      content,
      success,
      ...(error !== undefined ? { error } : {}),
      ...(before !== undefined ? { before } : {}),
      ...(stats !== undefined ? { stats } : {}),
      ...(pages !== undefined ? { pages } : {}),
    });
  }

  /** Validates the arguments and dispatches to the native implementation. */
  private async invokeNativeTool(
    name: ToolName,
    args: Record<string, unknown>,
  ): Promise<{ content: string; success: boolean; error?: string }> {
    try {
      switch (name) {
        case 'read': {
          const parsed = ReadToolSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('read', parsed.error);
          return ok(await read(parsed.data));
        }
        case 'grep': {
          const parsed = GrepToolSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('grep', parsed.error);
          const result = await grep(parsed.data);
          // Exit code 1 only means "no matches"; 2 means ripgrep itself failed
          // (bad pattern, unreadable path), which is worth surfacing as a tool error.
          if (result.exitCode !== null && result.exitCode > 1) {
            return {
              content: JSON.stringify(result),
              success: false,
              error: result.stderr.trim() || `ripgrep exited with code ${result.exitCode}`,
            };
          }
          return ok(result);
        }
        case 'edit': {
          const parsed = EditToolSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('edit', parsed.error);
          return ok(await edit(parsed.data));
        }
        case 'glob': {
          const parsed = GlobToolSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('glob', parsed.error);
          return ok(await glob(parsed.data.pattern, parsed.data.ignorePatterns));
        }
        case 'delete': {
          const parsed = DeleteToolSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('delete', parsed.error);
          return ok(await del(parsed.data.path, parsed.data.options));
        }
        case 'list': {
          const parsed = ListToolSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('list', parsed.error);
          return ok(await list(parsed.data.path));
        }
        case 'write': {
          const parsed = WriteToolSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('write', parsed.error);
          return ok(await write(parsed.data.path, parsed.data.content));
        }
        case 'mkdir': {
          const parsed = MkdirSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('mkdir', parsed.error);
          return ok(await mkdir(parsed.data.path));
        }
        case 'web_search': {
          const parsed = WebSearchSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('web_search', parsed.error);
          return ok(await webSearch(parsed.data.query));
        }
        case 'get_web_page': {
          const parsed = GetWebPageSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('get_web_page', parsed.error);
          return ok(await getWebPage(parsed.data.url));
        }
        case 'add_content_to_memory': {
          const parsed = AddToMemorySchema.safeParse(args);
          if (!parsed.success) return invalidArgs('add_content_to_memory', parsed.error);
          return ok(await addToMemory(parsed.data.content));
        }
        case 'write_notes': {
          const parsed = WriteNotesSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('write_notes', parsed.error);
          return ok(await writeNotes(parsed.data.fileName, parsed.data.content));
        }
        case 'list_notes':
          return ok(await listNotes());
        case 'read_notes': {
          const parsed = ReadNotesSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('read_notes', parsed.error);
          return ok(await readNotes(parsed.data.fileName, parsed.data.offset, parsed.data.limit));
        }
        case 'edit_notes': {
          const parsed = EditNotesSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('edit_notes', parsed.error);
          return ok(
            await editNotes(parsed.data.fileName, parsed.data.old_str, parsed.data.new_str),
          );
        }
        case 'delete_notes': {
          const parsed = DeleteNotesSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('delete_notes', parsed.error);
          return ok(await deleteNotes(parsed.data.fileName));
        }
        case 'readSkill': {
          const parsed = ReadSkillSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('readSkill', parsed.error);
          // Two-tier resolution with project (cwd) precedence, shared with the
          // CLI and the agent context list.
          const skill = await getSkillByName(parsed.data.name);
          if (!skill) {
            const message = `Unknown skill: ${parsed.data.name}. Use one of the skills listed in the system instructions.`;
            return { content: message, success: false, error: message };
          }
          if (skill.disableModelInvocation) {
            const message = `Skill "${parsed.data.name}" is user-only (disable-model-invocation) and cannot be invoked by the model.`;
            return { content: message, success: false, error: message };
          }
          return ok(
            `Skill: ${skill.name} (${skill.source}) \n${await readSkillBody(skill.filePath)}`,
          );
        }
        case 'addSkill': {
          const parsed = AddSkillSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('addSkill', parsed.error);
          try {
            return ok(await writeSkill(parsed.data));
          } catch (err) {
            return { content: errorToString(err), success: false, error: errorToString(err) };
          }
        }
        case 'kill_shell': {
          const parsed = KillShellCallSchema.safeParse(args);
          if (!parsed.success) return invalidArgs('kill_shell', parsed.error);
          const { found, killed } = this.parent.killBackgroundShellProcess(parsed.data.processId);
          if (!found) {
            const message = `No background shell process with id "${parsed.data.processId}" is known to this session. It may have already exited.`;
            return { content: message, success: false, error: message };
          }
          if (!killed) {
            const message = `Background shell process "${parsed.data.processId}" had already exited; nothing was killed.`;
            return { content: message, success: false, error: message };
          }
          return ok(`Killed background shell process "${parsed.data.processId}".`);
        }
        default: {
          // External MCP tools arrive as mcp__<server>__<tool>; anything else
          // is genuinely unknown.
          const mcp = parseMcpToolName(name);
          if (mcp) {
            const result = await this.parent.callMcpTool(mcp.server, mcp.tool, args);
            return {
              content: result.content,
              success: result.success,
              ...(result.error !== undefined ? { error: result.error } : {}),
            };
          }
          const message = `Unknown tool: ${String(name)}`;
          return { content: message, success: false, error: message };
        }
      }
    } catch (err) {
      const message = errorToString(err);
      return { content: message, success: false, error: message };
    }
  }

  private async executeShellCall(call: Tool): Promise<void> {
    const parsed = ShellCallSchema.safeParse(call.arguments);
    if (!parsed.success) {
      const errorMessage = `Tool Call Syntax Error : received bad arguments for bash tool here is what you send ${JSON.stringify(call.arguments)} and here is the parsing error ${parsed.error}`;
      await this.onToolResult({ call, content: errorMessage, success: false, error: errorMessage });
      throw new ToolError(errorMessage);
    }
    // A call that names a running background process writes to it instead of
    // starting a new one.
    if (parsed.data.processId !== undefined) {
      await this.writeToBackgroundShell(call, parsed.data.processId, parsed.data.command);
      return;
    }
    const permissionObject: UserPermission = {
      toolCallId: call.id,
      permission: false,
      content: parsed.data.command,
    };
    const granted = await this.requestPermission(permissionObject);
    if (!granted) {
      const deniedMessage =
        '[PERMISSION DENIED] Command execution denied by user. Ask the user for clarification or alternative instructions.';
      await this.onToolResult({
        call,
        content: deniedMessage,
        success: false,
        error: deniedMessage,
      });
      return;
    }
    // A background command runs until it finishes or is stopped with
    // `kill_shell`, so it has no timeout. A foreground command gets the
    // default one.
    const timeout = resolveShellTimeout(parsed.data.timeout, parsed.data.isAsync);
    const rawResult = await shell({
      command: parsed.data.command,
      timeout,
      isAsync: parsed.data.isAsync,
      onExit: (processId) => this.parent.unregisterBackgroundShellProcess(processId),
    });

    if (isBackgroundTask(rawResult)) {
      // The handles stay with the agent: the model only gets the id and
      // reaches the process through `kill_shell` and through a shell call
      // that names the id.
      this.parent.registerBackgroundShellProcess(rawResult.id, {
        logFilePath: rawResult.logFilePath,
        kill: rawResult.kill,
        write: rawResult.write,
        pid: rawResult.pid,
        command: parsed.data.command,
        name: parsed.data.name,
      });
      if (rawResult.exited) {
        // The command finished before it could be registered.
        this.parent.unregisterBackgroundShellProcess(rawResult.id);
      }
      await this.onToolResult({
        call,
        content: JSON.stringify({
          processId: rawResult.id,
          pid: rawResult.pid,
          logFilePath: rawResult.logFilePath,
        }),
        success: true,
      });
      return;
    }

    await this.onToolResult({
      call,
      content: JSON.stringify(rawResult),
      success: true,
    });
  }

  /**
   * Writes a command to the stdin of a background shell process that is
   * already running, instead of starting a new one.
   *
   * The command is still a command, so it asks for permission like any other
   * shell call: the background process was allowed once, this is a new
   * command for it.
   */
  private async writeToBackgroundShell(
    call: Tool,
    processId: string,
    command: string,
  ): Promise<void> {
    const target = this.parent.getBackgroundShellProcess(processId);
    if (target === undefined) {
      // Say how to start a command, so a model that filled the id in with a
      // made-up value recovers in one step instead of trying another one.
      const message = `No background shell process with the id "${processId}" is known to this session. It may have already exited. Leave the process id out to start a new command instead.`;
      await this.onToolResult({ call, content: message, success: false, error: message });
      return;
    }
    const permissionObject: UserPermission = {
      toolCallId: call.id,
      permission: false,
      content: command,
    };
    const granted = await this.requestPermission(permissionObject);
    if (!granted) {
      const deniedMessage =
        '[PERMISSION DENIED] Command execution denied by user. Ask the user for clarification or alternative instructions.';
      await this.onToolResult({
        call,
        content: deniedMessage,
        success: false,
        error: deniedMessage,
      });
      return;
    }
    // A line-oriented child (a shell, `cat`, a REPL) only sees the command
    // once it arrives as a whole line.
    const input = command.endsWith('\n') ? command : `${command}\n`;
    if (!target.write(input)) {
      const message = `Background shell process "${processId}" had already exited; nothing was written.`;
      await this.onToolResult({ call, content: message, success: false, error: message });
      return;
    }
    await this.onToolResult({
      call,
      content: JSON.stringify({
        processId,
        logFilePath: target.logFilePath,
        wrote: input,
      }),
      success: true,
    });
  }

  private async executeViewImage(call: Tool, imageMessages: UserMessage[]): Promise<void> {
    const parsed = ViewImageCallSchema.safeParse(call.arguments);
    if (!parsed.success) {
      const errorMessage = `Tool Call Syntax Error : received bad arguments for view_image tool here is what you send ${JSON.stringify(call.arguments)} and here is the parsing error ${parsed.error}`;
      await this.onToolResult({ call, content: errorMessage, success: false, error: errorMessage });
      throw new ToolError(errorMessage);
    }
    try {
      const dataUrl = await imagePathToURL(parsed.data.path);
      const imageMessage: UserMessage = {
        role: Role.user,
        isInjected: true,
        content: [
          { type: 'text', text: `[view_image] ${parsed.data.path}` },
          { type: 'image', image: dataUrl },
        ],
      };
      await this.onToolResult({
        call,
        content: `Image loaded: ${parsed.data.path}`,
        success: true,
      });
      imageMessages.push(imageMessage);
    } catch (error) {
      const message = errorToString(error);
      await this.onToolResult({ call, content: message, success: false, error: message });
    }
  }
}
