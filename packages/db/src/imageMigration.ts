import { Database } from 'bun:sqlite';
import { BlobStore, getProjectName, logError } from '@baby-panda/utils';
import { LogType } from '@baby-panda/types';

/**
 * Name of the data migration that converts stored image data URLs into
 * content-addressed blob references. Registered in `migrations.ts` so it is
 * executed once and recorded in `babypanda_migrations`, exactly like the SQL
 * schema migrations.
 */
export const IMAGE_DATA_URLS_TO_BLOBS = '20261219000000_image_data_urls_to_blobs';

/**
 * Converts stored image parts `{type: 'image', image: 'data:...'}` into
 * `{type: 'image', hash: '<sha256>'}` for user-role rows only, writing the
 * bytes to the blob store, and renames the legacy `isToolResult` flag to
 * `isInjected`. Only user messages can carry images or the flag, so
 * non-user rows are skipped at the database level (`WHERE role = 'user'`).
 *
 * Idempotent: parts that already carry a `hash` are skipped, rows whose
 * content is not a JSON user message are skipped, and a part that fails to
 * decode or store is logged and left untouched so the rest of the migration
 * continues instead of crashing startup.
 */
export async function migrateImageDataUrlsToBlobs(client: Database): Promise<void> {
  const rows = client.query(`SELECT id, content FROM message WHERE role = 'user';`).all() as Array<{
    id: string;
    content: string;
  }>;

  const updateMessage = client.query(`UPDATE message SET content = ? WHERE id = ?;`);

  for (const row of rows) {
    let message: unknown;
    try {
      message = JSON.parse(row.content);
    } catch {
      // Plain-text message or otherwise not JSON: nothing to migrate.
      continue;
    }
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      continue;
    }

    const record = message as Record<string, unknown>;
    let changed = false;

    // WP1 renamed the flag; old rows still carry `isToolResult`. Keep the
    // value, just change the key.
    if (record.isToolResult === true) {
      record.isInjected = true;
      delete record.isToolResult;
      changed = true;
    }

    const parts = record.content;
    if (Array.isArray(parts)) {
      for (const part of parts) {
        if (part === null || typeof part !== 'object') continue;
        const imagePart = part as Record<string, unknown>;
        if (imagePart.type !== 'image') continue;
        if (imagePart.hash !== undefined) continue; // already migrated
        const image = imagePart.image;
        if (typeof image !== 'string' || !image.startsWith('data:')) continue;

        let blob: Buffer;
        try {
          blob = BlobStore.dataUrlToBlob(image);
        } catch (error) {
          void logError(
            LogType.db,
            getProjectName(),
            'migrations',
            'failed to decode image data URL, leaving it untouched',
            error,
          );
          continue;
        }

        let hash: string;
        try {
          hash = await BlobStore.store(blob);
        } catch (error) {
          void logError(
            LogType.db,
            getProjectName(),
            'migrations',
            'failed to store image blob, leaving data URL untouched',
            error,
          );
          continue;
        }

        delete imagePart.image;
        imagePart.hash = hash;
        changed = true;
      }
    }

    if (changed) {
      try {
        updateMessage.run(JSON.stringify(record), row.id);
      } catch (error) {
        void logError(
          LogType.db,
          getProjectName(),
          'migrations',
          `failed to write migrated message ${row.id}`,
          error,
        );
      }
    }
  }
}
