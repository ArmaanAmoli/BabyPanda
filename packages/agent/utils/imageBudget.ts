import { Role } from '@baby-panda/types';
import type { MessagesArray } from '@baby-panda/types';
import { MAX_IMAGE_DATA_URL_BYTES } from '@baby-panda/utils';

/**
 * Per-request image budget.
 *
 * WHY: NVIDIA rejects a request that carries more image parts than its
 * per-request limit with HTTP 422 "input rejected by content safety
 * screening" -- a misleading message that is really a limit violation, not
 * moderation. History legitimately accumulates images (every `view_image`
 * call appends one), so a long session eventually crosses the limit and
 * every following turn fails with that confusing 422.
 *
 * NOTHING IS DELETED HERE. A request carries the images that fit; every
 * other image stays in the conversation AND on disk, because every image in
 * a conversation has a file behind it. The text part that takes an image's
 * place says so and names the file, so the model can fetch the image with
 * `view_image` whenever it wants it. A fetched image is the newest one, so
 * it rides the next request in place of an older one.
 *
 * The byte budget below is the same family of failure: NVIDIA's hosted
 * gateway rejects a request body above 25 MiB with HTTP 400.
 */

/**
 * Maximum number of bytes the base64 data URLs of a single request may carry.
 *
 * WHY: NVIDIA's hosted gateway rejects a request body above 26,214,400 bytes
 * (25 MiB) with HTTP 400 ("Please make sure your payload is below 26214400
 * bytes in size..."). That 25 MiB figure is community-observed, not published
 * in NVIDIA's API reference, so this constant is deliberately conservative:
 * it is 3/4 of the ceiling (19,660,800 bytes), leaving the remaining 1/4
 * (~6.5 MB) for the model name, the tools array, the system prompt, text
 * messages and JSON framing. It is the single place to tighten or loosen the
 * budget.
 *
 * The budget is measured in the BYTES OF THE BASE64 DATA-URL STRINGS that
 * actually go into the request body; base64 is ASCII, so string length ==
 * byte length.
 *
 * The figure is the same one the CLI checks a paste against (see
 * `@baby-panda/utils`): the request's image budget and the per-image cap
 * are one number, so a single image may not carry more than the whole
 * request's image budget and the two ends of the paste path cannot drift
 * apart.
 */
export const MAX_IMAGE_REQUEST_BYTES = MAX_IMAGE_DATA_URL_BYTES;

/** Why an image did not ride the request. */
type Deferred = 'message' | 'request' | 'bytes';

/**
 * The text that takes an image's place in a request that cannot carry it.
 *
 * The wording matters as much as the behavior. The image is not lost, it is
 * stored, and the placeholder says where it is and how to get it. A
 * placeholder that reads like a deletion teaches the model to give up on an
 * image it can still see.
 *
 * An image with no path has no file behind it: it was pasted before this
 * agent started saving pasted images, or its file could not be written. The
 * placeholder says so, so the model does not hunt for a file that is not
 * there.
 */
function storedImage(reason: string, path?: string): string {
  if (!path) {
    return (
      `[image not sent with this request: ${reason}. ` +
      'This image has no stored file (it was pasted before this agent saved ' +
      'pasted images, or its file could not be written), so it cannot be fetched again.]'
    );
  }
  return (
    `[image not sent with this request: ${reason}. ` +
    `The image is stored at ${path}. Call view_image with that path to see it.]`
  );
}

/**
 * Caps the images a single request carries.
 *
 * Two limits apply, and they cut from opposite ends on purpose:
 *
 * - a MESSAGE carries at most `maxImages` images, and the ones that do not
 *   fit are its NEWEST: a paste of five images sends the first four, in the
 *   order they were pasted, and holds the fifth back for later;
 * - the REQUEST carries at most `maxImages` images as well, and the ones
 *   that do not fit are its OLDEST: the conversation has moved past them,
 *   and a freshly fetched image -- the newest one -- always gets in.
 *
 * The byte budget is the request's own rule: the newest images whose data
 * URLs fit are the ones that ride along.
 *
 * An image that does not fit is replaced by a text part, never deleted: a
 * message's content array must not become empty, and the placeholder tells
 * the model which file to fetch to see the image.
 *
 * The input array and its message objects are never mutated: only messages
 * that actually lose an image are returned as new objects, and untouched
 * messages keep their identity.
 */
export function capImagesForRequest(
  messages: MessagesArray,
  maxImages: number,
  maxImageBytes: number = MAX_IMAGE_REQUEST_BYTES,
): MessagesArray {
  // Every image part of the request, oldest first.
  const images: { bytes: number; path?: string; messageRank: number }[] = [];
  messages.forEach((message) => {
    if (message.role !== Role.user || !Array.isArray(message.content)) return;
    let messageRank = 0;
    for (const part of message.content) {
      if (part.type !== 'image') continue;
      images.push({ bytes: part.image.length, path: part.path, messageRank });
      messageRank += 1;
    }
  });

  // Why each image is held back, keyed by its position in `images`.
  const deferred = new Map<number, Deferred>();
  const carried: number[] = [];
  images.forEach((image, index) => {
    // A message holds at most `maxImages` images; the ones past that are its
    // newest, so the images the user pasted first keep their place and their
    // order in front of the model.
    if (image.messageRank >= maxImages) {
      deferred.set(index, 'message');
      return;
    }
    carried.push(index);
  });

  // The request holds at most `maxImages` images as well; the ones past that
  // are its oldest, so an image the model has just fetched (the newest one)
  // always gets in.
  const requestOverflow = Math.max(0, carried.length - maxImages);
  for (let i = 0; i < requestOverflow; i++) {
    deferred.set(carried[i]!, 'request');
  }

  // The byte budget: the newest images whose data URLs fit stay.
  let running = 0;
  let byteOverflow = 0;
  for (let i = carried.length - 1; i >= requestOverflow; i--) {
    const image = images[carried[i]!]!;
    if (running + image.bytes <= maxImageBytes) {
      running += image.bytes;
    } else {
      // This image does not fit, and neither does anything older than it.
      byteOverflow = i - requestOverflow + 1;
      break;
    }
  }
  for (let i = requestOverflow; i < requestOverflow + byteOverflow; i++) {
    deferred.set(carried[i]!, 'bytes');
  }

  if (deferred.size === 0) return messages;

  let rank = 0;
  return messages.map((message) => {
    if (message.role !== Role.user || !Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map((part) => {
      if (part.type !== 'image') return part;
      const why = deferred.get(rank++);
      if (why === undefined) return part;
      changed = true;
      const reason =
        why === 'message'
          ? `the message carries more than the maximum of ${maxImages} images`
          : why === 'request'
            ? `the request already carries the maximum of ${maxImages} images`
            : `it would exceed the request's image size budget`;
      return { type: 'text' as const, text: storedImage(reason, part.path) };
    });
    // A new object only for a message that actually lost an image, so
    // untouched messages keep their identity.
    return changed ? { ...message, content } : message;
  });
}
