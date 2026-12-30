import { describe, expect, it } from 'vitest';

import { insertDiagramSource } from '../../webview/editing/diagram-insert';
import { mountRoot, readElement } from './helpers/format-dom';

// A source other than the sample, so that the block is seen to hold the source it was given.
const SOURCE = 'graph LR\n  X --> Y';

/**
 * Reads where the collapsed caret is.
 *
 * @returns The node and offset of the caret, or `undefined` when the selection is not collapsed.
 */
function readCaret(): { node: Node | null; offset: number } | undefined {
  const selection = window.getSelection();
  return selection?.isCollapsed === true ? { node: selection.anchorNode, offset: selection.anchorOffset } : undefined;
}

describe('inserting a diagram source block', () => {
  it('inserts a mermaid pre with the given source after a non-empty reference and puts the caret at the start of the next paragraph', () => {
    const root = mountRoot('\n<p>ab</p>\n<p>cd</p>');

    const inserted = insertDiagramSource(readElement(root, 'p'), SOURCE);

    const next = root.querySelectorAll('p')[1];
    expect([inserted, root.innerHTML, readCaret()]).toEqual([
      true,
      '\n<p>ab</p>\n<pre class="mermaid">graph LR\n  X --&gt; Y</pre>\n<p>cd</p>',
      { node: next.firstChild, offset: 0 },
    ]);
  });

  it('inserts the given source before an empty reference, leaving it after the block with the caret in it', () => {
    const root = mountRoot('\n<p><br></p>');

    insertDiagramSource(readElement(root, 'p'), SOURCE);

    const paragraph = readElement(root, 'p');
    expect([[...root.children].map((child) => child.localName), readElement(root, 'pre').textContent, readCaret()])
      .toEqual([['pre', 'p'], SOURCE, { node: paragraph, offset: 0 }]);
  });

  it('adds an empty paragraph after the block holding the given source when nothing follows, and puts the caret in it', () => {
    const root = mountRoot('\n<p>ab</p>');

    insertDiagramSource(readElement(root, 'p'), SOURCE);

    const added = root.querySelectorAll('p')[1];
    expect([
      [...root.children].map((child) => child.localName),
      readElement(root, 'pre').textContent,
      added.innerHTML,
      readCaret(),
    ]).toEqual([['p', 'pre', 'p'], SOURCE, '<br>', { node: added, offset: 0 }]);
  });

  it('puts the caret at the start of the first line after the block, past the diagram and the horizontal rule that follow it', () => {
    const root = mountRoot('\n<p>ab</p>\n<pre class="mermaid">pie</pre>\n<hr>\n<p>cd</p>');

    insertDiagramSource(readElement(root, 'p'), SOURCE);

    const next = root.querySelectorAll('p')[1];
    expect([[...root.children].map((child) => child.localName), readCaret()])
      .toEqual([['p', 'pre', 'pre', 'hr', 'p'], { node: next.firstChild, offset: 0 }]);
  });

  it('puts the caret in the first item with text of a list after the block, and in the first cell with text of a table, when the ones before hold only a diagram, and adds no paragraph', () => {
    const diagram = '<pre class="mermaid">pie</pre>';
    const list = mountRoot(`\n<p>ab</p>\n<ul><li>${diagram}</li><li>cd</li></ul>`);
    insertDiagramSource(readElement(list, 'p'), SOURCE);
    const listCaret = readCaret();
    const table = mountRoot(`\n<p>ab</p>\n<table><tbody><tr><td>${diagram}</td><td>cd</td></tr></tbody></table>`);
    insertDiagramSource(readElement(table, 'p'), SOURCE);

    expect([
      [...list.children].map((child) => child.localName),
      listCaret,
      [...table.children].map((child) => child.localName),
      readCaret(),
    ]).toEqual([
      ['p', 'pre', 'ul'],
      { node: list.querySelectorAll('li')[1].firstChild, offset: 0 },
      ['p', 'pre', 'table'],
      { node: table.querySelectorAll('td')[1].firstChild, offset: 0 },
    ]);
  });

  it('adds an empty paragraph right after the block when no line follows it, and puts the caret in it', () => {
    const root = mountRoot(
      '\n<p>ab</p>\n<pre class="mermaid">pie</pre>\n<hr>\n<blockquote><pre class="mermaid">pie</pre></blockquote>',
    );

    insertDiagramSource(readElement(root, 'p'), SOURCE);

    const added = root.querySelectorAll('p')[1];
    expect([[...root.children].map((child) => child.localName), added.innerHTML, readCaret()])
      .toEqual([['p', 'pre', 'p', 'pre', 'hr', 'blockquote'], '<br>', { node: added, offset: 0 }]);
  });
});
