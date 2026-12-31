import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  canInsertDiagram,
  readBlockSelection,
  restoreBlockSelection,
  runBlockOperation,
} from '../../webview/editing/block-command';
import type { BlockCommandPorts, BlockOperation } from '../../webview/editing/block-command';
import { convertBlock } from '../../webview/editing/block-convert';
import { BLOCK_KIND } from '../../webview/editing/block-format';
import { readSelectionRange } from '../../webview/editing/caret';
import { LIST_KIND } from '../../webview/editing/list-structure';
import { ensureTargetBlock } from '../../webview/editing/target-block';
import {
  createRange,
  markRange,
  mountRoot,
  mountSelection,
  readChildText,
  readElement,
  select,
} from './helpers/format-dom';

/** Contents of a title that hold a block, with the marks of a caret in that block. */
const TITLES_HOLDING_BLOCKS = [
  '<h3>a[]b</h3>',
  '<p>a[]b</p>',
  '<div>a[]b</div>',
  '<blockquote>a[]b</blockquote>',
  '<ul><li>a[]b</li></ul>',
  '<table><tbody><tr><td>a[]b</td></tr></tbody></table>',
];

/** The ports to replace. Any port left out behaves as it does in the real environment. */
interface PortOverrides {
  readonly isComposing?: () => boolean;
  readonly isInputStopped?: () => boolean;
  readonly runCommandEdit?: (kind: string, command: () => boolean) => boolean;
  readonly ensureTargetBlock?: () => Element | undefined;
}

/**
 * Creates a stub of the block command ports together with a record of the calls.
 *
 * The command path, like the editing session, closes the edit attempt as complete only when the tree was
 * changed. Unless it is called in the same order as in the real environment, there is no way to tell whether an
 * attempt was opened.
 *
 * @param root The editor root.
 * @param overrides The ports to replace.
 * @returns The ports, together with the records of diagnostics and attempts.
 */
function createPorts(root: HTMLElement, overrides: PortOverrides = {}): {
  ports: BlockCommandPorts;
  diagnostics: string[];
  attempts: string[];
} {
  const diagnostics: string[] = [];
  const attempts: string[] = [];
  const ports: BlockCommandPorts = {
    readEditorRoot: () => root,
    isComposing: overrides.isComposing ?? (() => false),
    isInputStopped: overrides.isInputStopped ?? (() => false),
    runCommandEdit: overrides.runCommandEdit ?? ((kind, command) => {
      attempts.push(`begin:${kind}`);
      const changed = command();
      attempts.push(changed ? 'complete' : 'abort');
      return changed;
    }),
    ensureTargetBlock: overrides.ensureTargetBlock
      ?? (() => ensureTargetBlock(root, readSelectionRange(root))),
    reportDiagnostic: (detail) => diagnostics.push(detail),
  };
  return { ports, diagnostics, attempts };
}

/**
 * Selects text inside the editor root.
 *
 * @param root The editor root.
 * @param selector The CSS selector that finds the element holding the text.
 * @param start The position of the start point.
 * @param end The position of the end point.
 */
function selectText(root: Element, selector: string, start: number, end: number): void {
  const text = readChildText(readElement(root, selector), 0);
  select(createRange(text, start, text, end));
}

/**
 * Runs an operation on contents whose selection is written with the marks `[` and `]`.
 *
 * @param html The contents of the editor root, with the marks around the selection.
 * @param operation The block operation.
 * @returns The contents the operation left, with the marks around the selection it left.
 */
function runOnMarked(html: string, operation: BlockOperation): string {
  const root = mountSelection(html);
  runBlockOperation(createPorts(root).ports, operation, 'command');
  const range = readSelectionRange(root);
  return range === undefined ? root.innerHTML : markRange(root, range);
}

/** Selects a paragraph outside the editor root. */
function selectOutside(): void {
  const outside = document.createElement('p');
  outside.textContent = 'xy';
  document.body.append(outside);
  const text = readChildText(outside, 0);
  select(createRange(text, 0, text, 2));
}

/**
 * Asks whether a diagram can be inserted at the current selection, then inserts one there.
 *
 * @param root The editor root.
 * @returns The answer, whether asking left the tree and the selection as they were, and whether a diagram went in.
 */
function predictAndInsertDiagram(root: HTMLElement): boolean[] {
  const { ports } = createPorts(root);
  const tree = root.innerHTML;
  const selection = window.getSelection();
  const caret = [selection?.anchorNode, selection?.anchorOffset];

  const predicted = canInsertDiagram(ports);

  const untouched = root.innerHTML === tree
    && selection?.anchorNode === caret[0]
    && selection?.anchorOffset === caret[1];
  runBlockOperation(ports, { kind: 'insertDiagram', source: 'graph TD' }, 'command');
  return [predicted, untouched, root.querySelector('pre.mermaid') !== null];
}

describe('accepting a block operation', () => {
  it('opens no attempt, changes nothing, and returns false while input is stopped', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 0, 2);
    const { ports, attempts } = createPorts(root, { isInputStopped: () => true });

    const changed = runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect([changed, attempts, root.innerHTML]).toEqual([false, [], '<p>ab</p>']);
  });

  it('opens no attempt, changes nothing, and returns false during an IME composition', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 0, 2);
    const { ports, attempts } = createPorts(root, { isComposing: () => true });

    const changed = runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect([changed, attempts, root.innerHTML]).toEqual([false, [], '<p>ab</p>']);
  });

  it('changes nothing and returns false when the selection is outside a editor root that is not effectively empty', () => {
    const root = mountRoot('<p>ab</p>');
    selectOutside();
    const { ports } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect([changed, root.innerHTML]).toEqual([false, '<p>ab</p>']);
  });

  it('changes nothing and returns false when the command path cannot be started', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 0, 2);
    const { ports } = createPorts(root, { runCommandEdit: () => false });

    const changed = runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect([changed, root.innerHTML]).toEqual([false, '<p>ab</p>']);
  });

  it('does not call the command path or open an attempt for a rule trigger', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 0, 2);
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'rule');

    expect([changed, attempts, root.innerHTML]).toEqual([true, [], '<h2>ab</h2>']);
  });

  it('lets no exception escape, leaves one diagnostic line, and returns true when a rewrite throws after changing the tree', () => {
    const root = mountRoot('ab<hr>cd');
    select(createRange(readChildText(root, 0), 0, readChildText(root, 2), 2));
    let calls = 0;
    const { ports, diagnostics } = createPorts(root, {
      ensureTargetBlock: () => {
        calls += 1;
        if (calls === 2) {
          throw new Error('could not ensure a target block');
        }
        return ensureTargetBlock(root, readSelectionRange(root));
      },
    });

    const changed = runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    // One run was wrapped before the exception, and that is what counts as "the tree was changed".
    expect([changed, diagnostics.length, root.querySelectorAll('p').length]).toEqual([true, 1, 1]);
  });

  it('leaves one diagnostic line and returns false when an exception is thrown without changing the tree', () => {
    const root = mountRoot('ab');
    const text = readChildText(root, 0);
    select(createRange(text, 0, text, 2));
    const { ports, diagnostics } = createPorts(root, {
      ensureTargetBlock: () => {
        throw new Error('could not ensure a target block');
      },
    });

    const changed = runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect([changed, diagnostics.length, root.innerHTML]).toEqual([false, 1, 'ab']);
  });

  it('makes paragraph the target kind of the code block toggle when the first target is a code block', () => {
    const root = mountRoot('<pre><code>ab</code></pre>');
    selectText(root, 'code', 0, 2);
    const { ports } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'toggleCodeBlock' }, 'command');

    expect([changed, root.innerHTML]).toEqual([true, '<p>ab</p>']);
  });

  it('decides the target kind of the code block toggle from the first target that is not a diagram, and leaves the diagram as it is', () => {
    const result = runOnMarked('[<pre class="mermaid">graph TD</pre>\n<p>ab]</p>', { kind: 'toggleCodeBlock' });

    expect(result).toBe('[<pre class="mermaid">graph TD</pre>\n<pre><code>ab]</code></pre>');
  });

  it('splits the lines of a bare blockquote rather than replacing it when the first target of the code block toggle is that blockquote', () => {
    const root = mountRoot('<blockquote>ab<br>cd<br>ef</blockquote>');
    const text = readChildText(readElement(root, 'blockquote'), 2);
    select(createRange(text, 1, text, 1));
    const { ports } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'toggleCodeBlock' }, 'command');

    expect([changed, root.innerHTML])
      .toEqual([true, '<blockquote><p>ab</p>\n<pre><code>cd</code></pre>\n<p>ef</p></blockquote>']);
  });

  it('turns a paragraph and the first line of a bare blockquote into code blocks each and keeps the selection over the same string', () => {
    const root = mountRoot('<p>ab</p>\n<blockquote>cd<br>ef</blockquote>');
    select(createRange(
      readChildText(readElement(root, 'p'), 0),
      1,
      readChildText(readElement(root, 'blockquote'), 0),
      1,
    ));
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'toggleCodeBlock' }, 'command');

    expect([root.innerHTML, window.getSelection()?.toString()]).toEqual([
      '<pre><code>ab</code></pre>\n<blockquote><pre><code>cd</code></pre>\n<p>ef</p></blockquote>',
      'b\nc',
    ]);
  });

  it('splits the lines of a bare blockquote and puts a horizontal rule after the caret line inside it', () => {
    const root = mountRoot('<blockquote data-alert="note">ab<br>cd<br>ef</blockquote>');
    const text = readChildText(readElement(root, 'blockquote'), 2);
    select(createRange(text, 2, text, 2));
    const { ports } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'horizontalRule' }, 'command');

    expect([changed, root.innerHTML]).toEqual([
      true,
      '<blockquote data-alert="note"><p>ab</p>\n<p>cd</p>\n<hr>\n<p><br></p>\n<p>ef</p></blockquote>',
    ]);
  });

  it('puts a table, a collapsible section and a diagram inside a bare blockquote rather than after it', () => {
    const operations: readonly BlockOperation[] = [
      { kind: 'insertTable', rows: 1, columns: 1 },
      { kind: 'insertDetails' },
      { kind: 'insertDiagram', source: 'graph LR' },
    ];
    const results = operations.map((operation) => {
      const root = mountRoot('<blockquote>ab</blockquote>');
      const text = readChildText(readElement(root, 'blockquote'), 0);
      select(createRange(text, 2, text, 2));
      const { ports } = createPorts(root);
      runBlockOperation(ports, operation, 'command');
      const inserted = root.querySelector(':scope > blockquote > p + :is(table, details, pre)');
      return inserted?.localName === 'pre' ? `pre:${inserted.textContent ?? ''}` : inserted?.localName;
    });

    expect(results).toEqual(['table', 'details', 'pre:graph LR']);
  });

  it('turns the two lines a range covers inside a bare blockquote into two items of a list inside it', () => {
    const root = mountRoot('<blockquote>ab<br>cd<br>ef</blockquote>');
    const quote = readElement(root, 'blockquote');
    select(createRange(readChildText(quote, 0), 1, readChildText(quote, 2), 1));
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'toggleList', to: LIST_KIND.bullet }, 'command');

    expect([root.innerHTML, window.getSelection()?.toString()]).toEqual([
      '<blockquote><ul><li>ab</li>\n<li>cd</li></ul>\n<p>ef</p></blockquote>',
      'b\nc',
    ]);
  });

  it('leaves a bare blockquote as it is when a list is made from a range that runs past it', () => {
    const root = mountRoot('<blockquote>ab<br>cd</blockquote>\n<p>ef</p>');
    select(createRange(
      readChildText(readElement(root, 'blockquote'), 2),
      1,
      readChildText(readElement(root, 'p'), 0),
      1,
    ));
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'toggleList', to: LIST_KIND.bullet }, 'command');

    expect(root.innerHTML).toBe('<blockquote>ab<br>cd</blockquote>\n<ul><li>ef</li></ul>');
  });

  it('leaves the lines of a bare blockquote unsplit when a list is toggled from it inside a list item', () => {
    const root = mountRoot('<ul><li><blockquote>ab<br>cd</blockquote></li></ul>');
    const text = readChildText(readElement(root, 'blockquote'), 2);
    select(createRange(text, 1, text, 1));
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'toggleList', to: LIST_KIND.bullet }, 'command');

    expect(readElement(root, 'blockquote').innerHTML).toBe('ab<br>cd');
  });

  it('opens and completes an alert operation as one edit attempt, the same way a kind conversion does', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 0, 2);
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'alert', to: 'note' }, 'command');

    expect([changed, attempts, root.innerHTML])
      .toEqual([true, ['begin:block:alert', 'complete'], '<blockquote data-alert="note">ab</blockquote>']);
  });

  it('closes the attempt as an abort and returns false for an alert operation that rewrote nothing', () => {
    const root = mountRoot('<ul><li>ab</li></ul>');
    selectText(root, 'li', 0, 2);
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'alert', to: 'note' }, 'command');

    expect([changed, attempts, root.innerHTML])
      .toEqual([false, ['begin:block:alert', 'abort'], '<ul><li>ab</li></ul>']);
  });

  it('opens and completes inserting a collapsible section as one edit attempt', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 2, 2);
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'insertDetails' }, 'command');

    expect([changed, attempts, root.querySelectorAll('details').length])
      .toEqual([true, ['begin:block:insertDetails', 'complete'], 1]);
  });

  it('closes inserting a collapsible section as aborted when the reference is a summary', () => {
    const root = mountRoot('<details open=""><summary>ab</summary></details>');
    selectText(root, 'summary', 0, 2);
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'insertDetails' }, 'command');

    expect([changed, attempts, root.innerHTML])
      .toEqual([false, ['begin:block:insertDetails', 'abort'], '<details open=""><summary>ab</summary></details>']);
  });

  it('splits the list when inserting a collapsible section with an item as the reference, and closes the attempt as complete', () => {
    const root = mountRoot('<ul><li>a</li><li>b</li></ul>');
    selectText(root, 'li', 1, 1);
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'insertDetails' }, 'command');

    expect([changed, attempts, root.querySelectorAll(':scope > ul').length, readElement(root, 'details').parentElement])
      .toEqual([true, ['begin:block:insertDetails', 'complete'], 2, root]);
  });

  it('opens and completes inserting a diagram source block with the given source as one edit attempt, keeping the caret it placed after the block', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 2, 2);
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'insertDiagram', source: 'graph LR' }, 'command');

    // The restore would put the caret back into the paragraph before the diagram; the insert put it after.
    expect([
      changed,
      attempts,
      readElement(root, 'pre.mermaid').textContent,
      window.getSelection()?.anchorNode === root.querySelectorAll('p')[1],
    ]).toEqual([true, ['begin:block:insertDiagram', 'complete'], 'graph LR', true]);
  });

  it('splits the list when inserting a diagram source block with an item as the reference, and puts the given source in the gap', () => {
    const root = mountRoot('<ul><li>a</li><li>b</li></ul>');
    selectText(root, 'li', 1, 1);
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'insertDiagram', source: 'graph LR' }, 'command');

    const block = readElement(root, 'pre.mermaid');
    expect([root.querySelectorAll(':scope > ul').length, block.parentElement, block.textContent])
      .toEqual([2, root, 'graph LR']);
  });

  it('opens and completes a list toggle as one edit attempt with the edit kind block:toggleList', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 1, 1);
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'toggleList', to: LIST_KIND.bullet }, 'command');

    expect([changed, attempts, root.innerHTML])
      .toEqual([true, ['begin:block:toggleList', 'complete'], '<ul><li>ab</li></ul>']);
  });

  it('makes the cell the only target for a bulleted list from a range inside a section that is a child of the cell, and closes the attempt as aborted', () => {
    // A cell of bare text is wrapped in a paragraph that becomes the target. A range inside an element among the
    // cell's children that is not phrasing content is not wrapped, so the cell is the only target.
    const root = mountRoot('<table><tbody><tr><td><section>ab</section></td></tr></tbody></table>');
    selectText(root, 'section', 0, 2);
    const before = root.innerHTML;
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'toggleList', to: LIST_KIND.bullet }, 'command');

    expect([changed, attempts, root.innerHTML]).toEqual([false, ['begin:block:toggleList', 'abort'], before]);
  });

  it('does not run selection restoration for inserting a collapsible section, so the caret is not overwritten', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 2, 2);
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'insertDetails' }, 'command');

    const anchor = window.getSelection()?.anchorNode ?? root;
    expect(readElement(root, 'summary').contains(anchor)).toBe(true);
  });

  it('changes neither the tree nor the selection and returns false when no target is convertible', () => {
    const root = mountRoot('<ul><li>ab</li></ul>');
    selectText(root, 'li', 0, 2);
    const { ports } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect([changed, root.innerHTML, window.getSelection()?.toString()])
      .toEqual([false, '<ul><li>ab</li></ul>', 'ab']);
  });
});

describe('block operations from a bare run in a cell', () => {
  it('creates an empty heading in the cell with the caret inside it when converting to a heading in an empty cell with only a br', () => {
    const root = mountRoot('<table><tbody><tr><td><br></td></tr></tbody></table>');
    const cell = readElement(root, 'td');
    select(createRange(cell, 0, cell, 0));
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    const anchor = window.getSelection()?.anchorNode ?? root;
    expect([cell.innerHTML, readElement(cell, 'h2').contains(anchor)]).toEqual(['\n<h2><br></h2>', true]);
  });

  it('keeps that paragraph as the only target, as before, when the start is inside a paragraph in a cell, and does not wrap the bare run in the same cell', () => {
    const root = mountRoot('<table><tbody><tr><td><p>ab</p>cd</td></tr></tbody></table>');
    selectText(root, 'td p', 1, 1);
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect(readElement(root, 'td').innerHTML).toBe('<h2>ab</h2>cd');
  });
});

describe('insert table', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens insert table as one edit attempt and closes it as completed', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 2, 2);
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'insertTable', rows: 2, columns: 2 }, 'command');

    expect([changed, attempts, root.querySelectorAll('table').length])
      .toEqual([true, ['begin:block:insertTable', 'complete'], 1]);
  });

  it('when the target block is a summary, closes the attempt as aborted and returns false', () => {
    const html = '<details open=""><summary>ab</summary></details>';
    const root = mountRoot(html);
    selectText(root, 'summary', 0, 2);
    const { ports, attempts } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'insertTable', rows: 2, columns: 2 }, 'command');

    expect([changed, attempts, root.innerHTML]).toEqual([false, ['begin:block:insertTable', 'abort'], html]);
  });

  it('when the target block is a paragraph that is an item line, inserts the table inside the item without splitting the list', () => {
    const root = mountRoot('<ul><li><p>a</p></li><li><p>b</p></li></ul>');
    selectText(root, 'p', 1, 1);
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'insertTable', rows: 1, columns: 1 }, 'command');

    expect([root.querySelectorAll('ul').length, readElement(root, 'table').parentElement?.localName])
      .toEqual([1, 'li']);
  });

  it('insert table does not restore the selection, so the caret in the first cell is not overwritten', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 1, 2);
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'insertTable', rows: 2, columns: 2 }, 'command');

    const selection = window.getSelection();
    expect([selection?.isCollapsed, selection?.anchorNode, selection?.anchorOffset])
      .toEqual([true, readElement(root, 'th'), 0]);
  });

  it('when an exception occurs while inserting the table, it does not escape, one diagnostic line is left, and the changed tree is closed as completed', () => {
    const root = mountRoot('<p>ab</p>');
    selectText(root, 'p', 2, 2);
    const { ports, diagnostics, attempts } = createPorts(root);
    // Fail at the point of creating the empty paragraph added after the table, once the table is in.
    const original = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((name: string, options?: ElementCreationOptions) => {
      if (name === 'p') {
        throw new Error('could not create the paragraph');
      }
      return original(name, options);
    });

    const changed = runBlockOperation(ports, { kind: 'insertTable', rows: 1, columns: 1 }, 'command');

    expect([changed, diagnostics.length, attempts, root.querySelectorAll('table').length])
      .toEqual([true, 1, ['begin:block:insertTable', 'complete'], 1]);
  });
});

describe('recording the selection across an operation', () => {
  it('skips whitespace-only text between blocks and counts a br as one character', () => {
    const root = mountRoot('\n<p>ab<br>cd</p>\n<p>ef</p>');
    selectText(root, 'p:last-of-type', 0, 1);

    expect(readBlockSelection(root)).toMatchObject({ start: { count: 5 }, end: { count: 6 } });
  });

  it('records the element together with its ordinal for a caret inside an empty block', () => {
    const root = mountRoot('\n<p>ab</p>\n<p><br></p>\n');
    const empty = readElement(root, 'p:last-of-type');
    select(createRange(empty, 0, empty, 0));

    expect(readBlockSelection(root)?.emptyBlock).toEqual({ index: 1, element: empty });
  });

  it('restores into the recorded empty block while it remains, even when fewer blocks before it shift the ordinal', () => {
    const root = mountRoot('\n<p>ab</p>\n<p>cd</p>\n<p><br></p>\n');
    const empty = readElement(root, 'p:last-of-type');
    select(createRange(empty, 0, empty, 0));
    const captured = readBlockSelection(root);
    if (captured === undefined) {
      throw new Error('could not record the selection');
    }

    readElement(root, 'p').remove();
    restoreBlockSelection(root, captured);

    expect(window.getSelection()?.anchorNode).toBe(empty);
  });

  it('covers the same string as before the operation when the recorded position is restored', () => {
    const root = mountRoot('\n<p>abcd</p>\n');
    selectText(root, 'p', 1, 3);
    const captured = readBlockSelection(root);
    if (captured === undefined) {
      throw new Error('could not record the selection');
    }

    convertBlock(readElement(root, 'p'), BLOCK_KIND.heading2);
    restoreBlockSelection(root, captured);

    expect(window.getSelection()?.toString()).toBe('bc');
  });

  it('returns into the same block after the conversion, not into the neighbour, for a record holding an index', () => {
    const root = mountRoot('\n<p>ab</p>\n<p><br></p>\n');
    const empty = readElement(root, 'p:last-of-type');
    select(createRange(empty, 0, empty, 0));
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    const anchor = window.getSelection()?.anchorNode ?? root;
    expect([root.innerHTML, readElement(root, 'h2').contains(anchor)])
      .toEqual(['\n<p>ab</p>\n<h2><br></h2>\n', true]);
  });

  it('keeps a caret at the end of a block there, not at the start of the next block, also after an image, when the conversion drops the br behind it, and when it wraps a bare run', () => {
    const results = [
      runOnMarked('<p>ab[]</p>\n<p>cd</p>', { kind: 'convert', to: BLOCK_KIND.heading2 }),
      runOnMarked('<p>ab<img>[]</p>\n<p>cd</p>', { kind: 'convert', to: BLOCK_KIND.heading2 }),
      runOnMarked('<p>ab[]<br></p>\n<p>cd</p>', { kind: 'toggleCodeBlock' }),
      runOnMarked('ab[]<p>cd</p>', { kind: 'convert', to: BLOCK_KIND.heading2 }),
    ];

    expect(results).toEqual([
      '<h2>ab[]</h2>\n<p>cd</p>',
      '<h2>ab<img>[]</h2>\n<p>cd</p>',
      '<pre><code>ab[]</code></pre>\n<p>cd</p>',
      '\n<h2>ab[]</h2><p>cd</p>',
    ]);
  });

  it('leaves the selection on the line it covered, not on the line it ended at the start of, also when that line is indented and when the conversion drops the br at the end of the covered line', () => {
    const results = [
      runOnMarked('<p>[ab</p>\n<p>]cd</p>', { kind: 'convert', to: BLOCK_KIND.heading2 }),
      runOnMarked('<p>[ab</p>\n<p>\n  ]cd</p>', { kind: 'convert', to: BLOCK_KIND.heading2 }),
      runOnMarked('<p>[ab<br></p>\n<p>]cd</p>', { kind: 'toggleCodeBlock' }),
      runOnMarked('<p>[<br></p>\n<p>]cd</p>', { kind: 'toggleCodeBlock' }),
    ];

    expect(results).toEqual([
      '<h2>[ab]</h2>\n<p>cd</p>',
      '<h2>[ab]</h2>\n<p>\n  cd</p>',
      '<pre><code>[ab]</code></pre>\n<p>cd</p>',
      '<pre>[]<code></code></pre>\n<p>cd</p>',
    ]);
  });

  it('makes an item of the covered line inside its blockquote, collapsible section or item when a diagram follows it, and leaves the diagram as it is', () => {
    const diagram = '<pre class="mermaid">graph TD</pre>';
    const results = [
      '<blockquote><p>ab</p><p>[cd</p></blockquote>',
      '<blockquote>ab<br>[cd</blockquote>',
      '<details open=""><summary>ab</summary><p>[cd</p></details>',
      '<ul><li><p>ab</p><p>[cd</p></li></ul>',
    ].map((lines) => runOnMarked(`${lines}\n${diagram}\n<p>]ef</p>`, { kind: 'toggleList', to: LIST_KIND.bullet }));

    expect(results).toEqual([
      `<blockquote><p>ab</p><ul><li>[cd</li></ul></blockquote>\n${diagram}]\n<p>ef</p>`,
      `<blockquote><p>ab</p>\n<ul><li>[cd]</li></ul></blockquote>\n${diagram}\n<p>ef</p>`,
      `<details open=""><summary>ab</summary><ul><li>[cd</li></ul></details>\n${diagram}]\n<p>ef</p>`,
      `<ul><li><p>ab</p><ul><li>[cd</li></ul></li></ul>\n${diagram}]\n<p>ef</p>`,
    ]);
  });

  it('leaves the end of the selection at the start of a line of a bare blockquote, whether the operation changes the blockquote or passes it over', () => {
    const results = [
      runOnMarked('<blockquote>[ab<br>]cd</blockquote>', { kind: 'convert', to: BLOCK_KIND.heading2 }),
      runOnMarked('<p>[ab</p>\n<blockquote>cd<br><br>]ef</blockquote>', { kind: 'toggleList', to: LIST_KIND.bullet }),
    ];

    expect(results).toEqual([
      '<h2>[ab<br>]cd</h2>',
      '<ul><li>[ab</li></ul>\n<blockquote>cd<br><br>]ef</blockquote>',
    ]);
  });

  it('changes every line a range covers and keeps them selected when the last one is empty: a paragraph, one behind a run the operation wraps in the editor root or a cell, and a br of its own', () => {
    const results = [
      '<p>[ab</p>\n<p><br></p>\n<p>]cd</p>',
      '[ab<p><br></p><p>]cd</p>',
      '<table><tbody><tr><td>[ab<p><br></p><p>]cd</p></td></tr></tbody></table>',
      '<p>[ab</p><br><p>]cd</p>',
    ].map((html) => runOnMarked(html, { kind: 'convert', to: BLOCK_KIND.heading2 }));

    expect(results).toEqual([
      '<h2>[ab</h2>\n<h2><br>]</h2>\n<p>cd</p>',
      '\n<h2>[ab</h2><h2><br>]</h2><p>cd</p>',
      '<table><tbody><tr><td>\n<h2>[ab</h2><h2><br>]</h2><p>cd</p></td></tr></tbody></table>',
      '<h2>[ab</h2>\n<h2><br>]</h2><p>cd</p>',
    ]);
  });

  it('makes an item of every line of a bare blockquote a range covers when the last one is empty, with a line, or nothing, after it', () => {
    const results = [
      '<blockquote>[ab<br><br>]cd</blockquote>',
      '<blockquote>[ab<br><br></blockquote>\n<p>]cd</p>',
    ].map((html) => runOnMarked(html, { kind: 'toggleList', to: LIST_KIND.bullet }));

    expect(results).toEqual([
      '<blockquote><ul><li>[ab</li>\n<li><br>]</li></ul>\n<p>cd</p></blockquote>',
      '<blockquote><ul><li>[ab</li>\n<li><br>]</li></ul></blockquote>\n<p>cd</p>',
    ]);
  });

  it('keeps the same lines selected when an empty one becomes a code block, which holds no br, and turns back, whether it is among the lines or the last of them, also in a blockquote', () => {
    const bodies = [
      '<p>[ab</p>\n<p><br></p>\n<p>cd]</p>\n<p>ef</p>',
      '<p>[ab</p>\n<p><br></p>\n<p>]cd</p>',
      '<p>[ab</p>\n<blockquote><br></blockquote>\n<p>]cd</p>',
    ];

    const converted = bodies.map((html) => runOnMarked(html, { kind: 'toggleCodeBlock' }));
    const turnedBack = converted.map((html) => runOnMarked(html, { kind: 'toggleCodeBlock' }));

    expect([converted, turnedBack]).toEqual([
      [
        '<pre><code>[ab</code></pre>\n<pre><code></code></pre>\n<pre><code>cd]</code></pre>\n<p>ef</p>',
        '<pre><code>[ab</code></pre>\n<pre><code></code>]</pre>\n<p>cd</p>',
        '<pre><code>[ab</code></pre>\n<blockquote><pre><code></code>]</pre></blockquote>\n<p>cd</p>',
      ],
      [
        '<p>[ab</p>\n<p><br></p>\n<p>cd]</p>\n<p>ef</p>',
        '<p>[ab</p>\n<p><br>]</p>\n<p>cd</p>',
        '<p>[ab</p>\n<blockquote><p><br>]</p></blockquote>\n<p>cd</p>',
      ],
    ]);
  });

  it('ends the selection after the same character when a conversion to a code block drops the br behind the content of the blocks up to there, also after an empty last line, which stays', () => {
    const results = [
      '<p>[ab<br></p>\n<p>c]d</p>',
      '<p>[ab<br></p>\n<p>cd<br></p>\n<p>ef]</p>\n<p>gh</p>',
      '<p>[ab<br><br></p>\n<p>c]d</p>',
      '<p>[ab<br>]</p>\n<p>cd</p>',
      '<p>ab<br><br>[]</p>\n<p>cd</p>',
      '<p>[ab<br></p>\n<blockquote>cd<br></blockquote>\n<p>e]f</p>',
    ].map((html) => runOnMarked(html, { kind: 'toggleCodeBlock' }));

    expect(results).toEqual([
      '<pre><code>[ab</code></pre>\n<pre><code>c]d</code></pre>',
      '<pre><code>[ab</code></pre>\n<pre><code>cd</code></pre>\n<pre><code>ef]</code></pre>\n<p>gh</p>',
      '<pre><code>[ab\n</code></pre>\n<pre><code>c]d</code></pre>',
      '<pre><code>[ab]</code></pre>\n<p>cd</p>',
      '<pre><code>ab\n[]</code></pre>\n<p>cd</p>',
      '<pre><code>[ab</code></pre>\n<blockquote><pre><code>cd</code></pre></blockquote>\n<pre><code>e]f</code></pre>',
    ]);
  });

  it('ends the selection after the same character when code blocks turn back into paragraphs, a newline at the end of one becoming a br', () => {
    const result = runOnMarked('<pre><code>[ab\n</code></pre>\n<pre><code>c]d</code></pre>', { kind: 'toggleCodeBlock' });

    expect(result).toBe('<p>[ab<br></p>\n<p>c]d</p>');
  });

  it('keeps the selection on the same characters when an item before it, or its own, gets a nested list or loses it, which puts the whitespace between the words of that item between blocks or takes it out', () => {
    const results = [
      runOnMarked('<ul><li><b>ab</b> <i>cd</i></li><li>ef[]</li><li>gh</li></ul>', { kind: 'indentList' }),
      runOnMarked('<ul><li><b>ab</b> <i>cd</i></li><li>ef<img>[]</li><li>gh</li></ul>', { kind: 'indentList' }),
      runOnMarked('<ul><li>\n<b>ab</b></li><li>[ef</li><li>gh]</li><li>ij</li></ul>', { kind: 'indentList' }),
      runOnMarked('<ul><li>\n<b>ab</b><ul><li>cd[]</li></ul></li><li>ef</li></ul>', { kind: 'outdentList' }),
      runOnMarked('<ul><li>ab<ul><li><b>cd</b> <i>ef[]</i></li><li>gh</li></ul></li></ul>', { kind: 'outdentList' }),
      runOnMarked('<ul><li><b>ab</b> <i>cd[]</i><ul><li>ef</li></ul></li></ul>', { kind: 'toggleList', to: LIST_KIND.bullet }),
    ];

    expect(results).toEqual([
      '<ul><li><b>ab</b> <i>cd</i>\n<ul><li>ef[]</li></ul></li><li>gh</li></ul>',
      '<ul><li><b>ab</b> <i>cd</i>\n<ul><li>ef<img>[]</li></ul></li><li>gh</li></ul>',
      '<ul><li>\n<b>ab</b>\n<ul><li>[ef</li>\n<li>gh]</li></ul></li><li>ij</li></ul>',
      '<ul><li>\n<b>ab</b></li>\n<li>cd[]</li>\n<li>ef</li></ul>',
      '<ul><li>ab</li>\n<li><b>cd</b> <i>ef[]</i>\n<ul><li>gh</li></ul></li></ul>',
      '<p><b>ab</b> <i>cd[]</i></p>\n<ul><li>ef</li></ul>',
    ]);
  });

  it('ends the selection after the same character when a paragraph among the changed ones holds nothing, or only whitespace, also beside a br', () => {
    const bodies = ['<p></p>', '<p>\n  </p>', '<p> <br> </p>'].map((empty) => `<p>[ab</p>\n${empty}\n<p>cd]</p>\n<p>ef</p>`);
    const operations: readonly BlockOperation[] = [
      { kind: 'convert', to: BLOCK_KIND.heading2 },
      { kind: 'toggleCodeBlock' },
      { kind: 'toggleList', to: LIST_KIND.bullet },
    ];

    const results = operations.map((operation) => bodies.map((html) => runOnMarked(html, operation)));

    expect(results).toEqual([
      bodies.map(() => '<h2>[ab</h2>\n<h2><br></h2>\n<h2>cd]</h2>\n<p>ef</p>'),
      bodies.map(() => '<pre><code>[ab</code></pre>\n<pre><code></code></pre>\n<pre><code>cd]</code></pre>\n<p>ef</p>'),
      bodies.map(() => '<ul><li>[ab</li>\n<li><br></li>\n<li>cd]</li></ul>\n<p>ef</p>'),
    ]);
  });

  it('ends the selection at the same place after a paragraph that holds nothing when the operation replaces what the selection ends at: a text with a newline of a code block, and the br of an empty line', () => {
    const results = [
      runOnMarked('<p>[ab</p>\n<p></p>\n<pre><code>cd\nef]</code></pre>\n<p>gh</p>', { kind: 'convert', to: BLOCK_KIND.heading2 }),
      runOnMarked('<p>[ab</p>\n<p></p>\n<p><br>]</p>\n<p>cd</p>', { kind: 'toggleList', to: LIST_KIND.bullet }),
      runOnMarked('<p>[ab</p>\n<p></p>\n<p>cd<br>]<br>ef</p>', { kind: 'toggleCodeBlock' }),
    ];

    expect(results).toEqual([
      '<h2>[ab</h2>\n<h2><br></h2>\n<h2>cd<br>ef]</h2>\n<p>gh</p>',
      '<ul><li>[ab</li>\n<li><br></li>\n<li><br>]</li></ul>\n<p>cd</p>',
      '<pre><code>[ab</code></pre>\n<pre><code></code></pre>\n<pre><code>cd\n]\nef</code></pre>',
    ]);
  });

  it('keeps a caret at the end of the annotated text of a comment there, and puts one right after the comment there too when the comment ends the block, not in an entry, which does not show', () => {
    const entry = '<comment-body contenteditable="false">x</comment-body>';
    const results = [
      `<p>a<comment id="c-a1b2c3d4">b[]${entry}</comment></p>\n<p>cd</p>`,
      `<p>a<comment id="c-a1b2c3d4">b[]${entry}</comment>c</p>`,
      `<p>a<comment id="c-a1b2c3d4">b${entry}</comment>[]</p>\n<p>cd</p>`,
    ].map((html) => runOnMarked(html, { kind: 'convert', to: BLOCK_KIND.heading2 }));

    expect(results).toEqual([
      `<h2>a<comment id="c-a1b2c3d4">b[]${entry}</comment></h2>\n<p>cd</p>`,
      `<h2>a<comment id="c-a1b2c3d4">b[]${entry}</comment>c</h2>`,
      `<h2>a<comment id="c-a1b2c3d4">b[]${entry}</comment></h2>\n<p>cd</p>`,
    ]);
  });

  it('puts a caret right after a comment with each entry on a line of its own at the end of the annotated text, before the line break there, not between or after the entries, also when the comment ends a blockquote', () => {
    const entries = '\n<comment-body>x</comment-body>\n<comment-reply>y</comment-reply>';
    const results = ['', '\n'].flatMap((last) => {
      const after = `<comment id="c-a1b2c3d4">b${entries}${last}</comment>[]`;
      return [
        runOnMarked(`<p>a${after}</p>\n<p>cd</p>`, { kind: 'convert', to: BLOCK_KIND.heading2 }),
        runOnMarked(`<p>a${after}</p>\n<p>cd</p>`, { kind: 'toggleCodeBlock' }),
        runOnMarked(`<blockquote>a${after}</blockquote>\n<p>cd</p>`, { kind: 'toggleCodeBlock' }),
      ];
    });

    expect(results).toEqual(['', '\n'].flatMap((last) => {
      const kept = `a<comment id="c-a1b2c3d4">b[]${entries}${last}</comment>`;
      return [
        `<h2>${kept}</h2>\n<p>cd</p>`,
        `<pre><code>${kept}</code></pre>\n<p>cd</p>`,
        `<blockquote><pre><code>${kept}</code></pre></blockquote>\n<p>cd</p>`,
      ];
    }));
  });

  it('puts an end of the selection that reaches a diagram beside it, not in its source, which does not show, also when the lines of a blockquote before it become a code block', () => {
    const results = [
      runOnMarked('<p>[ab</p>\n<pre class="mermaid">graph TD</pre>\n<p>]cd</p>', { kind: 'convert', to: BLOCK_KIND.heading2 }),
      runOnMarked('[<pre class="mermaid">graph TD</pre>\n<p>ab]</p>', { kind: 'convert', to: BLOCK_KIND.heading2 }),
      runOnMarked('<blockquote>[ab</blockquote>\n<pre class="mermaid">graph TD</pre>\n<p>]cd</p>', { kind: 'toggleCodeBlock' }),
    ];

    expect(results).toEqual([
      '<h2>[ab</h2>\n<pre class="mermaid">graph TD</pre>]\n<p>cd</p>',
      '[<pre class="mermaid">graph TD</pre>\n<h2>ab]</h2>',
      '<blockquote><pre><code>[ab</code></pre></blockquote>\n<pre class="mermaid">graph TD</pre>]\n<p>cd</p>',
    ]);
  });

  it('keeps the start of a range in its block when it is at the end of the block or in an empty one', () => {
    const results = [
      runOnMarked('<p>ab[</p>\n<p>cd]</p>', { kind: 'convert', to: BLOCK_KIND.heading2 }),
      runOnMarked('<p>[<br></p>\n<p>ab]</p>', { kind: 'toggleCodeBlock' }),
    ];

    expect(results).toEqual([
      '<h2>ab[</h2>\n<h2>cd]</h2>',
      '<pre>[<code></code></pre>\n<pre><code>ab]</code></pre>',
    ]);
  });
});

describe('block conversion at a between-blocks position', () => {
  const TABLE = '<table><tbody><tr><td>a</td></tr></tbody></table>';

  it('converting to a heading with the caret directly under the editor root right after a table turns the paragraph created right after the table into a heading with the caret inside', () => {
    const root = mountRoot(`${TABLE}\n<p>ab</p>`);
    select(createRange(root, 1, root, 1));
    const { ports } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    const anchor = window.getSelection()?.anchorNode ?? root;
    expect([changed, root.innerHTML, readElement(root, 'h2').contains(anchor)])
      .toEqual([true, `${TABLE}\n<h2><br></h2>\n<p>ab</p>`, true]);
  });

  it('converting a range whose start is at a between-blocks position creates no paragraph and changes only the blocks the range overlaps', () => {
    const root = mountRoot(`${TABLE}\n<p>ab</p>\n<p>cd</p>`);
    select(createRange(root, 1, readChildText(readElement(root, 'p'), 0), 1));
    const { ports } = createPorts(root);

    const changed = runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect([changed, root.innerHTML]).toEqual([true, `${TABLE}\n<h2>ab</h2>\n<p>cd</p>`]);
  });
});

describe('block conversion of a bare run', () => {
  it('converts the bare run when the caret is at its end, not the paragraph right after it', () => {
    const root = mountRoot('ab<p>cd</p>');
    const run = readChildText(root, 0);
    select(createRange(run, 2, run, 2));
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect(root.innerHTML).toBe('\n<h2>ab</h2><p>cd</p>');
  });

  it('converts only the bare run when the range ends at the start of the next paragraph, as triple-clicking the line selects', () => {
    const root = mountRoot('ab<p>cd</p>');
    select(createRange(readChildText(root, 0), 0, readElement(root, 'p'), 0));
    const { ports } = createPorts(root);

    runBlockOperation(ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect(root.innerHTML).toBe('\n<h2>ab</h2><p>cd</p>');
  });

  it('changes the line of a bare image to a heading and to a list with the caret directly inside the editor root on either side of the image, and keeps the caret on that side', () => {
    const operations: readonly BlockOperation[] = [
      { kind: 'convert', to: BLOCK_KIND.heading2 },
      { kind: 'toggleList', to: LIST_KIND.bullet },
    ];

    const results = operations.map((operation) => [
      runOnMarked('<p>ab</p>[]<img><p>ef</p>', operation),
      runOnMarked('<p>ab</p><img>[]<p>ef</p>', operation),
    ]);

    expect(results).toEqual([
      ['<p>ab</p>\n<h2>[]<img></h2><p>ef</p>', '<p>ab</p>\n<h2><img>[]</h2><p>ef</p>'],
      ['<p>ab</p>\n<ul><li>[]<img></li></ul><p>ef</p>', '<p>ab</p>\n<ul><li><img>[]</li></ul><p>ef</p>'],
    ]);
  });

  it('converts only the line of a bare image when the range starts right after the image and only reaches the start of the next paragraph', () => {
    const result = runOnMarked('<p>ab</p><img>[<p>]ef</p>', { kind: 'convert', to: BLOCK_KIND.heading2 });

    expect(result).toBe('<p>ab</p>\n<h2><img>[]</h2><p>ef</p>');
  });

  it('converts the line before a range too when the range starts directly inside the editor root right after that line, whether text or an image ends it', () => {
    const results = ['<p>ab</p>c<b>d</b>[<p>e]f</p>', '<p>ab</p><img>[<p>e]f</p>']
      .map((html) => runOnMarked(html, { kind: 'convert', to: BLOCK_KIND.heading2 }));

    expect(results).toEqual([
      '<p>ab</p>\n<h2>c<b>d[</b></h2><h2>e]f</h2>',
      '<p>ab</p>\n<h2><img>[</h2><h2>e]f</h2>',
    ]);
  });

  it('leaves an inline element that holds a paragraph as it is when the range starts directly inside the editor root right after that element', () => {
    const root = mountSelection('<ins><p>ab</p></ins>[<p>c]d</p>');

    runBlockOperation(createPorts(root).ports, { kind: 'convert', to: BLOCK_KIND.heading2 }, 'command');

    expect(root.innerHTML).toBe('<ins><p>ab</p></ins><h2>cd</h2>');
  });
});

describe('whether a diagram can be inserted', () => {
  it('agrees with whether inserting a diagram inserts one at a paragraph, an empty editor root, an item, a cell, a bare blockquote, a summary and a div holding a block, and changes neither the tree nor the selection', () => {
    // A case without a selector selects outside the editor root.
    const cases: readonly { readonly html: string; readonly selector?: string }[] = [
      { html: '<p>ab</p>', selector: 'p' },
      { html: '' },
      { html: '<ul><li>ab</li></ul>', selector: 'li' },
      { html: '<table><tbody><tr><td>ab</td></tr></tbody></table>', selector: 'td' },
      { html: '<blockquote>ab</blockquote>', selector: 'blockquote' },
      { html: '<details open><summary>ab</summary><p>cd</p></details>', selector: 'summary' },
      { html: '<div>ab<p>cd</p></div>', selector: 'div' },
    ];

    const results = cases.map(({ html, selector }) => {
      const root = mountRoot(html);
      if (selector === undefined) {
        selectOutside();
      } else {
        selectText(root, selector, 1, 1);
      }
      return predictAndInsertDiagram(root);
    });

    expect(results).toEqual([
      [true, true, true],
      [true, true, true],
      [true, true, true],
      [true, true, true],
      [true, true, true],
      [false, true, false],
      [false, true, false],
    ]);
  });

  it('agrees with whether inserting a diagram inserts one when the range starts directly inside the editor root: from beside a table to the title right after it, over a bare run before that title, and as a caret beside a bare run', () => {
    const table = '<table><tbody><tr><td>ab</td></tr></tbody></table>';
    // Each range starts directly inside the editor root, right before its second child.
    const cases: readonly { readonly html: string; readonly toTitle: boolean }[] = [
      { html: `${table}<details open><summary>cd</summary><p>ef</p></details>`, toTitle: true },
      { html: `${table}cd<details open><summary>ef</summary><p>gh</p></details>`, toTitle: true },
      { html: '<p>ab</p>cd', toTitle: false },
    ];

    const results = cases.map(({ html, toTitle }) => {
      const root = mountRoot(html);
      const title = toTitle ? readChildText(readElement(root, 'summary'), 0) : undefined;
      select(title === undefined ? createRange(root, 1, root, 1) : createRange(root, 1, title, 1));
      return predictAndInsertDiagram(root);
    });

    expect(results).toEqual([
      [false, true, false],
      [true, true, true],
      [true, true, true],
    ]);
  });

  it('agrees with whether inserting a diagram inserts one with the caret directly inside the editor root beside an image, in the whitespace before a bare line that an HTML comment precedes, and in a dl', () => {
    const results = [
      '<p>ab</p>[]<img>',
      '<p>ab</p>\n[]<!--x-->cd',
      '<dl><dt>a[]b</dt></dl>',
    ].map((html) => predictAndInsertDiagram(mountSelection(html)));

    expect(results).toEqual([
      [true, true, true],
      [true, true, true],
      [false, true, false],
    ]);
  });

  it('agrees with whether inserting a diagram inserts one when the range starts directly inside the editor root and ends in a title: right after an image, and right after an inline element that holds a paragraph', () => {
    const details = '<details open><summary>c]d</summary><p>ef</p></details>';

    const results = [`<p>ab</p><img>[${details}`, `<ins><p>ab</p></ins>[${details}`]
      .map((html) => predictAndInsertDiagram(mountSelection(html)));

    expect(results).toEqual([
      [true, true, true],
      [false, true, false],
    ]);
  });

  it('agrees with whether inserting a diagram inserts one when the range runs from the end of a paragraph, over a collapsible section, into a bare run', () => {
    const root = mountRoot('<p>ab</p><details open><summary>cd</summary></details>ef');
    select(createRange(readChildText(readElement(root, 'p'), 0), 2, readChildText(root, 2), 1));

    const result = predictAndInsertDiagram(root);

    expect(result).toEqual([true, true, true]);
  });

  it('agrees with whether inserting a diagram inserts one when the range ends at the start of the next block: from inside a paragraph, and from beside a table', () => {
    const table = '<table><tbody><tr><td>ab</td></tr></tbody></table>';

    const results = ['<p>[ab</p>\n<p>]cd</p>', `${table}[<p>]cd</p>`]
      .map((html) => predictAndInsertDiagram(mountSelection(html)));

    expect(results).toEqual([
      [true, true, true],
      [false, true, false],
    ]);
  });

  it('agrees with whether inserting a diagram inserts one when the range runs from a dl, a figure or an address of a cell into a bare run of the same cell, also when a title comes after that run', () => {
    const results = [
      '<dl><dt>a[b</dt></dl>c]d',
      '<figure>a[b</figure>c]d',
      '<address>a[b</address>c]d',
      '<dl><dt>a[b</dt></dl>cd<details open><summary>e]f</summary></details>',
    ].map((cell) => predictAndInsertDiagram(mountSelection(`<table><tbody><tr><td>${cell}</td></tr></tbody></table>`)));

    expect(results).toEqual([
      [true, true, true],
      [true, true, true],
      [true, true, true],
      [true, true, true],
    ]);
  });

  it('agrees with whether inserting a diagram inserts one when the range runs from a dl of a cell over a title before a bare run, only to the start of a bare run, and out of the cell to a paragraph', () => {
    const results = [
      '<table><tbody><tr><td><dl><dt>a[b</dt></dl><details open><summary>cd</summary></details>e]f</td></tr></tbody></table>',
      '<table><tbody><tr><td><dl><dt>a[b</dt></dl>]cd</td></tr></tbody></table>',
      '<table><tbody><tr><td><dl><dt>a[b</dt></dl></td></tr></tbody></table><p>c]d</p>',
    ].map((html) => predictAndInsertDiagram(mountSelection(html)));

    expect(results).toEqual([
      [false, true, false],
      [false, true, false],
      [false, true, false],
    ]);
  });

  it('agrees with whether inserting a diagram inserts one when the range runs from a dl of a cell past an empty line of the same cell, and only up to the end of that line', () => {
    const results = [
      '<dl><dt>a[b</dt></dl><br><p>]cd</p>',
      '<dl><dt>a[b</dt></dl><br>]<table><tbody><tr><td>cd</td></tr></tbody></table>',
    ].map((cell) => predictAndInsertDiagram(mountSelection(`<table><tbody><tr><td>${cell}</td></tr></tbody></table>`)));

    expect(results).toEqual([
      [true, true, true],
      [false, true, false],
    ]);
  });

  it('agrees with whether inserting a diagram inserts one when the range ends in a title that an inline element of the bare run holds, in a cell and directly in the editor root', () => {
    const results = [
      '<table><tbody><tr><td><dl><dt>a[b</dt></dl>cd<ins><details open><summary>e]f</summary></details></ins></td></tr></tbody></table>',
      'a[b<ins><details open><summary>c]d</summary></details></ins>',
    ].map((html) => predictAndInsertDiagram(mountSelection(html)));

    expect(results).toEqual([
      [false, true, false],
      [false, true, false],
    ]);
  });

  it('agrees with whether inserting a diagram inserts one when the range runs from the text of a cell or a bare blockquote into a title or a paragraph that an inline element holds, on the same line and on the next one', () => {
    const title = '<ins><details open><summary>c]d</summary></details></ins>';
    const paragraph = '<ins><p>c]d</p></ins>';
    const results = [
      `<table><tbody><tr><td>a[b${title}</td></tr></tbody></table>`,
      `<table><tbody><tr><td>a[b${paragraph}</td></tr></tbody></table>`,
      `<blockquote>a[b${title}</blockquote>`,
      `<blockquote>a[b${paragraph}</blockquote>`,
      `<blockquote>a[b<br>${title}</blockquote>`,
    ].map((html) => predictAndInsertDiagram(mountSelection(html)));

    expect(results).toEqual([
      [false, true, false],
      [true, true, true],
      [false, true, false],
      [true, true, true],
      [true, true, true],
    ]);
  });

  it('agrees with whether inserting a diagram inserts one with the caret in a title that holds a heading, a paragraph, a div, a blockquote, an item or a cell, where none goes in', () => {
    const results = TITLES_HOLDING_BLOCKS
      .map((title) => predictAndInsertDiagram(mountSelection(`<details open><summary>${title}</summary><p>cd</p></details>`)));

    expect(results).toEqual(TITLES_HOLDING_BLOCKS.map(() => [false, true, false]));
  });

  it('agrees with whether inserting a diagram inserts one when the range runs into the heading a title holds: from beside a table and from a dl of a cell, also over a bare run before that title', () => {
    const table = '<table><tbody><tr><td>ab</td></tr></tbody></table>';
    const section = '<details open><summary><h3>c]d</h3></summary><p>ef</p></details>';
    const results = [
      `${table}[${section}`,
      `<table><tbody><tr><td><dl><dt>a[b</dt></dl>${section}</td></tr></tbody></table>`,
      `${table}[gh${section}`,
      `<table><tbody><tr><td><dl><dt>a[b</dt></dl>gh${section}</td></tr></tbody></table>`,
    ].map((html) => predictAndInsertDiagram(mountSelection(html)));

    expect(results).toEqual([
      [false, true, false],
      [false, true, false],
      [true, true, true],
      [true, true, true],
    ]);
  });
});

describe('inserting where no block goes in', () => {
  const INSERTIONS: readonly BlockOperation[] = [
    { kind: 'horizontalRule' },
    { kind: 'insertTable', rows: 1, columns: 1 },
    { kind: 'insertDetails' },
    { kind: 'insertDiagram', source: 'graph TD' },
  ];

  it('changes nothing for a horizontal rule, a table, a collapsible section and a diagram with the caret in a title that holds a heading, a paragraph, a div, a blockquote, an item or a cell', () => {
    const contents = TITLES_HOLDING_BLOCKS
      .map((title) => `<details open=""><summary>${title}</summary><p>cd</p></details>`);

    const results = contents.map((html) => INSERTIONS.map((operation) => runOnMarked(html, operation)));

    expect(results).toEqual(contents.map((html) => INSERTIONS.map(() => html)));
  });

  it('changes nothing for the same insertions with a range from beside a table into the heading a title holds', () => {
    const html = '<table><tbody><tr><td>ab</td></tr></tbody></table>[<details open=""><summary><h3>c]d</h3></summary></details>';

    const results = INSERTIONS.map((operation) => runOnMarked(html, operation));

    expect(results).toEqual(INSERTIONS.map(() => html));
  });

  it('changes nothing and aborts the edit attempt for the same insertions when a title or a cell comes first in the range and bare text after it, and when bare text runs into a title that an inline element holds', () => {
    const table = '<table><tbody><tr><td>ab</td></tr></tbody></table>';
    const held = '<ins><details open=""><summary>c]d</summary></details></ins>';
    const contents = [
      `${table}[<details open=""><summary>cd</summary></details>e]f`,
      `[${table}c]d`,
      '<table><tbody><tr><td><dl><dt>a[b</dt></dl><details open=""><summary>cd</summary></details>e]f</td></tr></tbody></table>',
      `a[b${held}`,
      `<table><tbody><tr><td>a[b${held}</td></tr></tbody></table>`,
      `<blockquote>a[b${held}</blockquote>`,
    ];

    const results = contents.map((html) => INSERTIONS.map((operation) => {
      const root = mountSelection(html);
      const { ports, attempts } = createPorts(root);
      runBlockOperation(ports, operation, 'command');
      const range = readSelectionRange(root);
      return [attempts.at(-1), range === undefined ? root.innerHTML : markRange(root, range)];
    }));

    expect(results).toEqual(contents.map((html) => INSERTIONS.map(() => ['abort', html])));
  });
});
