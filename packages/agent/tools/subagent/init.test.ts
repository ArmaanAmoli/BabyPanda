import { describe, expect, mock, test, beforeEach } from 'bun:test';
import type { SubAgentRecord } from '@baby-panda/types';

// The agent module graph opens a real SQLite database at import time through
// @baby-panda/db, so the module is mocked before the agent is imported.
let sessionRow: Record<string, unknown> = { messagesCount: 0 };
let childRows: Record<string, unknown>[] = [];
let childRowsError: Error | null = null;
let messagesRows: unknown[] = [];

mock.module('@baby-panda/db', () => ({
  SQLSafeExecutor: async (fn: (...args: never[]) => unknown, args: unknown[]) =>
    fn(...(args as never[])),
  runMigrations: async () => {},
  createSession: async (parentSessionId?: string) =>
    `test-session-${String(parentSessionId ?? 'fresh')}`,
  createMessage: async () => {},
  getMessages: async () => messagesRows,
  addProvider: async () => ({}),
  getProviders: async () => [],
  getSessions: async () => [],
  updateSession: async () => {},
  getSession: async () => [sessionRow],
  getSessionsByProjectDirectory: async () => [],
  getSessionsByParentSessionId: async () => {
    if (childRowsError) throw childRowsError;
    return childRows;
  },
  subAgentNameExists: async () => false,
  renameSession: async () => ({}),
  getSessionName: async () => null,
  getCompactionSummaries: async () => [],
  getMostRecentCompactionSummary: async () => undefined,
  getMessagesForSummary: async () => [],
  getWebApiKeys: async () => [],
  deleteSession: async () => {},
  closeDatabase: () => {},
}));

// Compaction is imported through the agent module graph; stub it so no real
// work happens and no real DB is touched.
mock.module('@agent/memory/services/compaction', () => ({
  compaction: async () => {
    throw new Error('summary request failed');
  },
}));

const { BabyPandaAgent } = await import('../../agent');

function buildAgent(sessionId: string): InstanceType<typeof BabyPandaAgent> {
  return new BabyPandaAgent(
    { url: 'http://127.0.0.1:1/v1/chat/completions', apikey: 'test-key' },
    sessionId,
  );
}

function agentState(agent: InstanceType<typeof BabyPandaAgent>) {
  return agent as unknown as {
    subAgents: Record<string, SubAgentRecord>;
    nextSequence: number;
  };
}

describe('subagent hydration on init()', () => {
  beforeEach(() => {
    sessionRow = { messagesCount: 0 };
    childRows = [];
    childRowsError = null;
    messagesRows = [];
  });

  test('init() loads child sessions into subAgents without spawning workers', async () => {
    childRows = [
      {
        id: 'child-1',
        name: 'auth-map',
        purpose: 'Explore',
        provider: 'Nvidia',
        model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        reasoningEffort: 'low',
      },
      // legacy row: no stored metadata at all
      {
        id: 'child-2',
        name: null,
        purpose: null,
        provider: null,
        model: null,
        reasoningEffort: null,
      },
    ];

    const agent = buildAgent('parent-1');
    await agent.init();

    const state = agentState(agent);
    expect(Object.keys(state.subAgents)).toEqual(['child-1', 'child-2']);
    expect(state.subAgents['child-1']).toMatchObject({
      sessionId: 'child-1',
      name: 'auth-map',
      purpose: 'Explore',
      provider: 'Nvidia',
      model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      reasoningEffort: 'low',
    });
    expect(state.subAgents['child-2']).toMatchObject({
      sessionId: 'child-2',
      name: 'subagent',
      purpose: 'General',
      provider: null,
      model: null,
      reasoningEffort: null,
    });
  });

  test('init() keeps running when loading child sessions fails', async () => {
    childRowsError = new Error('db down');

    const agent = buildAgent('parent-1');
    // child discovery is best-effort: a DB failure must not break startup
    await expect(agent.init()).resolves.toBeUndefined();

    const state = agentState(agent);
    expect(state.subAgents).toEqual({});
    expect(state.nextSequence).toBe(0);
  });
});
