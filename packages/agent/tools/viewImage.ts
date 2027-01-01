import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';

/**
 * Per-image budget: 19,660,800 encoded (base64) bytes of data URL, the same
 * ~18.75 MiB per-image ceiling the context window enforces across all of its
 * active images. The decoded equivalent is 14,745,582 bytes — the encoded
 * budget rounded down to whole base64 groups of 4, then decoded at 3 bytes
 * per 4 characters.
 */
export const VIEW_IMAGE_MAX_DATA_URL_BYTES = 19_660_800;
export const VIEW_IMAGE_MAX_DECODED_BYTES = 14_745_582;

function estimateDecodedBytes(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor((base64.length * 3) / 4);
}

/**
 * Reads an image file and returns it as a data URL, at its original
 * resolution (nothing is rescaled or re-encoded beyond what `Bun.Image`
 * needs to emit a data URL). Paths are resolved against the process cwd.
 *
 * Throws with a readable message when the file is missing, not a regular
 * file, unreadable, over the per-image cap, or not decodable as an image —
 * the caller turns that into a failed tool result.
 */
export async function imagePathToURL(path: string): Promise<string> {
  const resolved = resolve(path);

  let size: number;
  try {
    const stats = await stat(resolved);
    if (!stats.isFile()) {
      throw new Error('not a regular file');
    }
    size = stats.size;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read image at ${resolved}: ${reason}`, {cause: error});
  }
  if (size === 0) {
    throw new Error(`cannot read image at ${resolved}: file is empty`);
  }
  if (size > VIEW_IMAGE_MAX_DECODED_BYTES) {
    throw new Error(
      `image at ${resolved} exceeds the per-image cap (` +
        `${(size / 1024 / 1024).toFixed(1)} MB; max ${VIEW_IMAGE_MAX_DECODED_BYTES / 1024 / 1024} MB decoded)`,
    );
  }

  let dataUrl: string;
  try {
    dataUrl = await Bun.file(resolved).image().dataurl();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot decode ${resolved} as an image: ${reason}`, {cause: error});
  }
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  if (base64.length > VIEW_IMAGE_MAX_DATA_URL_BYTES) {
    throw new Error(`image at ${resolved} exceeds the per-image data URL cap`);
  }
  if (estimateDecodedBytes(dataUrl) > VIEW_IMAGE_MAX_DECODED_BYTES) {
    throw new Error(`image at ${resolved} exceeds the per-image cap after re-encoding`);
  }
  return dataUrl;
}
