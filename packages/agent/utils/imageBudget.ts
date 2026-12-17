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
 * The cap is applied to the outgoing request only, never to the history: the
 * oldest images are replaced with a text placeholder pointing at
 * `view_image`, so the model can still fetch them again. Replacing with a
 * text part (rather than deleting the part) also guarantees a message's
 * content array never becomes empty, which endpoints reject.
 *
 * The budget works on the INTERNAL message shape, before the conversion to
 * the provider's `image_url` parts: the internal shape is the one that
 * knows which file an image lives in, and the placeholder has to be able to
 * name it.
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

/** Text that stands in for an image part that fell outside the budget. */
function omittedImagePlaceholder(maxImages: number): string {
  return (
    `[image omitted: this request already carries the maximum of ${maxImages} images. ` +
    'Call view_image again to see it.]'
  );
}

/**
 * Text that stands in for an image part dropped for size. Deliberately kept
 * distinct from the count-cap placeholder above: a byte drop is a different
 * failure with a different remedy.
 */
function omittedImageSizePlaceholder(): string {
  return '[image omitted: this request would exceed the image size budget. Call view_image again to see it.]';
}

/** Number of image parts one message carries (images only ride user messages). */
function imagePartCount(message: MessagesArray[number]): number {
  if (message.role !== Role.user) return 0;
  if (!Array.isArray(message.content)) return 0;
  return message.content.filter((part) => part.type === 'image').length;
}

/**
 * Caps the image parts of a message list at `maxImages`, NVIDIA's per-request
 * image limit for the model.
 *
 * Counts the image parts across the whole list in message order; when the
 * total exceeds the limit, the OLDEST (`count - maxImages`) images are
 * replaced with a text placeholder -- newest images are always kept. The
 * input array and its message objects are never mutated: only messages that
 * actually change are returned as new objects.
 */
function capImagesByCount(messages: MessagesArray, maxImages: number): MessagesArray {
  let total = 0;
  for (const message of messages) {
    total += imagePartCount(message);
  }
  if (total <= maxImages) return messages;

  let toReplace = total - maxImages;
  return messages.map((message) => {
    if (toReplace === 0) return message;
    if (message.role !== Role.user || !Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map((part) => {
      if (toReplace === 0 || part.type !== 'image') return part;
      toReplace -= 1;
      changed = true;
      return { type: 'text' as const, text: omittedImagePlaceholder(maxImages) };
    });
    // New object only for a message that actually lost an image, so
    // untouched messages keep their identity.
    return changed ? { ...message, content } : message;
  });
}

/**
 * Caps the image parts of a message list at `maxImages` and to
 * `maxImageBytes` of base64 data-URL length together, NVIDIA's per-request
 * image limit for the model.
 *
 * Phase 1 keeps the NVIDIA count budget: when the total image parts across
 * the list exceed `maxImages`, the OLDEST images are replaced with a text
 * placeholder -- newest images are always kept. Phase 2 then applies the
 * byte budget to the survivors: the NEWEST images are kept while the running
 * total of their data-URL lengths stays within `maxImageBytes`, and every
 * image older than that boundary is replaced with a distinct size placeholder
 * (an image whose own data URL exceeds the whole budget cannot be sent at
 * all, so it is dropped too, together with everything older than it).
 *
 * The input array and its message objects are never mutated: only messages
 * that actually change are returned as new objects, and unchanged messages
 * keep their identity. A user message's content array never becomes empty.
 */
export function capImagesForRequest(
  messages: MessagesArray,
  maxImages: number,
  maxImageBytes: number = MAX_IMAGE_REQUEST_BYTES,
): MessagesArray {
  const phaseOne = capImagesByCount(messages, maxImages);

  // Index every surviving image part, oldest first.
  const images: { messageIndex: number; partIndex: number; bytes: number }[] = [];
  phaseOne.forEach((message, messageIndex) => {
    if (message.role !== Role.user || !Array.isArray(message.content)) return;
    message.content.forEach((part, partIndex) => {
      if (part.type === 'image') {
        images.push({ messageIndex, partIndex, bytes: part.image.length });
      }
    });
  });

  // Walk from the NEWEST image backwards, keeping while the running total of
  // the kept images' data-URL lengths stays within the budget.
  let running = 0;
  let keepFrom = images.length;
  for (let i = images.length - 1; i >= 0; i--) {
    const entry = images[i]!;
    if (running + entry.bytes <= maxImageBytes) {
      running += entry.bytes;
      keepFrom = i;
    } else {
      // Neither this image nor anything older than it fits: drop both.
      keepFrom = i + 1;
      break;
    }
  }
  if (keepFrom === 0) return phaseOne;

  // Every image older than the boundary, plus the boundary image itself.
  const droppedByMessage = new Map<number, Set<number>>();
  for (let i = 0; i < keepFrom; i++) {
    const entry = images[i]!;
    if (!droppedByMessage.has(entry.messageIndex)) {
      droppedByMessage.set(entry.messageIndex, new Set());
    }
    droppedByMessage.get(entry.messageIndex)!.add(entry.partIndex);
  }

  return phaseOne.map((message, messageIndex) => {
    const dropped = droppedByMessage.get(messageIndex);
    if (dropped === undefined) return message;
    if (message.role !== Role.user || !Array.isArray(message.content)) return message;
    const content = message.content.map((part, partIndex) => {
      if (part.type !== 'image' || !dropped.has(partIndex)) return part;
      return { type: 'text' as const, text: omittedImageSizePlaceholder() };
    });
    return { ...message, content };
  });
}
