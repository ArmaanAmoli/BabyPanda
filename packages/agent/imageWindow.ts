import { Role } from '@baby-panda/types';
import type { MessagesArray, UserMessage, ImageContentPart } from '@baby-panda/types';
import { Models, ProvidersEnum } from '@agent/config/models';
import { BlobStore } from '@baby-panda/utils';

/**
 * The agent-side state the image window reads and mutates. The agent owns the
 * message list and the sequence maps (it populates them when messages are
 * loaded or persisted); the window only reads them and rewrites image parts.
 */
export interface ImageWindowHost {
  messages: MessagesArray;
  model: string;
  provider: ProvidersEnum;
  messageSequence: Map<object, number>;
  sequenceToMessage: Map<number, MessagesArray[number]>;
}

/**
 * The image half of the context window: which images are active, their data
 * URLs, and the selection/displacement rules that keep them within the active
 * model's caps. The agent owns the message list and the sequence maps; this
 * window reads them through the host and rewrites image parts in place.
 */
export class ImageWindow {
  /** Active images in the context window, oldest first. */
  private entries: Array<{ hash: string; sequence: number }> = [];
  /** Data URL of every active image, hash -> data URL, materialized in memory. */
  private readonly dataUrls = new Map<string, string>();

  constructor(private readonly host: ImageWindowHost) {}

  /** The active window, oldest first. Read-only view for tests and the agent. */
  get active(): ReadonlyArray<{ hash: string; sequence: number }> {
    return this.entries;
  }

  /**
   * Total encoded bytes of all active images' data URLs, materializing any
   * that are not yet in memory from the blob store.
   */
  private async activeEncodedBytes(): Promise<number> {
    let total = 0;
    for (const entry of this.entries) {
      let dataUrl = this.dataUrls.get(entry.hash);
      if (!dataUrl) {
        dataUrl = await BlobStore.blobToDataUrl(entry.hash);
        this.dataUrls.set(entry.hash, dataUrl);
      }
      total += encodedBytes(dataUrl);
    }
    return total;
  }

  /**
   * Materialize data URLs for every active image and write them back onto
   * the carrying message parts, so the next provider request can send them.
   */
  private async materialize(): Promise<void> {
    for (const entry of this.entries) {
      let dataUrl = this.dataUrls.get(entry.hash);
      if (!dataUrl) {
        dataUrl = await BlobStore.blobToDataUrl(entry.hash);
        this.dataUrls.set(entry.hash, dataUrl);
      }
      const message = this.host.sequenceToMessage.get(entry.sequence);
      if (message?.role === Role.user && typeof message.content === 'object') {
        const part = message.content.find(
          (part): part is ImageContentPart => part.type === 'image' && part.hash === entry.hash,
        );
        if (part) part.image = dataUrl;
      }
    }
  }

  /**
   * Prune the oldest active images until all active data URLs fit the byte
   * cap. Returns the pruned entries (oldest first).
   */
  private async pruneToByteCap(): Promise<Array<{ hash: string; sequence: number }>> {
    const pruned: Array<{ hash: string; sequence: number }> = [];
    while (this.entries.length > 0) {
      if ((await this.activeEncodedBytes()) <= MAX_IMAGE_REQUEST_BYTES) break;
      const entry = this.entries.shift()!;
      this.dataUrls.delete(entry.hash);
      pruned.push(entry);
    }
    return pruned;
  }

  /**
   * Selection (batch-priority): admit a new batch of images into the window.
   *
   * The batch fills the window in paste order up to maxImages, evicting the
   * oldest existing images as needed. Then the byte cap prunes oldest-first.
   * Displaced old images become "omitted" placeholders; batch images that
   * never became active become "also pasted" placeholders.
   */
  public async admit(
    batch: Array<{ hash: string; sequence: number; dataUrl: string }>,
  ): Promise<void> {
    if (batch.length === 0) return;
    // The same image pasted twice in one batch is one image: keep the first
    // occurrence so byte accounting and displacement stay correct.
    const seen = new Set<string>();
    const uniqueBatch = batch.filter((item) => {
      if (seen.has(item.hash)) return false;
      seen.add(item.hash);
      return true;
    });
    const maxImages = Models[this.host.provider].models[this.host.model]?.maxImages ?? 4;
    for (const item of uniqueBatch) this.dataUrls.set(item.hash, item.dataUrl);

    const incoming = uniqueBatch.slice(0, maxImages);
    // keepCount can never exceed the number of images already in the window;
    // slice with a negative end index would silently drop the wrong entries.
    const keepCount = Math.min(this.entries.length, Math.max(0, maxImages - incoming.length));
    const displacedOld = this.entries.slice(0, this.entries.length - keepCount);
    const kept = this.entries.slice(this.entries.length - keepCount);
    this.entries = [...kept, ...incoming];

    const pruned = await this.pruneToByteCap();
    const batchHashes = new Set(uniqueBatch.map((item) => item.hash));
    const omitted = [
      ...displacedOld,
      ...pruned.filter((entry) => !batchHashes.has(entry.hash)),
    ].map((entry) => ({ ...entry, kind: 'omitted' as const }));
    const admittedHashes = new Set(this.entries.map((entry) => entry.hash));
    const alsoPasted = uniqueBatch.filter((item) => !admittedHashes.has(item.hash));

    await this.applyDisplacements([
      ...omitted,
      ...alsoPasted.map((item) => ({ ...item, kind: 'alsoPasted' as const })),
    ]);
  }

  /**
   * Remove displaced image parts from their messages and splice a placeholder
   * user message immediately after each carrying message. Displacements are
   * applied from highest message index down so earlier splices are undisturbed.
   */
  private async applyDisplacements(
    displaced: Array<{ hash: string; sequence: number; kind: 'omitted' | 'alsoPasted' }>,
  ): Promise<void> {
    const byIndex = new Map<number, Array<{ hash: string; kind: 'omitted' | 'alsoPasted' }>>();
    for (const entry of displaced) {
      const message = this.host.sequenceToMessage.get(entry.sequence);
      if (!message) continue;
      const index = this.host.messages.indexOf(message);
      if (index === -1) continue;
      const group = byIndex.get(index) ?? [];
      group.push(entry);
      byIndex.set(index, group);
    }
    for (const index of [...byIndex.keys()].sort((a, b) => b - a)) {
      const group = byIndex.get(index)!;
      const message = this.host.messages[index];
      if (!message || message.role !== Role.user || typeof message.content !== 'object') continue;
      const hashes = new Set(group.map((entry) => entry.hash));
      message.content = message.content.filter(
        (part) => !(part.type === 'image' && part.hash != null && hashes.has(part.hash)),
      );
      if (message.content.length === 0) {
        message.content = [{ type: 'text', text: '' }];
      }
      this.host.messages.splice(
        index + 1,
        0,
        ...group.map((entry) => placeholderMessage(entry.kind, entry.hash)),
      );
    }
  }

  /**
   * Rebuild the images array from the loaded messages and re-materialize or
   * displace images to fit the active model's caps. Runs only at context
   * rebuilds (session resume, compaction, model switch), not on
   * every loop iteration.
   */
  public async verify(): Promise<void> {
    const maxImages = Models[this.host.provider].models[this.host.model]?.maxImages ?? 4;
    const rebuilt: Array<{ hash: string; sequence: number }> = [];
    for (const message of this.host.messages) {
      if (message.role !== Role.user || typeof message.content !== 'object') continue;
      const sequence = this.host.messageSequence.get(message);
      if (sequence === undefined) continue;
      for (const part of message.content) {
        if (part.type === 'image' && typeof part.hash === 'string') {
          rebuilt.push({ hash: part.hash, sequence });
        }
      }
    }
    const displacedCount = Math.max(0, rebuilt.length - maxImages);
    const displaced = rebuilt.slice(0, displacedCount);
    const active = rebuilt.slice(displacedCount);
    this.entries = active;
    await this.materialize();
    const pruned = await this.pruneToByteCap();
    await this.applyDisplacements(
      [...displaced, ...pruned].map((entry) => ({ ...entry, kind: 'omitted' as const })),
    );
  }
}

/** Encoded (base64) bytes of a data URL, excluding the `data:...;` prefix. */
function encodedBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  return comma === -1 ? dataUrl.length : dataUrl.length - comma - 1;
}

/**
 * Placeholder injected in place of a displaced image. One per removed image
 * part, placed immediately after the message that carried it. Ephemeral: not
 * persisted to the DB, regenerated on every context rebuild.
 */
function placeholderMessage(kind: 'omitted' | 'alsoPasted', hash: string): UserMessage {
  const storePath = `~/.babypanda/.local/blob-store/${hash}`;
  const text =
    kind === 'omitted'
      ? `[Image omitted from context. You can read it from ${storePath} — use the view_image tool to view it.]`
      : `[These images were also pasted but could not fit in the context window. Use the view_image tool to view them: ${storePath}]`;
  return { role: Role.user, isInjected: true, content: [{ type: 'text', text }] };
}

/** All active images' data URLs must total <= this many encoded bytes (~18.75 MiB). */
const MAX_IMAGE_REQUEST_BYTES = 19_660_800;
