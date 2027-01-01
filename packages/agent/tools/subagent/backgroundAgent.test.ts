import { describe, expect, mock, test } from 'bun:test';
import { ReasoningEffort } from '@baby-panda/types';

// The agent module graph opens a real SQLite database at import time through
// @baby-panda/db, so the module is mocked before the subagent is imported.
mock.module('@baby-panda/db', () => ({
  SQLSafeExecutor: async (fn: (...args: never[]) => unknown, args: unknown[]) =>
    fn(...(args as never[])),
  runMigrations: async () => {},
  createSession: async () => 'test-session',
  createMessage: async () => {},
  getMessages: async () => [],
  addProvider: async () => ({}),
  getProviders: async () => [],
  getSessions: async () => [],
  updateSession: async () => {},
  getSession: async () => [{}],
  getSessionsByProjectDirectory: async () => [],
  getSessionsByParentSessionId: async () => [],
  subAgentNameExists: async () => true,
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

const { BackgroundAgent } = await import('./backgroundAgent');
const { DuplicateSubAgentNameError } = await import('./main');

describe('createBackgroundAgent fail-fast naming', () => {
  test('throws DuplicateSubAgentNameError before spawning a worker when the name is taken', async () => {
    const fakeParent = { sessionId: 'parent-1' } as any;

    await expect(
      BackgroundAgent.createBackgroundAgent(
        'call-1',
        fakeParent,
        {
          url: '',
          apikey: '',
          purpose: 'General',
          parentSessionId: 'parent-1',
          subagentName: 'taken',
          model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
          reasoningEffort: ReasoningEffort.none,
        } as any,
        'taken',
      ),
    ).rejects.toThrow(DuplicateSubAgentNameError);
  });
});
