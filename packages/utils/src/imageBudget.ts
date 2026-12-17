/**
 * Per-image wire budget.
 *
 * WHY: a request carries every image as a base64 data URL, and base64
 * inflates the image by a third, so the bytes on the wire are a quarter more
 * than the picture itself. NVIDIA's hosted gateway rejects a request body
 * above 26,214,400 bytes (25 MiB), and the agent's own image budget -- the
 * sum of every image in one request -- is 19,660,800 bytes. A single image
 * may therefore not carry more than that budget on its own.
 *
 * The cap lives in the shared package because two ends have to agree on it:
 * the CLI refuses an oversized paste at the clipboard, and the agent refuses
 * the same image when it enters the conversation. While the two disagreed,
 * a paste the CLI happily accepted was held back later without a word.
 */

/** The longest data URL one image may carry: 19,660,800 bytes. */
export const MAX_IMAGE_DATA_URL_BYTES = 19_660_800;

/** The prefix every PNG data URL carries. */
export const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

/** The longest base64 payload whose data URL still fits the cap. */
export const MAX_IMAGE_BASE64_BYTES = MAX_IMAGE_DATA_URL_BYTES - PNG_DATA_URL_PREFIX.length;

/**
 * The image bytes that fit the cap: 14,745,582 bytes.
 *
 * Base64 carries 3 bytes per 4 characters, and the payload always comes in
 * whole groups of 4, so the decoded budget is the base64 budget rounded
 * down to full groups. An image at this size encodes to a data URL of
 * 19,660,798 bytes -- inside the cap, with two bytes to spare.
 */
export const MAX_IMAGE_DECODED_BYTES = Math.floor(MAX_IMAGE_BASE64_BYTES / 4) * 3;
