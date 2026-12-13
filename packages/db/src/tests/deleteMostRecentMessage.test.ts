import { describe, expect, test } from 'bun:test';
import { runInFreshProcess, temporaryHome } from './isolatedDatabase';

describe('deleteMostRecentMessage', () => {
  test('deletes only the newest row and never reuses its sequence number', async () => {
    const { home, dispose } = temporaryHome();
    try {
      const result = runInFreshProcess<{
        deleted: string;
        remaining: string[];
        sequence: number;
        nextSequence: number;
        emptyDeletion: null;
      }>(
        home,
        `
          await database.runMigrations();
          const sessionId = await database.createSession();
          await database.createMessage(sessionId, JSON.stringify({ role: 'user', content: 'first' }), 'user');
          await database.createMessage(sessionId, JSON.stringify({ role: 'user', content: 'rejected' }), 'user');
          const deleted = await database.deleteMostRecentMessage(sessionId);
          await database.createMessage(sessionId, JSON.stringify({ role: 'user', content: 'recovery' }), 'user');
          const messages = await database.getMessages(sessionId);
          const [session] = await database.getSession(sessionId);
          const emptySessionId = await database.createSession();
          const emptyDeletion = await database.deleteMostRecentMessage(emptySessionId);
          console.log(JSON.stringify({
            deleted: JSON.parse(deleted.content).content,
            remaining: messages.map((message) => JSON.parse(message.content).content),
            sequence: messages.at(-1).sequence,
            nextSequence: session.messagesCount,
            emptyDeletion: emptyDeletion ?? null,
          }));
          database.closeDatabase();
        `,
      );

      expect(result.deleted).toBe('rejected');
      expect(result.remaining).toEqual(['first', 'recovery']);
      expect(result.sequence).toBe(2);
      expect(result.nextSequence).toBe(3);
      expect(result.emptyDeletion).toBeNull();
    } finally {
      dispose();
    }
  });
});
