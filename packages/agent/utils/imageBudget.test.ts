import { describe, expect, test } from 'bun:test';
import { Role } from '@baby-panda/types';
import type { ProviderMessagesArray } from '../client';
import { capImagesForRequest } from './imageBudget';

function imagePart(url: string) {
  return { type: 'image_url' as const, image_url: { url } };
}

function textPart(text: string) {
  return { type: 'text' as const, text };
}

/** The exact placeholder the cap substitutes for an image part. */
function placeholder(maxImages: number) {
  return (
    `[image omitted: this request already carries the maximum of ${maxImages} images. ` +
    'Call view_image again to see it.]'
  );
}

describe('capImagesForRequest', () => {
  test('under the limit returns the input unchanged', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.user, content: 'plain text' },
    ];
    expect(capImagesForRequest(messages, 4)).toBe(messages);
  });

  test('exactly at the limit returns the input unchanged', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.user, content: [imagePart('img-3'), imagePart('img-4')] },
    ];
    expect(capImagesForRequest(messages, 4)).toBe(messages);
  });

  test('over the limit replaces the oldest images with the placeholder and keeps the newest', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.user, content: [imagePart('img-3'), imagePart('img-4'), imagePart('img-5')] },
    ];
    // 5 images against a budget of 4: only the oldest one is replaced.
    const capped = capImagesForRequest(messages, 4);
    expect(capped).toEqual([
      { role: Role.user, content: [textPart(placeholder(4)), imagePart('img-2')] },
      { role: Role.user, content: [imagePart('img-3'), imagePart('img-4'), imagePart('img-5')] },
    ]);
    // The newest four are intact, in order.
    const imageUrls = capped.flatMap((message) =>
      message.role === Role.user && Array.isArray(message.content)
        ? message.content.flatMap((part) => (part.type === 'image_url' ? [part.image_url.url] : []))
        : [],
    );
    expect(imageUrls).toEqual(['img-2', 'img-3', 'img-4', 'img-5']);
    // A message that lost nothing keeps its identity.
    expect(capped[1]).toBe(messages[1]);
  });

  test('a message whose only part was an image still ends up with a non-empty content array', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1')] },
      {
        role: Role.user,
        content: [imagePart('img-2'), imagePart('img-3'), imagePart('img-4'), imagePart('img-5')],
      },
    ];
    const capped = capImagesForRequest(messages, 4);
    // The lone image became the placeholder instead of the array being emptied.
    expect(capped[0]).toEqual({ role: Role.user, content: [textPart(placeholder(4))] });
    for (const message of capped) {
      if (message.role === Role.user && Array.isArray(message.content)) {
        expect(message.content.length).toBeGreaterThan(0);
      }
    }
  });

  test('the input array and its messages are not mutated', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.assistant, content: 'answer', reasoning_content: '', tool_calls: [] },
    ];
    const snapshot = structuredClone(messages);
    const capped = capImagesForRequest(messages, 1);
    expect(messages).toEqual(snapshot);
    // The cap still applied to the returned copy: 2 images against a budget
    // of 1 replaces only the oldest one.
    expect(capped).not.toBe(messages);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [textPart(placeholder(1)), imagePart('img-2')],
    });
  });

  test('non-user messages pass through untouched even when the cap applies', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.system, content: 'sys' },
      {
        role: Role.user,
        content: [imagePart('img-1'), imagePart('img-2'), imagePart('img-3'), imagePart('img-4')],
      },
      { role: Role.assistant, content: 'answer', reasoning_content: '', tool_calls: [] },
      { role: Role.tool, content: 'result', tool_call_id: 'call-1' },
      { role: Role.user, content: [imagePart('img-5')] },
    ];
    // 5 images against a budget of 4: the oldest (img-1) is replaced.
    const capped = capImagesForRequest(messages, 4);
    expect(capped[0]).toBe(messages[0]);
    expect(capped[2]).toBe(messages[2]);
    expect(capped[3]).toBe(messages[3]);
    expect(capped[1]).toEqual({
      role: Role.user,
      content: [
        textPart(placeholder(4)),
        imagePart('img-2'),
        imagePart('img-3'),
        imagePart('img-4'),
      ],
    });
    expect(capped[4]).toBe(messages[4]);
  });
});

/** Distinct placeholder the byte cap substitutes for an image part. */
function sizePlaceholder(): string {
  return '[image omitted: this request would exceed the image size budget. Call view_image again to see it.]';
}

describe('capImagesForRequest byte cap', () => {
  test('under the budget returns the input unchanged (identity)', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1-aaa'), imagePart('img-2-bbb')] },
      { role: Role.user, content: 'plain text' },
    ];
    expect(capImagesForRequest(messages, 4, 1000)).toBe(messages);
  });

  test('exactly at the budget returns the input unchanged', () => {
    // Two images whose data URL lengths total exactly the budget.
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('x'.repeat(50)), imagePart('y'.repeat(50))] },
    ];
    expect(capImagesForRequest(messages, 4, 100)).toBe(messages);
  });

  test('over the budget keeps the NEWEST images that fit and replaces older ones', () => {
    // Sizes chosen so the newest image fits alone, the two most recent fit
    // together, and the oldest does not.
    const oldest = 'o'.repeat(60);
    const middle = 'm'.repeat(30);
    const newest = 'n'.repeat(50);
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart(oldest), imagePart(middle), imagePart(newest)] },
    ];
    const capped = capImagesForRequest(messages, 4, 80);
    expect(capped[0]).not.toBe(messages[0]);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [textPart(sizePlaceholder()), imagePart(middle), imagePart(newest)],
    });
    // The surviving data URLs stay within the budget and are the newest ones.
    const kept = (
      capped[0] as { content: { type: string; image_url?: { url: string } }[] }
    ).content.filter((part) => part.type === 'image_url');
    expect(kept.map((part) => part.image_url!.url)).toEqual([middle, newest]);
    expect(kept.reduce((total, part) => total + part.image_url!.url.length, 0)).toBe(
      middle.length + newest.length,
    );
  });

  test('a single image larger than the whole budget is replaced', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('x'.repeat(100))] },
    ];
    const capped = capImagesForRequest(messages, 4, 50);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [textPart(sizePlaceholder())],
    });
    expect((capped[0] as { content: unknown[] }).content.length).toBeGreaterThan(0);
  });

  test('the count cap runs first, then the byte cap applies to the survivors', () => {
    // 3 images against a count budget of 2: the oldest image becomes the count
    // placeholder first. The two survivors then exceed the byte budget, so the
    // middle image is replaced with the SIZE placeholder while the newest stays.
    const messages: ProviderMessagesArray = [
      {
        role: Role.user,
        content: [
          imagePart('oldest-' + 'o'.repeat(112)), // 119 bytes
          imagePart('middle-' + 'm'.repeat(52)), // 59 bytes
          imagePart('newest-' + 'n'.repeat(42)), // 49 bytes
        ],
      },
    ];
    const capped = capImagesForRequest(messages, 2, 100);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [
        textPart(placeholder(2)), // count placeholder for the oldest image
        textPart(sizePlaceholder()), // byte placeholder for the one that does not fit
        imagePart('newest-' + 'n'.repeat(42)),
      ],
    });
    // The two placeholders are distinct texts.
    expect(sizePlaceholder()).not.toBe(placeholder(2));
  });

  test('the input is not mutated and unchanged messages keep their identity', () => {
    const keptImage = imagePart('x'.repeat(40));
    const messages: ProviderMessagesArray = [
      { role: Role.system, content: 'sys' },
      { role: Role.user, content: [imagePart('old-' + 'o'.repeat(76))] }, // 80 bytes
      { role: Role.user, content: [keptImage] }, // 40 bytes, newest
    ];
    const snapshot = structuredClone(messages);
    const capped = capImagesForRequest(messages, 4, 50);
    expect(messages).toEqual(snapshot);
    // The system message passes through untouched, and so does the message with
    // the newest (still-fitting) image.
    expect(capped[0]).toBe(messages[0]);
    expect(capped[2]).toBe(messages[2]);
    // The message with the dropped image becomes a new object.
    expect(capped[1]).not.toBe(messages[1]);
    expect(capped[1]).toEqual({
      role: Role.user,
      content: [textPart(sizePlaceholder())],
    });
  });

  test('every user message content array stays non-empty', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('x'.repeat(100))] },
      { role: Role.user, content: [imagePart('y'.repeat(10))] },
    ];
    const capped = capImagesForRequest(messages, 4, 50);
    for (const message of capped) {
      if (message.role === Role.user && Array.isArray(message.content)) {
        expect(message.content.length).toBeGreaterThan(0);
      }
    }
    // The sole-image message holds the placeholder text, not an empty array.
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [textPart(sizePlaceholder())],
    });
  });

  test('an image whose data URL alone exceeds the budget is dropped even if it is the only one', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('data:image/png;base64,' + 'A'.repeat(300))] },
    ];
    const capped = capImagesForRequest(messages, 4, 200);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [textPart(sizePlaceholder())],
    });
    // The input was not mutated.
    expect(messages[0]).toEqual({
      role: Role.user,
      content: [imagePart('data:image/png;base64,' + 'A'.repeat(300))],
    });
  });

  test('the count placeholder text is untouched by the byte placeholder', () => {
    // Budget small enough to drop the newest/oldest image while the count cap
    // is satisfied, so only the size placeholder appears — and it differs from
    // the count placeholder the first phase substitutes.
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('x'.repeat(60))] },
    ];
    const capped = capImagesForRequest(messages, 4, 50);
    const content = (capped[0] as { content: { type: string; text?: string }[] }).content;
    expect(content).toEqual([{ type: 'text', text: sizePlaceholder() }]);
    expect(content[0]!.text).not.toBe(placeholder(4));
    expect(content[0]!.text!).toContain('image size budget');
    expect(content[0]!.text!).not.toContain('maximum of');
  });
});
