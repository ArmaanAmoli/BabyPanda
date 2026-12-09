import { describe, expect, test, beforeEach } from 'bun:test';
import {
  McpConnectionManager,
  mcpToolToModelTool,
  type McpSession,
  type McpSessionFactory,
  type McpToolCallOutcome,
} from './connectionManager';
import type { McpServerConfig } from '@baby-panda/types';
import type { ConfiguredMcpServer } from '@baby-panda/utils';

const stdioConfig: McpServerConfig = {
  transport: 'stdio',
  command: 'npx',
  args: ['-y', 'server'],
  env: { DEBUG: '1' },
};

const remoteConfig: McpServerConfig = {
  transport: 'remote',
  url: 'https://example.com/mcp',
  headers: { Authorization: 'Bearer token' },
};

/** A session stub that records what it was asked and answers from a script. */
class FakeSession implements McpSession {
  static created: { config: McpServerConfig; session: FakeSession }[] = [];
  static failNextConnect = false;
  closed = false;
  tools = [{ name: 'do_thing', description: 'does a thing', inputSchema: { type: 'object' } }];
  calls: { name: string; arguments: Record<string, unknown> }[] = [];
  outcome: McpToolCallOutcome = { content: [{ type: 'text', text: 'done' }] };

  static factory: McpSessionFactory = async (config) => {
    if (FakeSession.failNextConnect) {
      FakeSession.failNextConnect = false;
      throw new Error('server would not start');
    }
    const session = new FakeSession();
    FakeSession.created.push({ config, session });
    return session;
  };

  static reset() {
    FakeSession.created = [];
    FakeSession.failNextConnect = false;
  }

  async listTools() {
    return { tools: this.tools };
  }

  async callTool(params: { name: string; arguments: Record<string, unknown> }) {
    this.calls.push(params);
    return this.outcome;
  }

  async close() {
    this.closed = true;
  }
}

function configured(
  name: string,
  config: McpServerConfig,
  scope: 'global' | 'local' = 'global',
): ConfiguredMcpServer {
  return { name, scope, config };
}

beforeEach(() => {
  FakeSession.reset();
});

describe('connect', () => {
  test('passes the stdio config through and discovers tools', async () => {
    const manager = new McpConnectionManager(FakeSession.factory);
    const connection = await manager.connect('playwright', stdioConfig);
    expect(connection.status).toBe('connected');
    expect(FakeSession.created).toHaveLength(1);
    expect(FakeSession.created[0]!.config).toEqual(stdioConfig);
    expect(manager.isConnected('playwright')).toBe(true);
  });

  test('is idempotent while the configuration is unchanged', async () => {
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('playwright', stdioConfig);
    await manager.connect('playwright', stdioConfig);
    expect(FakeSession.created).toHaveLength(1);
  });

  test('reconnects when the configuration changed', async () => {
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('playwright', stdioConfig);
    await manager.connect('playwright', { ...stdioConfig, args: ['-y', 'other'] });
    expect(FakeSession.created).toHaveLength(2);
    expect(FakeSession.created[0]!.session.closed).toBe(true);
  });

  test('a failed connect is remembered as failed with the error', async () => {
    FakeSession.failNextConnect = true;
    const manager = new McpConnectionManager(FakeSession.factory);
    const connection = await manager.connect('broken', stdioConfig);
    expect(connection.status).toBe('failed');
    expect(connection.status === 'failed' && connection.error).toBe('server would not start');
    expect(manager.isConnected('broken')).toBe(false);
    expect(manager.buildModelTools()).toEqual([]);
  });

  test('a retry after a failure can succeed', async () => {
    FakeSession.failNextConnect = true;
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('broken', stdioConfig);
    const retried = await manager.connect('broken', stdioConfig);
    expect(retried.status).toBe('connected');
  });
});

describe('disconnect', () => {
  test('closes the session and forgets the server', async () => {
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('playwright', stdioConfig);
    await manager.disconnect('playwright');
    expect(FakeSession.created[0]!.session.closed).toBe(true);
    expect(manager.getConnection('playwright')).toBeUndefined();
    expect(manager.getConnectedNames()).toEqual([]);
  });

  test('disconnectAll closes every connection', async () => {
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('one', stdioConfig);
    await manager.connect('two', remoteConfig);
    await manager.disconnectAll();
    expect(FakeSession.created.every((entry) => entry.session.closed)).toBe(true);
    expect(manager.getConnectedNames()).toEqual([]);
  });
});

describe('buildModelTools', () => {
  test('advertises connected tools as mcp__<server>__<tool>', async () => {
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('playwright', stdioConfig);
    expect(manager.buildModelTools()).toEqual([
      {
        type: 'function',
        function: {
          name: 'mcp__playwright__do_thing',
          description: 'does a thing',
          parameters: { type: 'object', properties: {} },
        },
      },
    ]);
  });

  test('a failed server contributes no tools', async () => {
    FakeSession.failNextConnect = true;
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('broken', stdioConfig);
    expect(manager.buildModelTools()).toEqual([]);
  });
});

describe('callTool', () => {
  test('serializes a successful outcome as JSON', async () => {
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('playwright', stdioConfig);
    const result = await manager.callTool('playwright', 'do_thing', { a: 1 });
    expect(result).toEqual({
      content: JSON.stringify({ content: [{ type: 'text', text: 'done' }] }),
      success: true,
    });
    expect(FakeSession.created[0]!.session.calls).toEqual([
      { name: 'do_thing', arguments: { a: 1 } },
    ]);
  });

  test('an isError outcome is a failed result', async () => {
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('playwright', stdioConfig);
    FakeSession.created[0]!.session.outcome = {
      content: [{ type: 'text', text: 'nope' }],
      isError: true,
    };
    const result = await manager.callTool('playwright', 'do_thing', {});
    expect(result.success).toBe(false);
    expect(result.error).toContain('nope');
  });

  test('a thrown protocol error is a failed result, not a crash', async () => {
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('playwright', stdioConfig);
    FakeSession.created[0]!.session.callTool = async () => {
      throw new Error('connection lost');
    };
    const result = await manager.callTool('playwright', 'do_thing', {});
    expect(result.success).toBe(false);
    expect(result.error).toBe('connection lost');
  });

  test('a server that is not connected answers with an error result', async () => {
    const manager = new McpConnectionManager(FakeSession.factory);
    const result = await manager.callTool('ghost', 'do_thing', {});
    expect(result.success).toBe(false);
    expect(result.error).toBe('MCP server "ghost" is not connected');
  });

  test('a failed server answers with an error result', async () => {
    FakeSession.failNextConnect = true;
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('broken', stdioConfig);
    const result = await manager.callTool('broken', 'do_thing', {});
    expect(result.success).toBe(false);
  });
});

describe('buildStatuses', () => {
  test('maps every configured server to its live status', async () => {
    FakeSession.failNextConnect = true;
    const manager = new McpConnectionManager(FakeSession.factory);
    await manager.connect('broken', stdioConfig);
    await manager.connect('live', remoteConfig).catch(() => undefined);
    // 'live' also failed (failNextConnect was consumed by 'broken'); connect
    // it for real now.
    await manager.connect('live', remoteConfig);

    const statuses = manager.buildStatuses([
      configured('broken', stdioConfig),
      configured('live', remoteConfig, 'local'),
      configured('idle', stdioConfig),
    ]);
    expect(statuses).toEqual([
      {
        name: 'broken',
        scope: 'global',
        transport: 'stdio',
        status: 'failed',
        error: 'server would not start',
      },
      {
        name: 'live',
        scope: 'local',
        transport: 'remote',
        status: 'connected',
        toolCount: 1,
        tools: ['do_thing'],
      },
      { name: 'idle', scope: 'global', transport: 'stdio', status: 'disconnected' },
    ]);
  });
});

describe('mcpToolToModelTool', () => {
  test('maps the input schema onto the model tool parameters', () => {
    expect(
      mcpToolToModelTool('server', {
        name: 'click',
        description: 'click a button',
        inputSchema: {
          type: 'object',
          properties: { selector: { type: 'string' } },
          required: ['selector'],
          additionalProperties: false,
        },
      }),
    ).toEqual({
      type: 'function',
      function: {
        name: 'mcp__server__click',
        description: 'click a button',
        parameters: {
          type: 'object',
          properties: { selector: { type: 'string' } },
          required: ['selector'],
          additionalProperties: false,
        },
      },
    });
  });

  test('a missing schema degrades to an empty object', () => {
    const tool = mcpToolToModelTool('server', { name: 'ping' });
    expect(tool.function.parameters).toEqual({ type: 'object', properties: {} });
    expect(tool.function.description).toBe('');
  });
});
