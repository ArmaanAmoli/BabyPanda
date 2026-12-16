import { Role } from '@baby-panda/types';
import type { ProviderMessagesArray } from '../client';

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
 */

/** Text that stands in for an image part that fell outside the budget. */
function omittedImagePlaceholder(maxImages: number): string {
  return (
    `[image omitted: this request already carries the maximum of ${maxImages} images. ` +
    'Call view_image again to see it.]'
  );
}

/** Number of `image_url` parts one message carries (images only ride user messages). */
function imagePartCount(message: ProviderMessagesArray[number]): number {
  if (message.role !== Role.user) return 0;
  if (!Array.isArray(message.content)) return 0;
  return message.content.filter((part) => part.type === 'image_url').length;
}

/**
 * Caps the `image_url` parts of a provider message list at `maxImages`,
 * NVIDIA's per-request image limit for the model.
 *
 * Counts the image parts across the whole list in message order; when the
 * total exceeds the limit, the OLDEST (`count - maxImages`) images are
 * replaced with a text placeholder -- newest images are always kept. The
 * input array and its message objects are never mutated: only messages that
 * actually change are returned as new objects.
 */
export function capImagesForRequest(
  messages: ProviderMessagesArray,
  maxImages: number,
): ProviderMessagesArray {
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
      if (toReplace === 0 || part.type !== 'image_url') return part;
      toReplace -= 1;
      changed = true;
      return { type: 'text' as const, text: omittedImagePlaceholder(maxImages) };
    });
    // New object only for a message that actually lost an image, so
    // untouched messages keep their identity.
    return changed ? { ...message, content } : message;
  });
}
