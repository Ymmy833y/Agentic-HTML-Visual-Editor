import { describe, expect, it } from 'vitest';

import { collectTargetBlocks } from '../../webview/editing/block-collect';
import { LIST_KIND } from '../../webview/editing/list-structure';
import {
  collectCreationBlocks,
  collectSelectedItems,
  decideListRewrite,
  isListableBlock,
  readListKindAt,
} from '../../webview/editing/list-target';
import type { ListOperation } from '../../webview/editing/list-target';
import { createRange, createRoot, mountRoot, readChildText, readElement, select } from './helpers/format-dom';

/**
 * Creates a collapsed range placed in the text that is the first child of an element.
 *
 * @param root The editor root.
 * @param selector The selector of the element holding the text.
 * @param offset The offset within the text.
 * @returns The collapsed range.
 */
function createCaret(root: Element, selector: string, offset: number): Range {
  const text = readChildText(readElement(root, selector), 0);
  return createRange(text, offset, text, offset);
}

/**
 * Creates a range spanning between the texts that are the first children of two elements.
 *
 * @param root The editor root.
 * @param start The selector of the start element and the offset.
 * @param end The selector of the end element and the offset.
 * @returns The range.
 */
function createSpan(
  root: Element,
  start: readonly [string, number],
  end: readonly [string, number],
): Range {
  return createRange(
    readChildText(readElement(root, start[0]), 0),
    start[1],
    readChildText(readElement(root, end[0]), 0),
    end[1],
  );
}

/**
 * Finds the target blocks from a range and decides the mode and its targets.
 *
 * @param root The editor root.
 * @param operation The list operation.
 * @param range The range.
 * @returns The mode and its targets.
 */
function decide(root: Element, operation: ListOperation, range: Range): ReturnType<typeof decideListRewrite> {
  return decideListRewrite(operation, collectTargetBlocks(root, range), range, root);
}

describe('deciding the mode and targets', () => {
  it('a toggle unwraps the target items when the owning item\'s list already has the target kind', () => {
    const root = createRoot('<ul><li>a</li><li>b</li></ul>');

    expect(decide(root, { kind: 'toggleList', to: LIST_KIND.bullet }, createCaret(root, 'li', 0)))
      .toEqual({ mode: 'unwrap', groups: [[readElement(root, 'li')]] });
  });

  it('a toggle switches the kind of the owning item\'s list when it differs from the target kind', () => {
    const root = createRoot('<ul><li>a</li></ul>');

    expect(decide(root, { kind: 'toggleList', to: LIST_KIND.ordered }, createCaret(root, 'li', 0)))
      .toEqual({ mode: 'switch', lists: [readElement(root, 'ul')], to: LIST_KIND.ordered });
  });

  it('a toggle creates when there is no owning item, and a create operation creates even when there is one', () => {
    const outside = createRoot('<p>a</p>');
    const inside = createRoot('<ul><li>a<p>b</p></li></ul>');

    expect([
      decide(outside, { kind: 'toggleList', to: LIST_KIND.bullet }, createCaret(outside, 'p', 0)),
      decide(inside, { kind: 'createList', to: LIST_KIND.bullet }, createCaret(inside, 'p', 0)),
    ]).toEqual([
      { mode: 'create', blocks: [readElement(outside, 'p')], to: LIST_KIND.bullet },
      { mode: 'create', blocks: [readElement(inside, 'p')], to: LIST_KIND.bullet },
    ]);
  });

  it('a toggle and a create operation create from the paragraphs of a blockquote when the range ends at the start of the paragraph after it', () => {
    const root = createRoot('<blockquote><p id="a">a</p><p id="b">b</p></blockquote><p id="c">c</p>');
    const blocks = [readElement(root, '#a'), readElement(root, '#b')];
    const range = createSpan(root, ['#a', 0], ['#c', 0]);
    const operations: readonly ListOperation[] = [
      { kind: 'toggleList', to: LIST_KIND.bullet },
      { kind: 'createList', to: LIST_KIND.bullet },
    ];

    const decided = operations.map((operation) => decideListRewrite(operation, blocks, range, root));

    expect(decided).toEqual(operations.map(() => ({ mode: 'create', blocks, to: LIST_KIND.bullet })));
  });

  it('a toggle creates from a block of the owning item that is not its line', () => {
    const root = createRoot('<ul><li>a<p>b</p></li></ul>');

    expect(decide(root, { kind: 'toggleList', to: LIST_KIND.bullet }, createCaret(root, 'p', 0)))
      .toEqual({ mode: 'create', blocks: [readElement(root, 'p')], to: LIST_KIND.bullet });
  });

  it('a toggle acts on the item from a heading, div or blockquote that is its first child, as from its line', () => {
    const roots = ['h2', 'div', 'blockquote'].map((name) => createRoot(`<ul><li><${name}>a</${name}></li></ul>`));
    const toggle: ListOperation = { kind: 'toggleList', to: LIST_KIND.bullet };

    expect(roots.map((root) => decide(root, toggle, createCaret(root, 'li > *', 1))))
      .toEqual(roots.map((root) => ({ mode: 'unwrap', groups: [[readElement(root, 'li')]] })));
  });

  it('a toggle unwraps every selected item, deepest group first, when all their lists have the target kind', () => {
    const root = createRoot('<ul><li id="a">a<ul><li id="b">b</li></ul></li><li id="c">c</li></ul>');

    expect(decide(root, { kind: 'toggleList', to: LIST_KIND.bullet }, createSpan(root, ['#a', 0], ['#c', 1])))
      .toEqual({ mode: 'unwrap', groups: [[readElement(root, '#b')], [readElement(root, '#a'), readElement(root, '#c')]] });
  });

  it('a toggle switches every list of the selected items when one of them has another kind', () => {
    const root = createRoot('<ol id="o"><li id="a">a<ul id="n"><li id="b">b</li></ul></li></ol>');

    expect(decide(root, { kind: 'toggleList', to: LIST_KIND.ordered }, createSpan(root, ['#a', 0], ['#b', 1])))
      .toEqual({ mode: 'switch', lists: [readElement(root, '#o'), readElement(root, '#n')], to: LIST_KIND.ordered });
  });

  it('indent and outdent have no target when there is no owning item', () => {
    const root = createRoot('<p>a</p>');
    const range = createCaret(root, 'p', 0);

    expect([
      decide(root, { kind: 'indentList' }, range),
      decide(root, { kind: 'outdentList' }, range),
    ]).toEqual([{ mode: 'none' }, { mode: 'none' }]);
  });

  it('indent and outdent move one group per list in document order', () => {
    const root = createRoot('<ul><li id="a">a<ul><li id="b">b</li><li id="c">c</li></ul></li><li id="d">d</li></ul>');
    const range = createSpan(root, ['#c', 0], ['#d', 1]);
    const groups = [[readElement(root, '#c')], [readElement(root, '#d')]];

    expect([
      decide(root, { kind: 'indentList' }, range),
      decide(root, { kind: 'outdentList' }, range),
    ]).toEqual([{ mode: 'indent', groups }, { mode: 'outdent', groups }]);
  });

  it('indent and outdent leave out a group inside an item of an earlier group, which moves along with it', () => {
    const root = createRoot('<ul><li id="a">a</li><li id="b">b<ul><li id="c">c</li></ul></li><li id="d">d</li></ul>');

    expect(decide(root, { kind: 'outdentList' }, createSpan(root, ['#b', 0], ['#d', 1])))
      .toEqual({ mode: 'outdent', groups: [[readElement(root, '#b'), readElement(root, '#d')]] });
  });

  it('indent from a block of the owning item that is not its line moves the owning item', () => {
    const root = createRoot('<ul><li id="a">a</li><li id="b">b<p>p</p></li></ul>');

    expect(decide(root, { kind: 'indentList' }, createCaret(root, 'p', 0)))
      .toEqual({ mode: 'indent', groups: [[readElement(root, '#b')]] });
  });
});

describe('selected items', () => {
  it('returns the items whose line the range is on, at any level, leaving out a line the range ends at the start of', () => {
    const root = createRoot('<ul><li id="a">a<ul><li id="b">b</li></ul></li><li id="c">c</li><li id="d">d</li></ul>');
    const owning = readElement(root, '#a');

    expect([
      collectSelectedItems(owning, createSpan(root, ['#a', 0], ['#c', 1]), root),
      collectSelectedItems(owning, createSpan(root, ['#a', 0], ['#c', 0]), root),
    ]).toEqual([
      [owning, readElement(root, '#b'), readElement(root, '#c')],
      [owning, readElement(root, '#b')],
    ]);
  });

  it('includes an empty line between the ends', () => {
    const root = createRoot('<ul><li id="a">a</li><li id="e"><br></li><li id="c">c</li></ul>');
    const owning = readElement(root, '#a');

    expect(collectSelectedItems(owning, createSpan(root, ['#a', 0], ['#c', 1]), root))
      .toEqual([owning, readElement(root, '#e'), readElement(root, '#c')]);
  });

  it('with a caret, returns the item whose line holds it, and nothing in a block of the item that is not the line', () => {
    const root = createRoot('<ul><li id="a">a<p>p</p></li></ul>');
    const owning = readElement(root, '#a');

    expect([
      collectSelectedItems(owning, createCaret(root, '#a', 0), root),
      collectSelectedItems(owning, createCaret(root, 'p', 0), root),
    ]).toEqual([[owning], []]);
  });

  it('takes a heading that is the first child of an item as its line at either end of the range', () => {
    const root = createRoot('<ul><li id="a"><h2>a</h2></li><li id="b"><h2>b</h2></li></ul>');
    const owning = readElement(root, '#a');

    expect([
      collectSelectedItems(owning, createCaret(root, '#a > h2', 1), root),
      collectSelectedItems(owning, createSpan(root, ['#a > h2', 0], ['#b > h2', 0]), root),
    ]).toEqual([[owning], [owning]]);
  });

  it('leaves out the items in a cell, a collapsible section and the entries of a comment, and those of another list', () => {
    const root = createRoot(
      '<ul><li id="a">a<comment>t<comment-body><ul><li>b</li></ul></comment-body>'
      + '<comment-reply><ul><li>r</li></ul></comment-reply></comment>'
      + '<table><tbody><tr><td><ul><li>t</li></ul></td></tr></tbody></table>'
      + '<details open><summary>s</summary><ul><li>d</li></ul></details></li><li id="c">c</li></ul>'
      + '<ul><li id="o">o</li></ul>',
    );
    const owning = readElement(root, '#a');

    expect(collectSelectedItems(owning, createSpan(root, ['#a', 0], ['#o', 1]), root))
      .toEqual([owning, readElement(root, '#c')]);
  });

  it('includes the items of a list inside a blockquote in an item', () => {
    const root = createRoot(
      '<ul><li id="a">a<blockquote><ul><li id="q">q</li></ul></blockquote></li><li id="c">c</li></ul>',
    );
    const owning = readElement(root, '#a');

    expect(collectSelectedItems(owning, createSpan(root, ['#a', 0], ['#c', 1]), root))
      .toEqual([owning, readElement(root, '#q'), readElement(root, '#c')]);
  });
});

describe('creation blocks', () => {
  it('a range within a single heading, div or bare blockquote targets that block', () => {
    const root = createRoot('<h2>a</h2><div>b</div><blockquote>c</blockquote>');

    expect(['h2', 'div', 'blockquote'].map((selector) => {
      const range = createCaret(root, selector, 0);
      return collectCreationBlocks(collectTargetBlocks(root, range), range);
    })).toEqual([[readElement(root, 'h2')], [readElement(root, 'div')], [readElement(root, 'blockquote')]]);
  });

  it('a range spanning several blocks targets only the paragraphs, headings and divs directly under the range parent, not the inside of spanned tables and blockquotes', () => {
    const root = createRoot(
      '<p id="a">a</p><table><tbody><tr><td><p>t</p></td></tr></tbody></table>'
      + '<blockquote>q</blockquote><h2>h</h2><div>d</div>',
    );
    const range = createSpan(root, ['#a', 0], ['div', 1]);

    expect(collectCreationBlocks(collectTargetBlocks(root, range), range))
      .toEqual([readElement(root, '#a'), readElement(root, 'h2'), readElement(root, 'div')]);
  });

  it('a range within only a code block, summary or cell has no target', () => {
    const root = createRoot(
      '<pre><code>c</code></pre><details><summary>s</summary></details>'
      + '<table><tbody><tr><td>t</td></tr></tbody></table>',
    );

    expect(['code', 'summary', 'td'].map((selector) => {
      const range = createCaret(root, selector, 0);
      return collectCreationBlocks(collectTargetBlocks(root, range), range);
    })).toEqual([[], [], []]);
  });

  it('a paragraph that is an item line, a code block, and a blockquote with paragraph children are not listable', () => {
    const root = createRoot('<ul><li><p>a</p></li></ul><pre><code>c</code></pre><blockquote><p>q</p></blockquote>');

    expect(['li > p', 'pre', 'blockquote'].map((selector) => isListableBlock(readElement(root, selector))))
      .toEqual([false, false, false]);
  });
});

describe('querying the list kind', () => {
  it('returns "none" when there is no selection or the selection is outside the editor root', () => {
    const root = mountRoot('<ul><li>a</li></ul>');
    window.getSelection()?.removeAllRanges();
    const withoutSelection = readListKindAt(root);
    const outside = document.createElement('p');
    outside.textContent = 'x';
    document.body.append(outside);
    select(createRange(readChildText(outside, 0), 0, readChildText(outside, 0), 1));

    expect([withoutSelection, readListKindAt(root)]).toEqual([undefined, undefined]);
  });

  it('returns ordered on the line of a numbered list item, and "none" in a paragraph that is not the line and in a cell inside the item', () => {
    const root = mountRoot('<ol><li>a<p>p</p><table><tbody><tr><td>t</td></tr></tbody></table></li></ol>');
    select(createCaret(root, 'li', 0));
    const onLine = readListKindAt(root);
    select(createCaret(root, 'p', 0));
    const inParagraph = readListKindAt(root);
    select(createCaret(root, 'td', 0));

    expect([onLine, inParagraph, readListKindAt(root)]).toEqual([LIST_KIND.ordered, undefined, undefined]);
  });

  it('returns the kind of the list in a heading that is the first child of an item', () => {
    const root = mountRoot('<ol><li><h2>a</h2></li></ol>');
    select(createCaret(root, 'h2', 1));

    expect(readListKindAt(root)).toBe(LIST_KIND.ordered);
  });

  it('returns the kind shared by the lists of all the selected items, and "none" when they differ', () => {
    const same = mountRoot('<ul><li id="a">a<ul><li id="b">b</li></ul></li></ul>');
    select(createSpan(same, ['#a', 0], ['#b', 1]));
    const shared = readListKindAt(same);
    const mixed = mountRoot('<ol><li id="a">a<ul><li id="b">b</li></ul></li></ol>');
    select(createSpan(mixed, ['#a', 0], ['#b', 1]));

    expect([shared, readListKindAt(mixed)]).toEqual([LIST_KIND.bullet, undefined]);
  });
});
