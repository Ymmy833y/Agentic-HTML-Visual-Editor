import { describe, expect, it } from 'vitest';

import { readSelectionRange } from '../../webview/editing/caret';
import { readLineAt } from '../../webview/editing/caret-line';
import { markRange, mountSelection } from './helpers/format-dom';

/**
 * Reads the caret line and writes it as marks.
 *
 * @param html The contents of the editor root, with `[]` at the caret.
 * @returns The contents of the editor root, with `[` at the start of the line and `]` at its end. `undefined` when there is no line.
 */
function markLine(html: string): string | undefined {
  const root = mountSelection(html);
  const caret = readSelectionRange(root);
  if (caret === undefined) {
    throw new Error('caret not found');
  }
  const line = readLineAt(root, { container: caret.startContainer, offset: caret.startOffset });
  return line === undefined ? undefined : markRange(root, line);
}

describe('Reading the caret line', () => {
  it('starts after the last break before the caret, in or out of a format, and ends at the end of the run or before a nested list', () => {
    expect([
      markLine('<p>ab[]cd</p>'),
      markLine('<p>ab<br>cd<br>ef[]</p>'),
      markLine('<p><strong>ab<br>cd[]</strong>ef</p>'),
      markLine('<ul><li>ab<br>cd[]<ul><li>ef</li></ul></li></ul>'),
    ]).toEqual([
      '<p>[abcd]</p>',
      '<p>ab<br>cd<br>[ef]</p>',
      '<p><strong>ab<br>[cd</strong>ef]</p>',
      '<ul><li>ab<br>[cd]<ul><li>ef</li></ul></li></ul>',
    ]);
  });

  it('is not ended by an HTML comment, an old element such as font, or a break inside an entry', () => {
    expect([
      markLine('<p>ab<!--x-->cd[]</p>'),
      markLine('<p><font color="red">ab</font>cd[]</p>'),
      markLine('<p><comment id="c">ab<comment-body>n<br>o</comment-body></comment>cd[]</p>'),
    ]).toEqual([
      '<p>[ab<!--x-->cd]</p>',
      '<p>[<font color="red">ab</font>cd]</p>',
      '<p>[<comment id="c">ab<comment-body>n<br>o</comment-body></comment>cd]</p>',
    ]);
  });

  it('is not read inside pre, where line breaks in the text separate the lines', () => {
    expect(markLine('<pre><code>ab\ncd[]</code></pre>')).toBeUndefined();
  });
});
