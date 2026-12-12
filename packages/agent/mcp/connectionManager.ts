import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Readable } from 'node:stream';
import { mcpToolName, type McpServerConfig, type McpServerStatus } from '@baby-panda/types';
import type { ConfiguredMcpServer } from '@baby-panda/utils';
import type { ModelTool } from '../config/tools';

/**
 * MCP connection manager.
 *
 * Owns every live MCP connection for one agent: connecting (stdio spawn or
 * streamable-HTTP handshake), tool discovery, tool calls, and the per-server
 * status the `/mcp` menu renders. Connections are created only on an explicit
 * `connect` — the manager never connects on its own.
 *
 * The SDK client is hidden behind `McpSession`, a narrow structural interface,
 * so the whole module is testable with a fake session and no real MCP server.
 */

/** One tool as advertised by an MCP server. */
export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/** The relevant surface of an MCP `CallToolResult`. */
export interface McpToolCallOutcome {
  content: unknown;
  isError?: boolean;
  structuredContent?: unknown;
}

/** The narrow view of a connected MCP session the manager depends on. */
export interface McpSession {
  listTools(): Promise<{ tools: McpToolDefinition[] }>;
  callTool(
    params: { name: string; arguments: Record<string, unknown> },
    options?: { timeout?: number },
  ): Promise<McpToolCallOutcome>;
  close(): Promise<void>;
}

/** Creates (and connects) a session for one server configuration. */
export type McpSessionFactory = (config: McpServerConfig) => Promise<McpSession>;

export interface McpToolCallResult {
  content: string;
  success: boolean;
  error?: string;
}

type Connection =
  | {
      status: 'connected';
      config: McpServerConfig;
      session: McpSession;
      tools: McpToolDefinition[];
    }
  | { status: 'failed'; config: McpServerConfig; error: string };

const CLIENT_INFO = { name: 'babypanda', version: '1.0.0' } as const;
const CONNECT_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 120_000;
/** How much of a stdio server's stderr is kept for the failure message. */
const STDERR_TAIL_LIMIT = 8 * 1024;
/** How much of that tail is quoted in the (single-line) status error. */
const STDERR_REPORT_LIMIT = 500;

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
 * Drains a stdio server's stderr into a bounded tail.
 *
 * The SDK defaults to `stderr: "inherit"`, which would let the server's own
 * output — npx install notices, server logs — write straight over the
 * terminal the TUI owns. The transport is created with `stderr: "pipe"`, and
 * this keeps that pipe drained (a full buffer would block the child) while
 * remembering the tail for the failure message.
 */
function captureStderr(transport: StdioClientTransport): () => string {
  let tail = '';
  // The PassThrough exists before start(), so early output (a failing npx, a
  // missing binary) is captured too.
  const stream = transport.stderr as Readable | null;
  if (stream) {
    stream.on('data', (chunk: Buffer | string) => {
      tail += typeof chunk === 'string' ? chunk : chunk.toString();
      if (tail.length > STDERR_TAIL_LIMIT) {
        tail = tail.slice(-STDERR_TAIL_LIMIT);
      }
    });
    stream.on('error', () => {
      // A server that dies mid-stream closes the pipe; the tail is still
      // worth reporting.
    });
  }
  return () => tail.trim();
}

/** Collapses a captured tail into one short line for a status message. */
function reportStderr(tail: string): string {
  const oneLine = tail.replace(/\s+/g, ' ').trim();
  return oneLine.length > STDERR_REPORT_LIMIT
    ? `${oneLine.slice(0, STDERR_REPORT_LIMIT)}…`
    : oneLine;
}

/** The default session factory: the official MCP client SDK. */
export const createSdkSession: McpSessionFactory = async (config) => {
  const transport =
    config.transport === 'stdio'
      ? new StdioClientTransport({
          command: config.command,
          args: config.args,
          env: config.env,
          // Never inherit: the TUI owns the terminal, and a server writing to
          // the inherited stderr overwrites the UI. Piped and drained below.
          stderr: 'pipe',
        })
      : new StreamableHTTPClientTransport(new URL(config.url), {
          requestInit: { headers: config.headers },
        });
  const stderrTail =
    config.transport === 'stdio' ? captureStderr(transport as StdioClientTransport) : () => '';
  const client = new Client(CLIENT_INFO, { capabilities: {} });
  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
  } catch (error) {
    // A failed handshake is far easier to act on with the server's own
    // complaint attached (a missing binary, an npx error, a bad URL).
    const tail = reportStderr(stderrTail());
    const message = errorToString(error);
    throw new Error(tail.length > 0 ? `${message} — server output: ${tail}` : message, {
      cause: error,
    });
  }
  // The SDK client structurally satisfies McpSession; the cast keeps the
  // module's contract independent of the SDK's exact generic signatures.
  return client as unknown as McpSession;
};

/** Converts one MCP tool into the model-facing `mcp__<server>__<tool>` entry. */
export function mcpToolToModelTool(server: string, tool: McpToolDefinition): ModelTool {
  const schema =
    tool.inputSchema != null && typeof tool.inputSchema === 'object'
      ? (tool.inputSchema as {
          properties?: unknown;
          required?: unknown;
          additionalProperties?: unknown;
        })
      : {};
  return {
    type: 'function',
    function: {
      name: mcpToolName(server, tool.name),
      description: tool.description ?? '',
      parameters: {
        type: 'object',
        properties:
          schema.properties != null && typeof schema.properties === 'object'
            ? (schema.properties as Record<string, unknown>)
            : {},
        ...(Array.isArray(schema.required) ? { required: schema.required as string[] } : {}),
        ...(typeof schema.additionalProperties === 'boolean'
          ? { additionalProperties: schema.additionalProperties }
          : {}),
      },
    },
  };
}

/** Serializes a tool outcome into the tool-message content for the model. */
function serializeOutcome(outcome: McpToolCallOutcome): string {
  return JSON.stringify({
    content: outcome.content,
    ...(outcome.isError ? { isError: true } : {}),
    ...(outcome.structuredContent !== undefined
      ? { structuredContent: outcome.structuredContent }
      : {}),
  });
}

export class McpConnectionManager {
  private readonly connections = new Map<string, Connection>();

  constructor(private readonly createSession: McpSessionFactory = createSdkSession) {}

  /**
   * Connects a server and discovers its tools. An already-connected server
   * with an unchanged configuration is returned as-is; a changed
   * configuration reconnects. A failed attempt is remembered as `failed`
   * (with the error) so `/mcp` can show it — and every later `connect` retries
   * it, since a transient failure must be recoverable.
   */
  async connect(name: string, config: McpServerConfig): Promise<Connection> {
    const existing = this.connections.get(name);
    if (existing?.status === 'connected') {
      const unchanged = JSON.stringify(existing.config) === JSON.stringify(config);
      if (unchanged) return existing;
    }
    if (existing !== undefined) {
      await this.disconnect(name);
    }

    let session: McpSession;
    try {
      session = await this.createSession(config);
      const { tools } = await session.listTools();
      const connection: Connection = { status: 'connected', config, session, tools };
      this.connections.set(name, connection);
      return connection;
    } catch (error) {
      const connection: Connection = {
        status: 'failed',
        config,
        error: errorToString(error),
      };
      this.connections.set(name, connection);
      return connection;
    }
  }

  /** Closes a connection if one exists and forgets the server entirely. */
  async disconnect(name: string): Promise<void> {
    const existing = this.connections.get(name);
    this.connections.delete(name);
    if (existing?.status === 'connected') {
      try {
        await existing.session.close();
      } catch {
        // A server that is already gone needs no cleanup; the connection is
        // dropped either way.
      }
    }
  }

  /** Closes every connection (session teardown). */
  async disconnectAll(): Promise<void> {
    for (const name of [...this.connections.keys()]) {
      await this.disconnect(name);
    }
  }

  getConnection(name: string): Connection | undefined {
    return this.connections.get(name);
  }

  isConnected(name: string): boolean {
    return this.connections.get(name)?.status === 'connected';
  }

  /** Names of every server with a live connection. */
  getConnectedNames(): string[] {
    return [...this.connections.entries()]
      .filter(([, connection]) => connection.status === 'connected')
      .map(([name]) => name);
  }

  /** The configuration a server is currently connected with, if any. */
  getConnectedConfig(name: string): McpServerConfig | undefined {
    const connection = this.connections.get(name);
    return connection?.status === 'connected' ? connection.config : undefined;
  }

  /** Every connected server's tools as model-facing entries. */
  buildModelTools(): ModelTool[] {
    const tools: ModelTool[] = [];
    for (const [name, connection] of this.connections) {
      if (connection.status !== 'connected') continue;
      for (const tool of connection.tools) {
        tools.push(mcpToolToModelTool(name, tool));
      }
    }
    return tools;
  }

  /**
   * Calls a tool on a connected server. A server that is not connected (never
   * connected, failed, or disconnected mid-turn) answers with a failed result
   * instead of throwing, so the model can recover.
   */
  async callTool(
    server: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    const connection = this.connections.get(server);
    if (connection?.status !== 'connected') {
      const message = `MCP server "${server}" is not connected`;
      return { content: message, success: false, error: message };
    }
    try {
      const outcome = await connection.session.callTool(
        { name: tool, arguments: args },
        { timeout: CALL_TIMEOUT_MS },
      );
      if (outcome.isError === true) {
        const content = serializeOutcome(outcome);
        return { content, success: false, error: content };
      }
      return { content: serializeOutcome(outcome), success: true };
    } catch (error) {
      const message = errorToString(error);
      return {
        content: `MCP tool "${tool}" on server "${server}" failed: ${message}`,
        success: false,
        error: message,
      };
    }
  }

  /**
   * The status of every configured server, for the `/mcp` menu: connected
   * (with tool count and names), failed (with the error), or disconnected.
   */
  buildStatuses(configured: ConfiguredMcpServer[]): McpServerStatus[] {
    return configured.map((server) => {
      const connection = this.connections.get(server.name);
      const base = {
        name: server.name,
        scope: server.scope,
        transport: server.config.transport,
      };
      if (connection?.status === 'connected') {
        return {
          ...base,
          status: 'connected' as const,
          toolCount: connection.tools.length,
          tools: connection.tools.map((tool) => ({
            name: tool.name,
            ...(tool.description !== undefined ? { description: tool.description } : {}),
          })),
        };
      }
      if (connection?.status === 'failed') {
        return { ...base, status: 'failed' as const, error: connection.error };
      }
      return { ...base, status: 'disconnected' as const };
    });
  }
}
