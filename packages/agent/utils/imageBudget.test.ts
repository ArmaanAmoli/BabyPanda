import { describe, expect, test } from 'bun:test';
import { Role } from '@baby-panda/types';
import type { MessagesArray } from '@baby-panda/types';
import { capImagesForRequest } from './imageBudget';

function imagePart(image: string, path?: string) {
  return path === undefined
    ? { type: 'image' as const, image }
    : { type: 'image' as const, image, path };
}

function textPart(text: string) {
  return { type: 'text' as const, text };
}

/**
 * The exact placeholder an image that is not sent is replaced by. Kept as a
 * copy of the wording in imageBudget.ts on purpose: the text is part of the
 * contract with the model, so it is pinned here rather than derived from the
 * implementation.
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

/** The placeholder for an image a single message could not carry. */
function messagePlaceholder(maxImages: number, path?: string) {
  return storedImage(`the message carries more than the maximum of ${maxImages} images`, path);
}

/** The placeholder for an image the request as a whole could not carry. */
function requestPlaceholder(maxImages: number, path?: string) {
  return storedImage(`the request already carries the maximum of ${maxImages} images`, path);
}

/** The placeholder for an image that did not fit the request's byte budget. */
function sizePlaceholder(path?: string) {
  return storedImage(`it would exceed the request's image size budget`, path);
}

describe('capImagesForRequest', () => {
  test('under the limit returns the input unchanged', () => {
    const messages: MessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.user, content: 'plain text' },
    ];
    expect(capImagesForRequest(messages, 4)).toBe(messages);
  });

  test('exactly at the limit returns the input unchanged', () => {
    const messages: MessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.user, content: [imagePart('img-3'), imagePart('img-4')] },
    ];
    expect(capImagesForRequest(messages, 4)).toBe(messages);
  });

  test('a paste of five images sends the first four and holds the fifth back', () => {
    // The rule the user asked for: the images the user pasted first keep
    // their place, in the order they were pasted, and the newest one is the
    // one that waits.
    const messages: MessagesArray = [
      {
        role: Role.user,
        content: [
          imagePart('paste-1'),
          imagePart('paste-2'),
          imagePart('paste-3'),
          imagePart('paste-4'),
          imagePart('paste-5'),
        ],
      },
    ];
    const capped = capImagesForRequest(messages, 4);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [
        imagePart('paste-1'),
        imagePart('paste-2'),
        imagePart('paste-3'),
        imagePart('paste-4'),
        textPart(messagePlaceholder(4)),
      ],
    });
    // The images the model sees are the first four, in the order they were
    // pasted.
    const sent = (capped[0] as { content: { type: string; image?: string }[] }).content
      .filter((part) => part.type === 'image')
      .map((part) => part.image);
    expect(sent).toEqual(['paste-1', 'paste-2', 'paste-3', 'paste-4']);
  });

  test('a message holds back its newest images, not its oldest', () => {
    const messages: MessagesArray = [
      {
        role: Role.user,
        content: [
          imagePart('img-1'),
          imagePart('img-2'),
          imagePart('img-3'),
          imagePart('img-4'),
          imagePart('img-5'),
        ],
      },
    ];
    const capped = capImagesForRequest(messages, 2);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [
        imagePart('img-1'),
        imagePart('img-2'),
        textPart(messagePlaceholder(2)),
        textPart(messagePlaceholder(2)),
        textPart(messagePlaceholder(2)),
      ],
    });
  });

  test('the request holds back its oldest images, so a freshly fetched one rides', () => {
    // The model fetched the fifth pasted image with view_image, which
    // appends a message at the end of the conversation. The request rule
    // drops the OLDEST images, so the freshly fetched one is the one that
    // survives -- that is what keeps the sequential viewing loop alive.
    const messages: MessagesArray = [
      {
        role: Role.user,
        content: [
          imagePart('paste-1'),
          imagePart('paste-2'),
          imagePart('paste-3'),
          imagePart('paste-4'),
          imagePart('paste-5'),
        ],
      },
      {
        role: Role.assistant,
        content: 'let me look at the last one',
        reasoning_content: '',
        tool_calls: [],
      },
      { role: Role.user, content: [imagePart('fetched-paste-5')] },
    ];
    const capped = capImagesForRequest(messages, 4);
    // The paste keeps its first four; its fifth was held back by the message
    // rule, and its first fell off the request budget.
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [
        textPart(requestPlaceholder(4)),
        imagePart('paste-2'),
        imagePart('paste-3'),
        imagePart('paste-4'),
        textPart(messagePlaceholder(4)),
      ],
    });
    // The freshly fetched image rides the request.
    expect(capped[2]).toEqual({ role: Role.user, content: [imagePart('fetched-paste-5')] });
  });

  test('a message whose only part was an image still ends up with a non-empty content array', () => {
    const messages: MessagesArray = [
      { role: Role.user, content: [imagePart('img-1')] },
      {
        role: Role.user,
        content: [imagePart('img-2'), imagePart('img-3'), imagePart('img-4'), imagePart('img-5')],
      },
    ];
    const capped = capImagesForRequest(messages, 4);
    // The lone image became the placeholder instead of the array being emptied.
    expect(capped[0]).toEqual({ role: Role.user, content: [textPart(requestPlaceholder(4))] });
    for (const message of capped) {
      if (message.role === Role.user && Array.isArray(message.content)) {
        expect(message.content.length).toBeGreaterThan(0);
      }
    }
  });

  test('the input array and its messages are not mutated', () => {
    const messages: MessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.assistant, content: 'answer', reasoning_content: '', tool_calls: [] },
    ];
    const snapshot = structuredClone(messages);
    const capped = capImagesForRequest(messages, 1);
    expect(messages).toEqual(snapshot);
    // The cap still applied to the returned copy: 2 images against a budget
    // of 1 holds the newest of the message back.
    expect(capped).not.toBe(messages);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [imagePart('img-1'), textPart(messagePlaceholder(1))],
    });
    expect(capped[1]).toBe(messages[1]);
  });

  test('non-user messages pass through untouched even when the cap applies', () => {
    const messages: MessagesArray = [
      { role: Role.system, content: 'sys' },
      {
        role: Role.user,
        content: [imagePart('img-1'), imagePart('img-2'), imagePart('img-3'), imagePart('img-4')],
      },
      { role: Role.assistant, content: 'answer', reasoning_content: '', tool_calls: [] },
      { role: Role.tool, content: 'result', tool_call_id: 'call-1' },
      { role: Role.user, content: [imagePart('img-5')] },
    ];
    // 5 images against a budget of 4: the request holds back its oldest.
    const capped = capImagesForRequest(messages, 4);
    expect(capped[0]).toBe(messages[0]);
    expect(capped[2]).toBe(messages[2]);
    expect(capped[3]).toBe(messages[3]);
    expect(capped[1]).toEqual({
      role: Role.user,
      content: [
        textPart(requestPlaceholder(4)),
        imagePart('img-2'),
        imagePart('img-3'),
        imagePart('img-4'),
      ],
    });
    expect(capped[4]).toBe(messages[4]);
  });
});

describe('the placeholder names the file the image can be fetched from', () => {
  test('an image the request could not carry is replaced by a placeholder that names it', () => {
    const file = '/home/u/.babypanda/projects/p/assets/image-abc123.png';
    const messages: MessagesArray = [
      { role: Role.user, content: [imagePart('img-1', file)] },
      { role: Role.user, content: [imagePart('img-2', '/tmp/other.png')] },
    ];
    const capped = capImagesForRequest(messages, 1);
    // The oldest image does not ride the request, and its placeholder tells
    // the model which file to fetch to see it.
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [textPart(requestPlaceholder(1, file))],
    });
    expect((capped[0] as { content: { text: string }[] }).content[0]!.text).toContain(file);
    expect((capped[0] as { content: { text: string }[] }).content[0]!.text).toContain(
      'Call view_image',
    );
    // The kept image keeps its own path.
    expect(capped[1]).toEqual({
      role: Role.user,
      content: [imagePart('img-2', '/tmp/other.png')],
    });
  });

  test('an image without a path gets a placeholder that says there is no file', () => {
    const messages: MessagesArray = [
      { role: Role.user, content: [imagePart('img-1')] },
      { role: Role.user, content: [imagePart('img-2')] },
    ];
    const capped = capImagesForRequest(messages, 1);
    const text = (capped[0] as { content: { text: string }[] }).content[0]!.text;
    expect(text).toBe(requestPlaceholder(1));
    // No file behind it, so the model must not go looking for one.
    expect(text).toContain('no stored file');
    expect(text).not.toContain('Call view_image');
  });

  test('the byte cap names the file too', () => {
    const file = '/tmp/big.png';
    const messages: MessagesArray = [
      { role: Role.user, content: [imagePart('x'.repeat(100), file)] },
    ];
    const capped = capImagesForRequest(messages, 4, 50);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [textPart(sizePlaceholder(file))],
    });
  });

  test('the placeholder says the image is stored, never that it is gone', () => {
    const messages: MessagesArray = [
      { role: Role.user, content: [imagePart('img-1', '/tmp/a.png')] },
      { role: Role.user, content: [imagePart('img-2', '/tmp/b.png')] },
    ];
    const capped = capImagesForRequest(messages, 1);
    const text = (capped[0] as { content: { text: string }[] }).content[0]!.text;
    expect(text).toContain('not sent with this request');
    expect(text).toContain('stored at /tmp/a.png');
    expect(text).not.toContain('omitted');
    expect(text).not.toContain('deleted');
    expect(text).not.toContain('dropped');
  });
});

describe('capImagesForRequest byte cap', () => {
  test('under the budget returns the input unchanged (identity)', () => {
    const messages: MessagesArray = [
      { role: Role.user, content: [imagePart('img-1-aaa'), imagePart('img-2-bbb')] },
      { role: Role.user, content: 'plain text' },
    ];
    expect(capImagesForRequest(messages, 4, 1000)).toBe(messages);
  });

  test('exactly at the budget returns the input unchanged', () => {
    // Two images whose data URL lengths total exactly the budget.
    const messages: MessagesArray = [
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
    const messages: MessagesArray = [
      { role: Role.user, content: [imagePart(oldest), imagePart(middle), imagePart(newest)] },
    ];
    const capped = capImagesForRequest(messages, 4, 80);
    expect(capped[0]).not.toBe(messages[0]);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [textPart(sizePlaceholder()), imagePart(middle), imagePart(newest)],
    });
    // The surviving data URLs stay within the budget and are the newest ones.
    const kept = (capped[0] as { content: { type: string; image?: string }[] }).content.filter(
      (part) => part.type === 'image',
    );
    expect(kept.map((part) => part.image!)).toEqual([middle, newest]);
    expect(kept.reduce((total, part) => total + part.image!.length, 0)).toBe(
      middle.length + newest.length,
    );
  });

  test('a single image larger than the whole budget is replaced', () => {
    const messages: MessagesArray = [{ role: Role.user, content: [imagePart('x'.repeat(100))] }];
    const capped = capImagesForRequest(messages, 4, 50);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [textPart(sizePlaceholder())],
    });
    expect((capped[0] as { content: unknown[] }).content.length).toBeGreaterThan(0);
  });

  test('the message cap holds back the newest, the byte cap the ones that do not fit', () => {
    // 3 images against a count budget of 2: the message holds back its
    // newest image. The two survivors then exceed the byte budget, so the
    // older of them is held back by the byte rule while the newer one rides.
    const messages: MessagesArray = [
      {
        role: Role.user,
        content: [
          imagePart('oldest-' + 'o'.repeat(53)), // 60 bytes
          imagePart('middle-' + 'm'.repeat(23)), // 30 bytes
          imagePart('newest-' + 'n'.repeat(32)), // 39 bytes
        ],
      },
    ];
    const capped = capImagesForRequest(messages, 2, 50);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [
        textPart(sizePlaceholder()), // the byte budget does not fit the oldest
        imagePart('middle-' + 'm'.repeat(23)),
        textPart(messagePlaceholder(2)), // the message holds back its newest
      ],
    });
    // The two placeholders are distinct texts.
    expect(sizePlaceholder()).not.toBe(messagePlaceholder(2));
  });

  test('the input is not mutated and unchanged messages keep their identity', () => {
    const keptImage = imagePart('x'.repeat(40));
    const messages: MessagesArray = [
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
    const messages: MessagesArray = [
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
    const messages: MessagesArray = [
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
});
