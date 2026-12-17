import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { MAX_IMAGE_REQUEST_BYTES } from '../utils/imageBudget';

/**
 * Cap on the image handed to the model: 20 MB of image data, same as the
 * clipboard paste cap. Base64 data URLs inflate by ~4/3, so a decoded-byte
 * estimate is used after re-encoding too — a small highly-compressible file
 * must not balloon into a bigger payload than a pasted screenshot would.
 */
export const VIEW_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

function estimateDecodedBytes(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor((base64.length * 3) / 4);
}

/**
 * Absolute path of an image file.
 *
 * The request and the tool have to agree on which file an image lives in:
 * the placeholder that replaces an image the request could not carry names
 * this path, and `view_image` reads it back.
 */
export function resolveImagePath(path: string): string {
  return resolve(path);
}

/**
 * The limits every image in a request is held to.
 *
 * `label` names the image in the error message (the file it came from).
 * `maxWireBytes` sizes the guard on the data URL itself: it is what the
 * request body carries, so an image that would exceed it cannot be sent at
 * all and is refused here rather than as an HTTP 400 from the gateway. The
 * default is the per-request image byte budget for the whole request (see
 * `MAX_IMAGE_REQUEST_BYTES`); a single image must not consume more than it.
 *
 * Both the tool and a pasted image go through this, so an image that reaches
 * the conversation by either route is held to the same limits.
 */
export function assertImageWithinLimits(
  dataUrl: string,
  label: string,
  maxWireBytes: number = MAX_IMAGE_REQUEST_BYTES,
): void {
  if (estimateDecodedBytes(dataUrl) > VIEW_IMAGE_MAX_BYTES) {
    throw new Error(`image at ${label} exceeds the 20 MB limit`);
  }
  if (dataUrl.length > maxWireBytes) {
    throw new Error(
      `image at ${label} is too large to send ` +
        `(${dataUrl.length} base64 data URL bytes, ${(dataUrl.length / 1024 / 1024).toFixed(1)} MB; ` +
        `the limit is ${maxWireBytes} bytes, ${(maxWireBytes / 1024 / 1024).toFixed(1)} MB)`,
    );
  }
}

/**
 * Reads an image file and returns it as a data URL, at its original
 * resolution (nothing is rescaled or re-encoded beyond what `Bun.Image`
 * needs to emit a data URL). Paths are resolved against the process cwd.
 *
 * Throws with a readable message when the file is missing, not a regular
 * file, unreadable, over the 20 MB cap, or not decodable as an image — the
 * caller turns that into a failed tool result.
 */
export async function imagePathToURL(
  path: string,
  maxWireBytes: number = MAX_IMAGE_REQUEST_BYTES,
): Promise<string> {
  const resolved = resolveImagePath(path);

  let size: number;
  try {
    const stats = await stat(resolved);
    if (!stats.isFile()) {
      throw new Error('not a regular file');
    }
    size = stats.size;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read image at ${resolved}: ${reason}`);
  }
  if (size === 0) {
    throw new Error(`cannot read image at ${resolved}: file is empty`);
  }
  if (size > VIEW_IMAGE_MAX_BYTES) {
    throw new Error(
      `image at ${resolved} exceeds the 20 MB limit (${(size / 1024 / 1024).toFixed(1)} MB)`,
    );
  }

  let dataUrl: string;
  try {
    dataUrl = await Bun.file(resolved).image().dataurl();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot decode ${resolved} as an image: ${reason}`);
  }
  assertImageWithinLimits(dataUrl, resolved, maxWireBytes);
  return dataUrl;
}
