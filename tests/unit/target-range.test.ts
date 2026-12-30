import { describe, expect, it } from 'vitest';

import { excludeTrailingDiagrams, readTargetRange } from '../../webview/editing/target-range';
import { markRange, mountRoot, mountSelection, readElement } from './helpers/format-dom';

/**
 * Reads the target range of a selection written with the marks `[` and `]`.
 *
 * @param html The contents of the editor root, with the marks around the selection.
 * @returns The contents of the editor root, with the marks around the target range.
 */
function markTargetRange(html: string): string {
  const root = mountSelection(html);
  const range = readTargetRange(root);
  return range === undefined ? '' : markRange(root, range);
}

/**
 * Leaves the trailing diagrams out of the target range of a selection written with the marks `[` and `]`.
 *
 * @param html The contents of the editor root, with the marks around the selection.
 * @returns The contents of the editor root, with the marks around what is left of the target range.
 */
function markWithoutTrailingDiagrams(html: string): string {
  const root = mountSelection(html);
  const range = readTargetRange(root);
  return range === undefined ? '' : markRange(root, excludeTrailingDiagrams(range, root));
}

describe('target range', () => {
  it('ends with the content before when the selection ends at the start of the next paragraph, item, cell, empty paragraph, code block or format element, past any indentation', () => {
    const results = [
      '<p>[ab</p>\n<p>]cd</p>',
      '<p>[ab</p>\n<p>\n  ]cd</p>',
      '<ul><li>[ab</li>\n<li>]cd</li></ul>',
      '<table><tbody><tr><td>[ab</td><td>]cd</td></tr></tbody></table>',
      '<p>[ab</p>\n<p>]<br></p>',
      '<p>[ab</p>\n<pre><code>]cd</code></pre>',
      '<p>[ab</p>\n<p><strong>]cd</strong></p>',
    ].map(markTargetRange);

    expect(results).toEqual([
      '<p>[ab]</p>\n<p>cd</p>',
      '<p>[ab]</p>\n<p>\n  cd</p>',
      '<ul><li>[ab]</li>\n<li>cd</li></ul>',
      '<table><tbody><tr><td>[ab]</td><td>cd</td></tr></tbody></table>',
      '<p>[ab]</p>\n<p><br></p>',
      '<p>[ab]</p>\n<pre><code>cd</code></pre>',
      '<p>[ab]</p>\n<p><strong>cd</strong></p>',
    ]);
  });

  it('ends with the line before when the selection ends at the start of a line of a bare blockquote', () => {
    const results = [
      '<blockquote>[ab<br>]cd</blockquote>',
      '<blockquote>[ab<br>\n  ]cd</blockquote>',
      '<blockquote>[ab<br><br>]cd</blockquote>',
    ].map(markTargetRange);

    expect(results).toEqual([
      '<blockquote>[ab]<br>cd</blockquote>',
      '<blockquote>[ab]<br>\n  cd</blockquote>',
      '<blockquote>[ab<br>]<br>cd</blockquote>',
    ]);
  });

  it('is the selection itself when the selection ends inside or at the end of a block, after an empty line, or after a line break inside a paragraph or code block', () => {
    const selections = [
      '<p>[ab</p>\n<p>c]d</p>',
      '<p>[ab</p>\n<p>cd]</p>',
      '<p>[ab]</p>\n<p>cd</p>',
      '<p>[ab</p>\n<p><br>]</p>\n<p>cd</p>',
      '<p>[ab</p>\n<pre><code></code>]</pre>\n<p>cd</p>',
      '<p>[ab</p>\n<blockquote><br>]</blockquote>\n<p>cd</p>',
      '<blockquote>[ab<br><br>]</blockquote>\n<p>cd</p>',
      '<p>[ab<br>]cd</p>',
      '<pre><code>[ab\n]cd</code></pre>',
      '<p>ab[]</p>\n<p>cd</p>',
      '<p>ab</p>\n<p>[]cd</p>',
    ];

    expect(selections.map(markTargetRange)).toEqual(selections);
  });

  it('is a caret at the start of the selection when the selection holds no content', () => {
    const results = [
      '<p>ab[</p>\n<p>]cd</p>',
      '<p>ab</p>[\n<p>]cd</p>',
    ].map(markTargetRange);

    expect(results).toEqual([
      '<p>ab[]</p>\n<p>cd</p>',
      '<p>ab</p>[]\n<p>cd</p>',
    ]);
  });

  it('takes in an image, a horizontal rule or a diagram right before the end, and ends before a br that only ends a line', () => {
    const results = [
      '<p>[ab<img></p>\n<p>]cd</p>',
      '<p>[ab</p>\n<hr>\n<p>]cd</p>',
      '<p>[ab</p>\n<pre class="mermaid">graph TD</pre>\n<p>]cd</p>',
      '<p>[ab<br></p>\n<p>]cd</p>',
    ].map(markTargetRange);

    expect(results).toEqual([
      '<p>[ab<img>]</p>\n<p>cd</p>',
      '<p>[ab</p>\n<hr>]\n<p>cd</p>',
      '<p>[ab</p>\n<pre class="mermaid">graph TD]</pre>\n<p>cd</p>',
      '<p>[ab]<br></p>\n<p>cd</p>',
    ]);
  });

  it('takes in an empty line right before the end: a paragraph, the last line of a blockquote, a code block, and a br of its own', () => {
    const results = [
      '<p>[ab</p>\n<p><br></p>\n<p>]cd</p>',
      '<p>[<br></p>\n<p>]cd</p>',
      '<blockquote>[ab<br><br></blockquote>\n<p>]cd</p>',
      '<p>[ab</p>\n<pre><code></code></pre>\n<p>]cd</p>',
      '<p>[ab</p><br><p>]cd</p>',
    ].map(markTargetRange);

    expect(results).toEqual([
      '<p>[ab</p>\n<p><br>]</p>\n<p>cd</p>',
      '<p>[<br>]</p>\n<p>cd</p>',
      '<blockquote>[ab<br><br>]</blockquote>\n<p>cd</p>',
      '<p>[ab</p>\n<pre><code></code>]</pre>\n<p>cd</p>',
      '<p>[ab</p><br>]<p>cd</p>',
    ]);
  });

  it('does not take the body of a comment for content', () => {
    const body = '<comment-body contenteditable="false">x</comment-body>';

    expect(markTargetRange(`<p>[a<comment id="c-a1b2c3d4">b${body}</comment></p>\n<p>]cd</p>`))
      .toBe(`<p>[a<comment id="c-a1b2c3d4">b]${body}</comment></p>\n<p>cd</p>`);
  });

  it('changes neither the tree nor the selection', () => {
    const root = mountSelection('<p>[ab</p>\n<p>]cd</p>');

    readTargetRange(root);

    const range = window.getSelection()?.getRangeAt(0);
    expect([root.innerHTML, range?.toString(), range?.endContainer.parentNode === readElement(root, 'p:last-of-type')])
      .toEqual(['<p>ab</p>\n<p>cd</p>', 'ab\n', true]);
  });

  it('is undefined without a selection', () => {
    const root = mountRoot('<p>ab</p>');
    window.getSelection()?.removeAllRanges();

    expect(readTargetRange(root)).toBeUndefined();
  });
});

describe('leaving the trailing diagrams out of the target range', () => {
  const DIAGRAM = '<pre class="mermaid">graph TD</pre>';

  it('ends with the content before the diagrams the range ends with, also before an empty one and out of the quote or item the text is in', () => {
    const results = [
      `<p>[ab</p>\n${DIAGRAM}\n<p>]cd</p>`,
      `<blockquote><p>[ab</p></blockquote>\n${DIAGRAM}\n${DIAGRAM}\n<p>]cd</p>`,
      '<p>[ab</p>\n<pre class="mermaid"></pre>\n<p>]cd</p>',
      `<ul><li>[ab</li>\n<li>${DIAGRAM}</li>\n<li>]cd</li></ul>`,
      `<blockquote>[ab<br><br></blockquote>\n${DIAGRAM}\n<p>]cd</p>`,
    ].map(markWithoutTrailingDiagrams);

    expect(results).toEqual([
      `<p>[ab]</p>\n${DIAGRAM}\n<p>cd</p>`,
      `<blockquote><p>[ab]</p></blockquote>\n${DIAGRAM}\n${DIAGRAM}\n<p>cd</p>`,
      '<p>[ab]</p>\n<pre class="mermaid"></pre>\n<p>cd</p>',
      `<ul><li>[ab]</li>\n<li>${DIAGRAM}</li>\n<li>cd</li></ul>`,
      `<blockquote>[ab<br><br>]</blockquote>\n${DIAGRAM}\n<p>cd</p>`,
    ]);
  });

  it('keeps a range that ends after other content, that covers a diagram further up, or that starts in the diagram', () => {
    const selections = [
      `<p>[ab</p>\n${DIAGRAM}\n<p>cd]</p>`,
      `<p>[ab</p>\n${DIAGRAM}\n<hr>]\n<p>cd</p>`,
      '<pre class="mermaid">[graph TD]</pre>\n<p>cd</p>',
      `<p>ab[]</p>\n${DIAGRAM}`,
    ];

    expect(selections.map(markWithoutTrailingDiagrams)).toEqual(selections);
  });

  it('is a caret at the start of the range when the range holds nothing but diagrams', () => {
    expect(markWithoutTrailingDiagrams(`[${DIAGRAM}\n<p>]cd</p>`)).toBe(`[]${DIAGRAM}\n<p>cd</p>`);
  });
});
