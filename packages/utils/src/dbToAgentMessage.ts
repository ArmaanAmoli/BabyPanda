import { Role } from '@baby-panda/types';
import type { DBMessage, MessagesArray, SkillHistoryEntry } from '@baby-panda/types';
import { BlobStore } from './imageStore';

/**
 * Converts DB rows to the history shape the CLI renders. The outer row role is
 * authoritative: a `role: 'skill'` row is returned as a SkillHistoryEntry
 * (name + wrapped content) instead of the inner provider-facing JSON.
 *
 * Image parts persisted as `{type:'image', hash}` (no inline `image` data URL)
 * are resolved to `{type:'image', image:<dataUrl>}` via the blob store so the
 * CLI keeps receiving data URLs exactly as today.
 *
 * Missing blobs are degraded to a `[image unavailable]` text placeholder so
 * history loading never throws and the rest of the history still renders.
 */
export async function dbToAgentMessages(
  dbMessages: DBMessage[],
): Promise<(MessagesArray[number] | SkillHistoryEntry)[]> {
  return Promise.all(
    dbMessages.map(async (msg) => {
      if (msg.role === Role.skill) {
        const parsed = JSON.parse(msg.content) as { name?: unknown; content?: unknown };
        return {
          role: Role.skill,
          name: typeof parsed.name === 'string' ? parsed.name : '',
          content: typeof parsed.content === 'string' ? parsed.content : '',
        };
      }
      const parsed = JSON.parse(msg.content);
      if (Array.isArray(parsed.content)) {
        for (const part of parsed.content) {
          if (
            part &&
            typeof part === 'object' &&
            part.type === 'image' &&
            part.hash &&
            !part.image
          ) {
            try {
              part.image = await BlobStore.blobToDataUrl(part.hash);
              // The CLI contract is `{type:'image', image}` only; the blob hash is
              // an internal storage reference and must not cross this boundary.
              delete part.hash;
            } catch {
              // Blob missing or unreadable: degrade gracefully rather than
              // crashing history load or silently dropping the image. Convert to
              // a text placeholder so the CLI renders something and the rest of
              // the history is unaffected.
              part.type = 'text';
              part.text = '[image unavailable]';
              delete part.hash;
            }
          }
        }
      }
      return parsed;
    }),
  );
}
