import { describe, expect, it } from 'vitest';

import {
  countCharacters,
  findCountedNode,
  findCountedPosition,
  toSelectionPoint,
} from '../../webview/editing/character-count';
import type { CountRule } from '../../webview/editing/character-count';
import { createRoot, readChildText, readElement } from './helpers/format-dom';

// The rule a recorded selection of a block operation uses.
const SKIP_WHITESPACE: CountRule = { skipsHiddenWhitespace: true, skipsCommentText: false };

// The rule used inside a blockquote whose lines become blocks.
const SKIP_COMMENT_TEXT: CountRule = { skipsHiddenWhitespace: false, skipsCommentText: true };

// A comment annotation whose body holds a br and whose reply holds a text.
const COMMENT = '<comment id="c-a1b2c3d4">b<comment-body contenteditable="false">x<br>y</comment-body>'
  + '<comment-reply contenteditable="false">z</comment-reply></comment>';

/**
 * Counts every character inside an element.
 *
 * @param element The element.
 * @param rule Which nodes the count leaves out.
 * @param skipped The `br` elements left out of the count.
 * @returns The number of characters.
 */
function countAll(element: Element, rule: CountRule, skipped?: ReadonlySet<Element>): number {
  return countCharacters(
    element,
    { node: element, offset: 0 },
    { node: element, offset: element.childNodes.length },
    rule,
    skipped,
  );
}

describe('counting the characters between two boundary points', () => {
  it('counts the length of each text and one character for each br', () => {
    const root = createRoot('<p>ab<br>cd</p>');

    expect(countAll(root, SKIP_WHITESPACE)).toBe(5);
  });

  it('counts an image as one character', () => {
    const root = createRoot('<p>ab<img>cd</p>');

    expect(countAll(root, SKIP_WHITESPACE)).toBe(5);
  });

  it('counts the code of an empty code block as one character, the same as the br of an empty paragraph, but not an empty code beside a text', () => {
    const blocks = ['<pre><code></code></pre>', '<p><br></p>', '<p>ab<code></code></p>'];

    expect(blocks.map((block) => countAll(createRoot(block), SKIP_WHITESPACE))).toEqual([1, 1, 2]);
  });

  it('counts the code of an empty code block only once the end point is past it, not while the end point is inside it', () => {
    const root = createRoot('<pre><code></code></pre>');
    const pre = readElement(root, 'pre');
    const code = readElement(root, 'code');
    const start = { node: root, offset: 0 };

    expect([
      countCharacters(root, start, { node: pre, offset: 0 }, SKIP_WHITESPACE),
      countCharacters(root, start, { node: code, offset: 0 }, SKIP_WHITESPACE),
      countCharacters(root, start, { node: pre, offset: 1 }, SKIP_WHITESPACE),
    ]).toEqual([0, 0, 1]);
  });

  it('counts an empty block that holds no br as one character, the same as the br of an empty paragraph, whatever whitespace is in it', () => {
    const blocks = ['<p></p>', '<h2>\n  </h2>', '<p> <br> </p>', '<ul><li></li></ul>', '<pre></pre>', '<pre> </pre>'];

    expect(blocks.map((block) => countAll(createRoot(block), SKIP_WHITESPACE))).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('counts an empty block only once the end point is past it, not while the end point is inside it', () => {
    const root = createRoot('<p>ab</p><p>\n</p>');
    const empty = readElement(root, 'p:last-of-type');
    const start = { node: root, offset: 0 };

    expect([
      countCharacters(root, start, { node: empty, offset: 0 }, SKIP_WHITESPACE),
      countCharacters(root, start, { node: empty, offset: 1 }, SKIP_WHITESPACE),
      countCharacters(root, start, { node: root, offset: 2 }, SKIP_WHITESPACE),
    ]).toEqual([2, 2, 3]);
  });

  it('counts the whitespace in an empty line of a blockquote when the rule does not leave it out', () => {
    const root = createRoot('<blockquote> <br> </blockquote>');

    expect(countAll(readElement(root, 'blockquote'), SKIP_COMMENT_TEXT)).toBe(3);
  });

  it('leaves out whitespace-only text between blocks only when the rule says so', () => {
    const root = createRoot('<p>ab</p>\n<p>cd</p>');

    expect([countAll(root, SKIP_WHITESPACE), countAll(root, SKIP_COMMENT_TEXT)]).toEqual([4, 5]);
  });

  it('leaves out the text and br inside the body and replies of a comment only when the rule skips comment text', () => {
    const root = createRoot(`<p>a${COMMENT}c</p>`);

    expect([countAll(root, SKIP_WHITESPACE), countAll(root, SKIP_COMMENT_TEXT)]).toEqual([7, 3]);
  });

  it('counts only the part of a text between two boundary points inside it', () => {
    const root = createRoot('<p>abcdef</p>');
    const text = readChildText(readElement(root, 'p'), 0);

    expect(countCharacters(root, { node: text, offset: 1 }, { node: text, offset: 4 }, SKIP_WHITESPACE)).toBe(3);
  });

  it('counts a br right after the start point and not one right after the end point', () => {
    const root = createRoot('<p>ab<br>cd</p>');
    const paragraph = readElement(root, 'p');

    expect([
      countCharacters(root, { node: paragraph, offset: 1 }, { node: paragraph, offset: 2 }, SKIP_WHITESPACE),
      countCharacters(root, { node: paragraph, offset: 0 }, { node: paragraph, offset: 1 }, SKIP_WHITESPACE),
    ]).toEqual([1, 2]);
  });

  it('leaves out the br it is given', () => {
    const root = createRoot('<blockquote>ab<br></blockquote>');
    const quote = readElement(root, 'blockquote');
    const given = new Set([readElement(quote, 'br')]);

    expect([countAll(quote, SKIP_COMMENT_TEXT), countAll(quote, SKIP_COMMENT_TEXT, given)]).toEqual([3, 2]);
  });

  it('leaves out each of the br elements it is given, and no other', () => {
    const root = createRoot('<p>ab<br></p>\n<p>cd<br></p>\n<p>ef<br></p>');
    const given = new Set([readElement(root, 'p:nth-of-type(1) br'), readElement(root, 'p:nth-of-type(3) br')]);

    expect([countAll(root, SKIP_WHITESPACE), countAll(root, SKIP_WHITESPACE, given)]).toEqual([9, 7]);
  });
});

describe('finding the position a character count points at', () => {
  it('takes the start of the next text for a start and the end of the previous text for an end at a seam', () => {
    const root = createRoot('<p>ab<strong>cd</strong></p>');
    const before = readChildText(readElement(root, 'p'), 0);
    const after = readChildText(readElement(root, 'strong'), 0);

    const start = findCountedPosition(root, 2, 'start', SKIP_WHITESPACE);
    const end = findCountedPosition(root, 2, 'end', SKIP_WHITESPACE);

    expect([start?.node === after, start?.offset, end?.node === before, end?.offset]).toEqual([true, 0, true, 2]);
  });

  it('points just before a br for a start and just after it for an end, within its parent', () => {
    const root = createRoot('<p>ab<br>cd</p>');
    const paragraph = readElement(root, 'p');

    const start = findCountedPosition(root, 2, 'start', SKIP_WHITESPACE);
    const end = findCountedPosition(root, 3, 'end', SKIP_WHITESPACE);

    expect([start?.node === paragraph, start?.offset, end?.node === paragraph, end?.offset])
      .toEqual([true, 1, true, 2]);
  });

  it('points just before an image for a start and just after it for an end, within its parent', () => {
    const root = createRoot('<p>ab<img></p>\n<p>cd</p>');
    const paragraph = readElement(root, 'p');

    const start = findCountedPosition(root, 2, 'start', SKIP_WHITESPACE);
    const end = findCountedPosition(root, 3, 'end', SKIP_WHITESPACE);

    expect([start?.node === paragraph, start?.offset, end?.node === paragraph, end?.offset])
      .toEqual([true, 1, true, 2]);
  });

  it('points just before the code of an empty code block for a start and just after it for an end, within the pre', () => {
    const root = createRoot('<pre><code></code></pre>');
    const pre = readElement(root, 'pre');

    const start = findCountedPosition(root, 0, 'start', SKIP_WHITESPACE);
    const end = findCountedPosition(root, 1, 'end', SKIP_WHITESPACE);

    expect([start?.node === pre, start?.offset, end?.node === pre, end?.offset]).toEqual([true, 0, true, 1]);
  });

  it('points inside an empty block that holds no br, at its start for a start and at its end for an end', () => {
    const root = createRoot('<p>\n</p>');
    const paragraph = readElement(root, 'p');

    const start = findCountedPosition(root, 0, 'start', SKIP_WHITESPACE);
    const end = findCountedPosition(root, 1, 'end', SKIP_WHITESPACE);

    expect([start?.node === paragraph, start?.offset, end?.node === paragraph, end?.offset])
      .toEqual([true, 0, true, 1]);
  });

  it('points at the end of the last counted node when the count runs past it', () => {
    const root = createRoot('<p>ab</p>');
    const text = readChildText(readElement(root, 'p'), 0);

    const end = findCountedPosition(root, 5, 'end', SKIP_WHITESPACE);

    expect([end?.node === text, end?.offset]).toEqual([true, 2]);
  });

  it('returns undefined when the element holds nothing to count', () => {
    const root = createRoot('');

    expect(findCountedPosition(root, 0, 'start', SKIP_WHITESPACE)).toBeUndefined();
  });

  it('points at the text after a comment rather than inside its body when the rule skips comment text', () => {
    const root = createRoot(`<p>a${COMMENT}c</p>`);
    const after = readChildText(readElement(root, 'p'), 2);

    const start = findCountedPosition(root, 2, 'start', SKIP_COMMENT_TEXT);

    expect([start?.node === after, start?.offset]).toEqual([true, 0]);
  });

  it('points at the end of the annotated text for a count that ends in the body or a reply of a comment, or in the whitespace after one', () => {
    const root = createRoot(
      '<p>a<comment id="c-a1b2c3d4">b\n<comment-body>x</comment-body>\n<comment-reply>y</comment-reply>\n</comment></p>',
    );
    const annotated = readChildText(readElement(root, 'comment'), 0);

    // The end of the body, of the whitespace after it, of the reply and of the whitespace after that.
    const counted = [4, 5, 6, 7].map((count) => findCountedPosition(root, count, 'end', SKIP_WHITESPACE));

    expect(counted.map((point) => [point?.node === annotated, point?.offset])).toEqual(counted.map(() => [true, 1]));
  });
});

describe('holding a position by the node a count points at', () => {
  it('points at the same place after the node moved to another parent, for a text, a br and an empty block', () => {
    const root = createRoot('<p>ab<br>cd</p><p></p>');
    const held = [
      findCountedNode(root, 1, 'start', SKIP_WHITESPACE),
      findCountedNode(root, 3, 'end', SKIP_WHITESPACE),
      findCountedNode(root, 5, 'start', SKIP_WHITESPACE),
    ];
    const paragraph = readElement(root, 'p');
    const text = readChildText(paragraph, 0);
    const empty = readElement(root, 'p:last-of-type');

    const quote = document.createElement('blockquote');
    quote.append('ef', empty, ...paragraph.childNodes);
    root.replaceChildren(quote);

    const points = held.map((position) => (position === undefined ? undefined : toSelectionPoint(position, root)));
    expect(points.map((point) => [[text, quote, empty].indexOf(point?.node as Element), point?.offset]))
      .toEqual([[0, 1], [1, 4], [2, 0]]);
  });

  it('passes over the br elements that were left out of the count', () => {
    const root = createRoot('<p>ab<br></p><p>cd</p>');
    const skipped = new Set([readElement(root, 'br')]);

    const positions = [
      findCountedNode(root, 2, 'start', SKIP_WHITESPACE, skipped),
      findCountedNode(root, 3, 'end', SKIP_WHITESPACE, skipped),
    ];

    const next = readChildText(readElement(root, 'p:last-of-type'), 0);
    expect(positions.map((position) => [position?.node === next, position?.offset])).toEqual([[true, 0], [true, 1]]);
  });
});
