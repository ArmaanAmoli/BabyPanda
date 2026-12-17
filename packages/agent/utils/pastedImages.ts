import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { type ImageContentPart, type MultiModalContent, type UserMessage } from '@baby-panda/types';
import { assertImageWithinLimits } from '../tools/viewImage';

/**
 * Written-to-disk images.
 *
 * WHY: a request carries only the images that fit the model's per-request
 * budget. The images that do not fit are NOT lost: they stay in the
 * conversation, and they stay on disk, because every image in a conversation
 * has a file behind it. The text part that takes an image's place in a
 * request names that file, so the model can fetch the image with
 * `view_image` whenever it wants it.
 *
 * The files live in the temp folder, one folder per project and per session:
 * a pasted image is a conversation artifact, not a project file, so it must
 * not show up in the user's git status -- and it must not pile up in the
 * home folder either. The OS owns the temp folder and its cleanup, so a
 * whole session's images go away together. Each file is named after the
 * hash of its content, so the same image pasted twice is stored once.
 */

/**
 * Root of the per-session image tree.
 *
 * `/tmp/.babypanda/<project-name>/<session-id>/` on a typical machine; the
 * temp folder is whatever the OS says it is.
 */
export const IMAGE_ROOT = path.join(os.tmpdir(), '.babypanda');

/** The folder holding the images pasted into one session of one project. */
export function sessionImagesDir(
  projectName: string,
  sessionId: string,
  root: string = IMAGE_ROOT,
): string {
  return path.join(root, projectName, sessionId);
}

/** Splits a base64 data URL into its media type and the bytes it carries. */
function decodeDataUrl(dataUrl: string): { mime: string; bytes: Buffer } {
  const comma = dataUrl.indexOf(',');
  if (comma < 0 || !dataUrl.slice(0, comma).includes(';base64')) {
    throw new Error('not a base64 data URL');
  }
  const mime = /^data:([^;,]+)/.exec(dataUrl.slice(0, comma))?.[1] ?? 'application/octet-stream';
  return { mime, bytes: Buffer.from(dataUrl.slice(comma + 1), 'base64') };
}

/** File extension for a media type. */
function extensionFor(mime: string): string {
  const subtype = mime.split('/')[1] ?? 'png';
  if (subtype === 'jpeg') return 'jpg';
  return subtype.replace(/[^a-z0-9]/gi, '') || 'png';
}

/** Result of writing a user message's images to disk. */
export interface PastedImages {
  /** The message as it enters the conversation, with paths stamped on. */
  message: UserMessage;
  /** One readable line per image that could not be kept. */
  errors: string[];
}

/**
 * Writes every image part of a user message to disk and points the part at
 * the file it was written to.
 *
 * The write is what makes a pasted image reachable: a request carries only
 * the images that fit its budget (see `capImagesForRequest`), and an image
 * that did not fit is only useful to the model if it can be fetched again --
 * which needs a path on disk.
 *
 * The file also goes through the same limits every other image in a request
 * is held to (see `assertImageWithinLimits`): 20 MB of image data, and a
 * data URL that fits the request's byte budget. The pasted bytes are kept as
 * they are -- the data URL that goes into the request body is what the byte
 * budget is measured against.
 *
 * An image that fails those limits is held back -- it does not ride the
 * request -- and the reason is reported to the user. It is not thrown away:
 * a file that was written stays on disk, and the text part that takes the
 * image's place says where it is. The rest of the message (including the
 * other images) is kept.
 */
export async function persistPastedImages(
  message: UserMessage,
  imagesDir: string,
): Promise<PastedImages> {
  if (typeof message.content === 'string') return { message, errors: [] };

  const errors: string[] = [];
  const content: typeof message.content = [];
  for (const part of message.content) {
    if (part.type !== 'image' || part.path) {
      // Not an image, or an image that is already on disk (a `view_image`
      // result, or a message that came back from the database).
      content.push(part);
      continue;
    }
    content.push(await persistImagePart(part, imagesDir, errors));
  }
  return { message: { ...message, content }, errors };
}

/**
 * Writes one image part to disk and returns the part that replaces it: the
 * image with its path when it passed the checks, a text part carrying the
 * reason when it cannot be sent at all.
 *
 * The three failures are told apart on purpose:
 *
 * - a malformed data URL cannot be sent and cannot be written either, so
 *   there is no file behind it; it is held back;
 * - a disk that refuses the write does NOT cost the user their image: it
 *   still goes into this request, it just cannot be fetched back later, so
 *   it goes without a path;
 * - an image past the size limits cannot be sent at all, so it is held back.
 *   Its file was written before the check, so it stays on disk and the
 *   placeholder says so.
 */
async function persistImagePart(
  part: ImageContentPart,
  imagesDir: string,
  errors: string[],
): Promise<MultiModalContent[number]> {
  let mime: string;
  let bytes: Buffer;
  try {
    ({ mime, bytes } = decodeDataUrl(part.image));
  } catch (error) {
    return rejectImage(error, errors);
  }

  let filePath: string;
  try {
    await mkdir(imagesDir, { recursive: true });
    // The name is derived from the content, so re-pasting the same image
    // reuses the same file instead of filling the directory with copies.
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    filePath = path.join(imagesDir, `image-${hash}.${extensionFor(mime)}`);
    await writeFile(filePath, bytes);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    errors.push(
      `could not save the pasted image to disk (${reason}); it cannot be fetched again later`,
    );
    return part;
  }

  try {
    // The same limits every other image in a request is held to. The data
    // URL is kept as pasted: it is what goes into the request body, so it is
    // what the byte budget has to be measured against.
    assertImageWithinLimits(part.image, filePath);
  } catch (error) {
    return rejectImage(error, errors, filePath);
  }
  return { type: 'image', image: part.image, path: filePath };
}

/**
 * Holds an image back: it does not ride the request, and the reason is
 * reported to the user.
 *
 * The wording is the same one the request budget uses (see
 * `capImagesForRequest`): an image that is not sent is not lost, it is
 * stored. When the file was written, the placeholder says where it is.
 */
function rejectImage(error: unknown, errors: string[], path?: string): MultiModalContent[number] {
  const reason = error instanceof Error ? error.message : String(error);
  errors.push(reason);
  // Two different stories: an image that could not be read was never
  // written, so there is no file behind it; an image that was too large WAS
  // written, and the reason already names the file it was checked at.
  const stored =
    path === undefined
      ? ' The image could not be read, so it was not stored.'
      : reason.includes(path)
        ? ''
        : ` The image is stored at ${path}.`;
  return { type: 'text', text: `[image not sent with this request: ${reason}.${stored}]` };
}
