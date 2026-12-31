import { describe, expect, it } from 'vitest';

import {
  findAnnotatedTextEnd,
  findCommentAt,
  findCommentById,
  findCommentsInRange,
  isAtCommentEnd,
  isAtCommentStart,
  isCommentInTree,
  isInAnnotatedText,
  readCommentEntries,
} from '../../webview/editing/comment-read';
import { createRange, markRange, mountRoot, readChildText, readElement } from './helpers/format-dom';

describe('Finding the comment that contains a position', () => {
  it('returns the comment from a position inside its annotated text', () => {
    const root = mountRoot('<p>a<comment id="c">bc</comment></p>');
    const comment = readElement(root, 'comment');

    expect(findCommentAt(readChildText(comment, 0), root, 'innermost')).toBe(comment);
  });

  it('returns the comment from a position whose container is the comment itself', () => {
    const root = mountRoot('<p>a<comment id="c">bc</comment></p>');
    const comment = readElement(root, 'comment');

    expect(findCommentAt(comment, root, 'innermost')).toBe(comment);
  });

  it('does not return the comment from a position inside its body', () => {
    const root = mountRoot('<p><comment id="c">ab<comment-body>x</comment-body></comment></p>');

    expect(findCommentAt(readChildText(readElement(root, 'comment-body'), 0), root, 'innermost')).toBeUndefined();
  });

  it('returns the inner comment when asking for the innermost at a position in the inner annotated text', () => {
    const root = mountRoot('<p><comment id="o">a<comment id="i">b</comment>c</comment></p>');
    const inner = readElement(root, '#i');

    expect(findCommentAt(readChildText(inner, 0), root, 'innermost')).toBe(inner);
  });

  it('returns the outer comment when asking for the outermost at a position in the inner annotated text', () => {
    const root = mountRoot('<p><comment id="o">a<comment id="i">b</comment>c</comment></p>');

    expect(findCommentAt(readChildText(readElement(root, '#i'), 0), root, 'outermost')).toBe(readElement(root, '#o'));
  });

  it('does not return a comment containing the paragraph when the paragraph is passed as the boundary', () => {
    const root = mountRoot('<comment id="c"><p>ab</p></comment>');
    const paragraph = readElement(root, 'p');

    expect(findCommentAt(readChildText(paragraph, 0), paragraph, 'outermost')).toBeUndefined();
  });
});

describe('Checking whether a position is inside the annotated text', () => {
  it('a position in the parent just after the comment is outside the annotated text', () => {
    const root = mountRoot('<p>a<comment id="c">b</comment>c</p>');

    // The boundary just after the comment has the parent paragraph as its container.
    expect(isInAnnotatedText(readElement(root, 'p'), readElement(root, 'comment'))).toBe(false);
  });
});

describe('Finding the end of the annotated text from an entry', () => {
  /**
   * Finds the end of the annotated text from a node.
   *
   * @param html The contents of the editor root.
   * @param readNode Returns the node to start from.
   * @returns The contents of the editor root with the mark `[]` at the end, or `undefined` when there is none.
   */
  function markAnnotatedTextEnd(html: string, readNode: (root: Element) => Node): string | undefined {
    const root = mountRoot(html);
    const end = findAnnotatedTextEnd(readNode(root), root);
    return end === undefined
      ? undefined
      : markRange(root, createRange(end.container, end.offset, end.container, end.offset));
  }

  it('returns the end of the annotated text from the body, from a reply itself, and from the whitespace between and after the entries', () => {
    const entries = '<comment-body>x</comment-body>\n<comment-reply>y</comment-reply>\n';
    const nodes: ((root: Element) => Node)[] = [
      (root) => readChildText(readElement(root, 'comment-body'), 0),
      (root) => readElement(root, 'comment-reply'),
      (root) => readChildText(readElement(root, 'comment'), 2),
      (root) => readChildText(readElement(root, 'comment'), 4),
    ];

    const found = nodes.map((readNode) => markAnnotatedTextEnd(`<p><comment id="c">ab${entries}</comment></p>`, readNode));

    expect(found).toEqual(nodes.map(() => `<p><comment id="c">ab[]${entries}</comment></p>`));
  });

  it('comes before a line break and indentation at the end of the annotated text, and after a space or a br there', () => {
    const found = ['ab\n  ', '<b>ab</b>\n', 'ab ', '<b>ab</b> ', 'ab<br>', ''].map((annotated) => markAnnotatedTextEnd(
      `<p><comment id="c">${annotated}<comment-body>x</comment-body></comment></p>`,
      (root) => readChildText(readElement(root, 'comment-body'), 0),
    ));

    expect(found).toEqual(['ab[]\n  ', '<b>ab</b>[]\n', 'ab []', '<b>ab</b> []', 'ab<br>[]', '[]'].map(
      (annotated) => `<p><comment id="c">${annotated}<comment-body>x</comment-body></comment></p>`,
    ));
  });

  it('returns nothing from the annotated text, from the whitespace before the first entry, and from text written after an entry', () => {
    const html = '<p><comment id="c">ab<b>c</b>\n<comment-body>x</comment-body>de</comment></p>';

    const found = [0, 2, 4].map((index) => (
      markAnnotatedTextEnd(html, (root) => readChildText(readElement(root, 'comment'), index))
    ));

    expect(found).toEqual([undefined, undefined, undefined]);
  });

  it('returns the end of the outer annotated text from the annotated text of a comment written inside its body', () => {
    const inner = '<comment id="i">x</comment>';

    expect(markAnnotatedTextEnd(
      `<p><comment id="o">ab<comment-body>${inner}</comment-body></comment></p>`,
      (root) => readChildText(readElement(root, '#i'), 0),
    )).toBe(`<p><comment id="o">ab[]<comment-body>${inner}</comment-body></comment></p>`);
  });
});

describe('Reading entries', () => {
  it('for a handwritten comment ordered reply, body, reply, returns the three in document order without the elements inside entries', () => {
    const root = mountRoot(
      '<p><comment id="c">a'
      + '<comment-reply data-n="1">r<comment-body data-n="x">nested</comment-body></comment-reply>'
      + '<comment-body data-n="2">b</comment-body>'
      + '<comment-reply data-n="3">r</comment-reply>'
      + '</comment></p>',
    );

    const entries = readCommentEntries(readElement(root, 'comment'));

    expect(entries.map((entry) => entry.getAttribute('data-n'))).toEqual(['1', '2', '3']);
  });
});

describe('Checking comment edges', () => {
  it('is at the start before the first character of the annotated text and not after it', () => {
    const root = mountRoot('<p>x<comment id="c">ab</comment></p>');
    const comment = readElement(root, 'comment');
    const text = readChildText(comment, 0);

    expect([
      isAtCommentStart(comment, { container: text, offset: 0 }),
      isAtCommentStart(comment, { container: text, offset: 1 }),
    ]).toEqual([true, false]);
  });

  it('is at the end after the last character of the annotated text, even with entries after it', () => {
    const root = mountRoot('<p><comment id="c">ab<comment-body>x</comment-body></comment>y</p>');
    const comment = readElement(root, 'comment');

    expect(isAtCommentEnd(comment, { container: readChildText(comment, 0), offset: 2 })).toBe(true);
  });

  it('is at both the start and the end in a comment whose annotated text has no visible content', () => {
    const root = mountRoot('<p>a<comment id="c"><comment-body>x</comment-body></comment>b</p>');
    const comment = readElement(root, 'comment');
    const position = { container: comment, offset: 0 };

    expect([isAtCommentStart(comment, position), isAtCommentEnd(comment, position)]).toEqual([true, true]);
  });
});

describe('Finding by ID', () => {
  it('returns the comment in a tree with exactly one comment of that ID', () => {
    const root = mountRoot('<p><comment id="c-1">a</comment><comment id="c-2">b</comment></p>');

    expect(findCommentById(root, 'c-2')).toBe(readElement(root, '#c-2'));
  });

  it('returns nothing in a tree with two comments of the same ID', () => {
    const root = mountRoot('<p><comment id="c-1">a</comment><comment id="c-1">b</comment></p>');

    expect(findCommentById(root, 'c-1')).toBeUndefined();
  });
});

describe('Comments that overlap a range', () => {
  it('returns empty for a range whose end only touches the point just before the comment', () => {
    const root = mountRoot('<p>ab<comment id="c">cd</comment></p>');
    const text = readChildText(readElement(root, 'p'), 0);

    expect(findCommentsInRange(root, createRange(text, 0, text, 2))).toEqual([]);
  });

  it('returns the comment for a range overlapping one character of its annotated text', () => {
    const root = mountRoot('<p>ab<comment id="c">cd</comment></p>');
    const comment = readElement(root, 'comment');

    const found = findCommentsInRange(
      root,
      createRange(readChildText(readElement(root, 'p'), 0), 1, readChildText(comment, 0), 1),
    );

    expect(found).toEqual([comment]);
  });
});

describe('Checking whether a comment is in the tree', () => {
  it('is false for a comment removed from the tree', () => {
    const root = mountRoot('<p><comment id="c">a</comment></p>');
    const comment = readElement(root, 'comment');

    comment.remove();

    expect(isCommentInTree(root, comment)).toBe(false);
  });
});
