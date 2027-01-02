import { describe, expect, it } from 'vitest';

import { readSelectionRange } from '../../webview/editing/caret';
import {
  ensureTargetBlock,
  prepareTargetBlock,
  wrapBareRun,
} from '../../webview/editing/target-block';
import {
  createRange,
  markRange,
  mountRoot,
  mountSelection,
  readChildText,
  readElement,
  select,
} from './helpers/format-dom';

/**
 * Creates an element representing an editor root.
 *
 * @param html The editor root contents.
 * @returns An editor root with the supplied contents.
 */
function createRoot(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

/**
 * Creates a range collapsed at a position in a node.
 *
 * @param container The node in which to place the range.
 * @param offset The position within the node.
 * @returns The collapsed range.
 */
function createCollapsedRange(container: Node, offset: number): Range {
  const range = document.createRange();
  range.setStart(container, offset);
  range.collapse(true);
  return range;
}

const TABLE_HTML = '<table><tbody><tr><td>a</td></tr></tbody></table>';

/**
 * Selects a range and ensures a target block from the selection, the way a command does.
 *
 * @param root The editor root placed in the document.
 * @param range The range to select.
 * @returns The contents of the editor root, with the marks `[` and `]` around the selection that is left.
 */
function ensureFromSelection(root: HTMLElement, range: Range): string {
  select(range);
  ensureTargetBlock(root, readSelectionRange(root));
  const left = readSelectionRange(root);
  return left === undefined ? root.innerHTML : markRange(root, left);
}

/**
 * Deletes the selected contents and writes what is left.
 *
 * @param html The contents of the editor root, with the marks `[` and `]` around the selection.
 * @param pureDelete Whether the delete is all the operation does, as it is for Delete, Backspace and a cut.
 * @returns The contents of the editor root after the delete, with `[]` at the caret.
 */
function deleteSelected(html: string, pureDelete = true): string {
  const root = mountSelection(html);
  // The range of the selection itself would move the caret with it, even if the caret were never placed.
  const range = readSelectionRange(root)?.cloneRange();
  if (range === undefined) {
    throw new Error('selection not found');
  }
  prepareTargetBlock(root, range, undefined, pureDelete);
  return markRange(root, readSelectionRange(root) ?? range);
}

describe('bare run wrapping', () => {
  it('leaves a table in place and wraps only following bare text in a paragraph with one line break', () => {
    const root = createRoot(`${TABLE_HTML}para`);
    const bare = root.childNodes[1];

    wrapBareRun(bare, root);

    expect(root.innerHTML).toBe(`${TABLE_HTML}\n<p>para</p>`);
  });

  it('moves adjacent inline elements into the same paragraph as existing nodes', () => {
    const root = createRoot('a<strong>b</strong>');
    const bare = root.childNodes[0];
    const strong = root.childNodes[1];

    const paragraph = wrapBareRun(bare, root);

    expect([...paragraph.childNodes]).toEqual([bare, strong]);
  });

  it('wraps the run directly inside the cell, by reference, in a paragraph preceded by one line break when the cell is passed as the parent', () => {
    const root = createRoot(TABLE_HTML);
    const cell = root.querySelector('td');
    if (cell === null) {
      throw new Error('Cell not found');
    }
    const text = cell.childNodes[0];

    const paragraph = wrapBareRun(text, cell);

    expect([cell.innerHTML, paragraph.firstChild === text]).toEqual(['\n<p>a</p>', true]);
  });
});

describe('elements that belong in a bare run', () => {
  it('wraps a bare run directly inside the editor root that includes b, i and u in one paragraph when ensuring a target', () => {
    const root = createRoot('a<b>b</b>c<i>d</i>e<u>f</u>g');

    ensureTargetBlock(root, createCollapsedRange(root.childNodes[0], 0));

    expect(root.innerHTML).toBe('\n<p>a<b>b</b>c<i>d</i>e<u>f</u>g</p>');
  });
});

describe('target block acquisition', () => {
  it('does not ensure a block or change the tree without a range', () => {
    const root = createRoot('a');

    const target = ensureTargetBlock(root, undefined);

    expect(target).toBeUndefined();
    expect(root.innerHTML).toBe('a');
  });

  it('returns the cell without wrapping bare text inside it', () => {
    const root = createRoot(TABLE_HTML);
    const cell = root.querySelector('td');
    if (cell === null) {
      throw new Error('Cell not found');
    }

    const target = ensureTargetBlock(root, createCollapsedRange(cell.childNodes[0], 0));

    expect(target).toBe(cell);
    expect(cell.innerHTML).toBe('a');
  });
});

describe('target acquisition and range deletion', () => {
  it('deletes a spanning range and returns the merged paragraph', () => {
    const root = createRoot('\n<p>abc</p>\n<p>def</p>');
    const [first, second] = [...root.querySelectorAll('p')];
    const range = document.createRange();
    range.setStart(first.childNodes[0], 1);
    range.setEnd(second.childNodes[0], 2);

    const target = prepareTargetBlock(root, range);

    expect(target).toBe(first);
    expect(root.innerHTML).toBe('\n<p>af</p>');
  });

  it('returns the caret block without changing the tree for a collapsed range', () => {
    const root = createRoot('\n<p>abc</p>');
    const paragraph = root.querySelectorAll('p')[0];

    const target = prepareTargetBlock(root, createCollapsedRange(paragraph.childNodes[0], 1));

    expect(target).toBe(paragraph);
    expect(root.innerHTML).toBe('\n<p>abc</p>');
  });

  it('gives the same result as before, with no guard, for a call that passes no editing hooks', () => {
    const root = createRoot('\n<p>abc</p>\n<details open=""><summary>st</summary>\n<p>def</p></details>');
    const paragraph = root.querySelectorAll('p')[0];
    const body = root.querySelectorAll('details > p')[0];
    const range = document.createRange();
    range.setStart(paragraph.childNodes[0], 1);
    range.setEnd(body.childNodes[0], 2);

    prepareTargetBlock(root, range);

    expect(root.querySelectorAll('summary').length).toBe(0);
  });

  it('calls a guard exactly once before deleting the range even when the editing hooks hold only one guard', () => {
    const html = '\n<p>abc</p>\n<details open=""><summary>st</summary>\n<p>def</p></details>';
    const root = createRoot(html);
    const paragraph = root.querySelectorAll('p')[0];
    const body = root.querySelectorAll('details > p')[0];
    const range = document.createRange();
    range.setStart(paragraph.childNodes[0], 1);
    range.setEnd(body.childNodes[0], 2);
    // Capture the content at the time of the call. If it were called after deleting, the captured content would differ from the original.
    const seen: string[] = [];

    prepareTargetBlock(root, range, {
      rangeDeleteGuards: [
        (_range, given) => {
          seen.push(given.innerHTML);
          return [];
        },
      ],
      compositionStartHooks: [],
      compositionEndHooks: [],
      splitPreprocessors: [],
    });

    expect(seen).toEqual([html]);
  });

  it('calls both registered guards once each before deleting, and passes both keeps to the range delete', () => {
    const html = '\n<p>ab</p>\n<table><tbody><tr><td>cd</td></tr><tr><td>ef</td></tr><tr><td>gh</td></tr></tbody></table>';
    const root = createRoot(html);
    const paragraph = root.querySelectorAll('p')[0];
    const [first, , last] = [...root.querySelectorAll('td')];
    const middleRow = root.querySelectorAll('tr')[1];
    const range = document.createRange();
    range.setStart(paragraph.childNodes[0], 1);
    range.setEnd(last.childNodes[0], 1);
    // Capture whether the tree is still unchanged at the time of the call.
    const seen: string[] = [];

    prepareTargetBlock(root, range, {
      rangeDeleteGuards: [
        (_range, given) => {
          seen.push(`first:${String(given.innerHTML === html)}`);
          return { emptiedElements: [first], keptNodes: [] };
        },
        (_range, given) => {
          seen.push(`second:${String(given.innerHTML === html)}`);
          return { emptiedElements: [], keptNodes: [middleRow] };
        },
      ],
      compositionStartHooks: [],
      compositionEndHooks: [],
      splitPreprocessors: [],
    });

    expect([seen, first.outerHTML, middleRow.outerHTML])
      .toEqual([['first:true', 'second:true'], '<td><br></td>', '<tr><td>ef</td></tr>']);
  });

  it('keeps what both guards return even when a guard returning a list of elements is combined with one returning a range delete keep', () => {
    const root = createRoot(
      '\n<p>ab</p>\n<details open=""><summary>st</summary>\n<p>de</p></details>'
      + '\n<details><summary>uv</summary>\n<p>wx</p></details>\n<p>yz</p>',
    );
    const paragraphs = [...root.querySelectorAll(':scope > p')];
    const [openTitle] = [...root.querySelectorAll('summary')];
    const closedSection = root.querySelectorAll('details:not([open])')[0];
    const range = document.createRange();
    range.setStart(paragraphs[0].childNodes[0], 1);
    range.setEnd(paragraphs[1].childNodes[0], 1);

    prepareTargetBlock(root, range, {
      rangeDeleteGuards: [
        () => [openTitle],
        () => ({ emptiedElements: [], keptNodes: [closedSection] }),
      ],
      compositionStartHooks: [],
      compositionEndHooks: [],
      splitPreprocessors: [],
    });

    expect([openTitle.outerHTML, closedSection.outerHTML])
      .toEqual(['<summary><br></summary>', '<details><summary>uv</summary>\n<p>wx</p></details>']);
  });
});

describe('ensuring a target block at a between-blocks position', () => {
  const TABLE = '<table><tbody><tr><td>a</td></tr></tbody></table>';

  it('for a caret directly under the editor root right after a table, creates and returns an empty paragraph right after the table with the caret inside', () => {
    const root = mountRoot(`\n${TABLE}\n<p>b</p>\n`);
    const range = createCollapsedRange(root, 2);

    const target = ensureTargetBlock(root, range);

    const anchor = window.getSelection()?.anchorNode ?? null;
    expect([
      root.innerHTML,
      target?.localName,
      anchor !== null && target?.contains(anchor),
    ]).toEqual([`\n${TABLE}\n<p><br></p>\n<p>b</p>\n`, 'p', true]);
  });

  it('for a range starting directly under the editor root before a table, creates a paragraph before the table and moves only the start of the range to its start, leaving the end unchanged', () => {
    const root = mountRoot(`\n${TABLE}\n<p>bc</p>\n`);
    const text = root.querySelectorAll('p')[0].childNodes[0];
    const range = document.createRange();
    // Place the start inside whitespace-only text directly under the editor root. When nodes are inserted into the parent of the start from the front, jsdom moves an end
    // located in another node to a position in the parent, unlike browsers.
    range.setStart(root.childNodes[0], 1);
    range.setEnd(text, 1);

    const target = ensureTargetBlock(root, range);

    expect([
      root.innerHTML,
      range.startContainer === target,
      range.startOffset,
      range.endContainer === text,
      range.endOffset,
    ]).toEqual([`\n<p><br></p>\n${TABLE}\n<p>bc</p>\n`, true, 0, true, 1]);
  });

  it('creates an empty paragraph without wrapping the text even when the start is inside line-break-only text right after a table', () => {
    const root = mountRoot(`\n${TABLE}\n<p>b</p>\n`);
    const separator = root.childNodes[2];

    ensureTargetBlock(root, createCollapsedRange(separator, 1));

    expect(root.innerHTML).toBe(`\n${TABLE}\n<p><br></p>\n<p>b</p>\n`);
  });

  it('at a position next to bare text, creates no paragraph and wraps that run in a paragraph as before', () => {
    const root = mountRoot(`${TABLE}para`);

    const target = ensureTargetBlock(root, createCollapsedRange(root.childNodes[1], 0));

    expect([root.innerHTML, target?.localName]).toEqual([`${TABLE}\n<p>para</p>`, 'p']);
  });
});

describe('ensuring a target block beside a bare line', () => {
  it('for a caret directly under the editor root right before or right after bare text, wraps the text in a paragraph and keeps the caret on the same side of it', () => {
    const results = [1, 2].map((offset) => {
      const root = mountRoot('<p>ab</p>cd<p>ef</p>');
      return ensureFromSelection(root, createCollapsedRange(root, offset));
    });

    expect(results).toEqual(['<p>ab</p>\n<p>[]cd</p><p>ef</p>', '<p>ab</p>\n<p>cd[]</p><p>ef</p>']);
  });

  it('for a caret right before or right after a bare image, wraps the image in a paragraph and keeps the caret on the same side of it', () => {
    const results = [1, 2].map((offset) => {
      const root = mountRoot('<p>ab</p><img><p>ef</p>');
      return ensureFromSelection(root, createCollapsedRange(root, offset));
    });

    expect(results).toEqual(['<p>ab</p>\n<p>[]<img></p><p>ef</p>', '<p>ab</p>\n<p><img>[]</p><p>ef</p>']);
  });

  it('keeps a range from right before a bare line to right after it over the same contents', () => {
    const root = mountRoot('<p>ab</p>cd<p>ef</p>');

    const result = ensureFromSelection(root, createRange(root, 1, root, 2));

    expect(result).toBe('<p>ab</p>\n<p>[cd]</p><p>ef</p>');
  });

  it('beside HTML comments, takes the line that touches the caret, and without one the closest line before it, then the one after it', () => {
    const cases: readonly { readonly html: string; readonly offset: number }[] = [
      { html: 'ab<!--x-->cd', offset: 1 },
      { html: 'ab<!--x-->cd', offset: 2 },
      { html: 'ab<!--x--><!--y-->cd', offset: 2 },
      { html: '<p>ab</p><!--x--><!--y-->cd', offset: 2 },
    ];

    const results = cases.map(({ html, offset }) => {
      const root = mountRoot(html);
      return ensureFromSelection(root, createCollapsedRange(root, offset));
    });

    expect(results).toEqual([
      '\n<p>ab[]</p><!--x-->cd',
      'ab<!--x-->\n<p>[]cd</p>',
      '\n<p>ab[]</p><!--x--><!--y-->cd',
      '<p>ab</p><!--x--><!--y-->\n<p>[]cd</p>',
    ]);
  });

  it('for a caret inside the whitespace between a paragraph and an HTML comment before a bare line, wraps the line, not the whitespace', () => {
    const root = mountRoot('<p>ab</p>\n<!--x-->cd');

    const result = ensureFromSelection(root, createCollapsedRange(readChildText(root, 1), 1));

    expect(result).toBe('<p>ab</p>\n<!--x-->\n<p>[]cd</p>');
  });

  it('beside an inline element that holds only a paragraph, ensures nothing and leaves the tree unchanged, since a paragraph around it would come apart when the file is reopened', () => {
    const html = `${TABLE_HTML}<ins><p>b</p></ins>`;
    const root = mountRoot(html);

    const target = ensureTargetBlock(root, createCollapsedRange(root, 1));

    expect([target, root.innerHTML]).toEqual([undefined, html]);
  });
});

describe('deleting a range from a bare line into the next paragraph', () => {
  it('deletes only the selected characters and joins the rest, as between two paragraphs, whether the range starts inside the line or right before it', () => {
    const starts: readonly ((root: Element) => [Node, number])[] = [
      (root) => [readChildText(root, 1), 1],
      (root) => [root, 1],
    ];

    const results = starts.map((readStart) => {
      const root = mountRoot('<p>ab</p>cd<p>ef</p>');
      const last = readChildText(readElement(root, 'p:last-of-type'), 0);
      prepareTargetBlock(root, createRange(...readStart(root), last, 1), undefined, true);
      return root.innerHTML;
    });

    expect(results).toEqual(['<p>ab</p>\n<p>cf</p>', '<p>ab</p><p>f</p>']);
  });
});

describe('keeping a line emptied by a delete as an empty line', () => {
  it('leaves a paragraph with one br, and the caret before it, when all its text was in a format or in a link, whatever the attributes', () => {
    expect([
      deleteSelected('<p><strong>[ab]</strong></p><p>cd</p>'),
      deleteSelected('<p><a href="#x" id="y"><em>[ab]</em></a></p><p>cd</p>'),
    ]).toEqual(['<p>[]<br></p><p>cd</p>', '<p>[]<br></p><p>cd</p>']);
  });

  it('leaves no emptied element when the two ends of the range are in different formats', () => {
    expect([
      deleteSelected('<p><strong>[ab</strong><em>cd]</em></p><p>ef</p>'),
      deleteSelected('<p><strong><em>[ab</em><s>cd]</s></strong></p><p>ef</p>'),
      deleteSelected('<p><em>[ab</em></p><ul><li><strong>cd]</strong></li><li>ef</li></ul>'),
    ]).toEqual(['<p>[]<br></p><p>ef</p>', '<p>[]<br></p><p>ef</p>', '<p>[]<br></p><ul><li>ef</li></ul>']);
  });

  it('keeps a bookmark that was empty before the delete, on either side of the text, with the br and the caret after it', () => {
    expect([
      deleteSelected('<p><a id="top"></a>[ab]</p><p>cd</p>'),
      deleteSelected('<p>[ab]<a id="top"></a></p><p>cd</p>'),
      deleteSelected('<p><strong><a id="top"></a>[ab]</strong></p><p>cd</p>'),
    ]).toEqual([
      '<p><a id="top"></a>[]<br></p><p>cd</p>',
      '<p><a id="top"></a>[]<br></p><p>cd</p>',
      '<p><a id="top"></a>[]<br></p><p>cd</p>',
    ]);
  });

  it('keeps the last line after a line break, in or out of a format, without changing the line before it', () => {
    expect([
      deleteSelected('<p>ab<br>[cd]</p><p>ef</p>'),
      deleteSelected('<p>ab<br><strong>[cd]</strong></p><p>ef</p>'),
      deleteSelected('<p><strong>ab<br>[cd]</strong></p><p>ef</p>'),
    ]).toEqual([
      '<p>ab<br>[]<br></p><p>ef</p>',
      '<p>ab<br>[]<br></p><p>ef</p>',
      '<p><strong>ab<br>[]<br></strong></p><p>ef</p>',
    ]);
  });

  it('keeps an empty line above the range, whose break is not the placeholder of the block', () => {
    expect([
      deleteSelected('<p><br>[ab]</p><p>cd</p>'),
      deleteSelected('<h1><br>[ab]</h1>'),
      deleteSelected('<p><br>[ab</p><p>cd]</p><p>ef</p>'),
      deleteSelected('<p><br>[ab</p><p>cd]ef</p>'),
      deleteSelected('<ul><li><br>[ab<ul><li>cd]ef</li></ul></li></ul>'),
    ]).toEqual([
      '<p><br>[]<br></p><p>cd</p>',
      '<h1><br>[]<br></h1>',
      '<p><br>[]<br></p><p>ef</p>',
      '<p><br>[]ef</p>',
      '<ul><li><br>[]ef</li></ul>',
    ]);
  });

  it('does not count a placeholder before the range as a line above it', () => {
    expect(deleteSelected('<p><br>[</p><p>cd]ef</p>')).toBe('<p>[]ef</p>');
  });

  it('keeps the line of an item before its nested list', () => {
    expect(deleteSelected('<ul><li><strong>[ab]</strong><ul><li>cd</li></ul></li></ul>'))
      .toBe('<ul><li>[]<br><ul><li>cd</li></ul></li></ul>');
  });

  it('takes the whitespace off the line, so that the caret is at the end of a block whose HTML is indented, but not out of an element that stays', () => {
    expect([
      deleteSelected('<p>\n  <strong>[ab]</strong>\n</p>'),
      deleteSelected('<p>\n  ab<br>\n  [cd]\n</p>'),
      deleteSelected('<p>\n  <strong>ab<br>\n  [cd]\n  </strong>\n</p>'),
      deleteSelected('<p>\n  <a id="top"></a>[ab]\n</p>'),
      deleteSelected('<p>\n  ab<br>\n  [cd]\n  <!-- note -->\n</p>'),
      deleteSelected('<ul><li>\n  ab<br>\n  [cd]\n  <ul><li>ef</li></ul>\n</li></ul>'),
      deleteSelected('<p>\n  <svg>\n    <path></path>\n  </svg>\n  <em>[ab]</em>\n</p>'),
    ]).toEqual([
      '<p>[]<br></p>',
      '<p>\n  ab<br>[]<br></p>',
      '<p>\n  <strong>ab<br>[]<br></strong></p>',
      '<p><a id="top"></a>[]<br></p>',
      '<p>\n  ab<br><!-- note -->[]<br></p>',
      '<ul><li>\n  ab<br>[]<br><ul><li>ef</li></ul>\n</li></ul>',
      '<p><svg>\n    <path></path>\n  </svg>[]<br></p>',
    ]);
  });

  it('keeps the last line of a cell and a paragraph in a cell, but puts nothing in a cell left with no content, whose height the table keeps', () => {
    const cell = (html: string): string => `<table><tbody><tr><td>${html}</td><td>x</td></tr></tbody></table>`;

    expect([
      deleteSelected(cell('ab<br>[cd]')),
      deleteSelected(cell('<p><strong>[ab]</strong></p>')),
      deleteSelected(cell('[ab]')),
    ]).toEqual([cell('ab<br>[]<br>'), cell('<p>[]<br></p>'), cell('[]')]);
  });

  it('puts no br on a line that still shows an image, a comment or a checkbox, or inside pre', () => {
    expect([
      deleteSelected('<p><img>[ab]</p>'),
      deleteSelected('<p><comment id="c">[ab]<comment-body>n</comment-body></comment></p>'),
      deleteSelected('<ul><li><input type="checkbox"> [ab]</li><li>cd</li></ul>'),
      deleteSelected('<pre><code>ab\n[cd]</code></pre>'),
    ]).toEqual([
      '<p><img>[]</p>',
      '<p><comment id="c">[]<comment-body>n</comment-body></comment></p>',
      '<ul><li><input type="checkbox"> []</li><li>cd</li></ul>',
      '<pre><code>ab\n[]</code></pre>',
    ]);
  });

  it('changes nothing for a delete that comes before another operation, such as a paste', () => {
    expect([
      deleteSelected('<p><strong>[ab]</strong></p><p>cd</p>', false),
      deleteSelected('<p>ab<br>[cd]</p><p>ef</p>', false),
      deleteSelected('<p><br>[ab]</p><p>cd</p>', false),
    ]).toEqual([
      '<p><strong>[]</strong></p><p>cd</p>',
      '<p>ab<br>[]</p><p>ef</p>',
      '<p>[]<br></p><p>cd</p>',
    ]);
  });
});
