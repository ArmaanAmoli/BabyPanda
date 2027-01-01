import { describe, expect, mock, test, beforeEach } from 'bun:test';
import {
  ReasoningEffort,
  Role,
  type AssistantMessage,
  type MessagesArray,
  type UserMessage,
} from '@baby-panda/types';

// The agent module graph opens a real SQLite database at import time through
// @baby-panda/db, so the module is mocked before the subagent is imported.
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
  getSessionsByParentSessionId: async () => [],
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

let sessionRow: Record<string, unknown> = { messagesCount: 0 };
let messagesRows: {
  id: string;
  sessionId: string;
  content: string;
  role: Role;
  sequence: number;
}[] = [];

const { BabyPandaSubAgent } = await import('./main');

function buildSubAgent(sessionId: string): InstanceType<typeof BabyPandaSubAgent> {
  return new BabyPandaSubAgent({
    url: 'http://127.0.0.1:1/v1/chat/completions',
    apikey: 'test-key',
    purpose: 'General',
    parentSessionId: 'parent-1',
    sessionId,
    subagentName: 'test-subagent',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    reasoningEffort: ReasoningEffort.none,
  });
}

function agentState(agent: InstanceType<typeof BabyPandaSubAgent>) {
  return agent as unknown as { messages: MessagesArray; nextSequence: number };
}

describe('resume-from-existing-subagent-session', () => {
  beforeEach(() => {
    sessionRow = { messagesCount: 0 };
    messagesRows = [];
  });

  test('fresh subagent keeps only the system instructions and starts at sequence 0', async () => {
    const subAgent = buildSubAgent('fresh-session');
    await subAgent.init();

    const state = agentState(subAgent);
    expect(state.messages).toHaveLength(2);
    expect(state.messages[0]?.role).toBe(Role.system);
    expect(state.messages[1]?.role).toBe(Role.system);
    expect(state.nextSequence).toBe(0);
  });

  test('resumed subagent rehydrates persisted history and continues the sequence', async () => {
    const userRow: UserMessage = { role: Role.user, content: 'what is the plan?' };
    const assistantRow: AssistantMessage = {
      role: Role.assistant,
      content: 'The plan is to explore.',
      reasoning_content: '',
      tool_calls: [],
    };
    messagesRows = [
      {
        id: 'm1',
        sessionId: 'resumed-session',
        content: JSON.stringify(userRow),
        role: Role.user,
        sequence: 0,
      },
      {
        id: 'm2',
        sessionId: 'resumed-session',
        content: JSON.stringify(assistantRow),
        role: Role.assistant,
        sequence: 1,
      },
    ];
    sessionRow = { messagesCount: 2 };

    const subAgent = buildSubAgent('resumed-session');
    await subAgent.init();

    const state = agentState(subAgent);
    expect(state.messages).toHaveLength(4);
    expect(state.messages[0]?.role).toBe(Role.system);
    expect(state.messages[1]?.role).toBe(Role.system);
    expect(state.messages[2]).toMatchObject({ role: Role.user, content: 'what is the plan?' });
    expect(state.messages[3]).toMatchObject({
      role: Role.assistant,
      content: 'The plan is to explore.',
    });
    expect(state.nextSequence).toBe(2);
  });
});
