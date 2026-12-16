import { describe, expect, it } from 'vitest';

import { isListLevelCrossingRange } from '../../webview/editing/list-range-join';
import { prepareTargetBlock } from '../../webview/editing/target-block';
import { createRange, createRoot, mountRoot, readChildText, readElement } from './helpers/format-dom';

/** Three levels: `ab` holds `cd` and `ij`, `cd` holds `ef` and `gh`, and `kl` follows `ab`. */
const THREE_LEVELS = '<ul><li>ab<ul><li>cd<ul><li>ef</li><li>gh</li></ul></li><li>ij</li></ul></li><li>kl</li></ul>';

/**
 * Returns the text node an item starts with.
 *
 * @param root The editor root.
 * @param text The text the item starts with.
 * @returns The text node.
 */
function readItemText(root: Element, text: string): Text {
  const item = [...root.querySelectorAll('li')].find((element) => element.firstChild?.textContent === text);
  if (item === undefined) {
    throw new Error(`Item not found: ${text}`);
  }
  return readChildText(item, 0);
}

/**
 * Deletes a range with Backspace or Delete over it.
 *
 * @param root The editor root.
 * @param range The range.
 * @returns The block the delete returned.
 */
function deleteRange(root: Element, range: Range): Element | undefined {
  return prepareTargetBlock(root, range, undefined, true);
}

describe('deciding a range over list levels', () => {
  it('a range from an item line into a deeper nested item of the same list tree is over list levels', () => {
    const root = createRoot(THREE_LEVELS);

    expect(isListLevelCrossingRange(createRange(readItemText(root, 'ab'), 1, readItemText(root, 'ef'), 1), root))
      .toBe(true);
  });

  it('a range between two items of the same list is not over list levels', () => {
    const root = createRoot(THREE_LEVELS);

    expect(isListLevelCrossingRange(createRange(readItemText(root, 'ef'), 1, readItemText(root, 'gh'), 1), root))
      .toBe(false);
  });

  it('a range from a paragraph into a list item is not over list levels', () => {
    const root = createRoot('<p>xy</p><ul><li>ab<ul><li>cd</li></ul></li></ul>');

    expect(isListLevelCrossingRange(createRange(readChildText(readElement(root, 'p'), 0), 1, readItemText(root, 'cd'), 1), root))
      .toBe(false);
  });

  it('a range between items of two separate list trees is not over list levels', () => {
    const root = createRoot('<ul><li>ab<ul><li>cd</li></ul></li></ul><ul><li>ef</li></ul>');

    expect(isListLevelCrossingRange(createRange(readItemText(root, 'cd'), 1, readItemText(root, 'ef'), 1), root))
      .toBe(false);
  });

  it('a range from an item line into a cell or a collapsible section inside a nested item is not over list levels', () => {
    const root = createRoot([
      '<ul><li>ab<ul><li>cd',
      '<table><tbody><tr><td>ef</td></tr></tbody></table>',
      '<details><summary>gh</summary><ul><li>ij</li></ul></details>',
      '</li></ul></li></ul>',
    ].join(''));
    const start = readItemText(root, 'ab');

    expect([
      isListLevelCrossingRange(createRange(start, 1, readChildText(readElement(root, 'td'), 0), 1), root),
      isListLevelCrossingRange(createRange(start, 1, readItemText(root, 'ij'), 1), root),
    ]).toEqual([false, false]);
  });
});

describe('joining the ends of a range over list levels', () => {
  it('joins the start line and the rest of the end line at the start level, and the items after the end go one level below the start item', () => {
    const root = mountRoot(THREE_LEVELS);
    const start = readElement(root, 'li');
    const range = createRange(readItemText(root, 'ab'), 1, readItemText(root, 'ef'), 1);

    const target = deleteRange(root, range);

    expect([root.innerHTML, target === start, [range.startContainer === start, range.startOffset, range.collapsed]])
      .toEqual(['<ul><li>af\n<ul>\n<li>gh</li>\n<li>ij</li></ul></li><li>kl</li></ul>', true, [true, 1, true]]);
  });

  it('moves what the end item held up to one level below the start item, and the items after the end item keep their level', () => {
    const root = mountRoot(THREE_LEVELS);

    deleteRange(root, createRange(readItemText(root, 'ab'), 1, readItemText(root, 'cd'), 1));

    expect(root.innerHTML).toBe('<ul><li>ad\n<ul>\n<li>ef</li>\n<li>gh</li>\n<li>ij</li></ul></li><li>kl</li></ul>');
  });

  it('joins a range ending in a shallower item at the level of the start item and removes the emptied end item', () => {
    const root = mountRoot(THREE_LEVELS);

    deleteRange(root, createRange(readItemText(root, 'gh'), 1, readItemText(root, 'kl'), 1));

    expect(root.innerHTML).toBe('<ul><li>ab<ul><li>cd<ul><li>ef</li><li>gl</li></ul></li></ul></li></ul>');
  });

  it('a join that leaves nothing visible returns the editor root to one empty paragraph', () => {
    const root = mountRoot('<ul><li>ab<ul><li>cd</li></ul></li></ul>');

    const target = deleteRange(root, createRange(readItemText(root, 'ab'), 0, readItemText(root, 'cd'), 2));

    expect([root.innerHTML, target?.localName]).toEqual(['<p><br></p>', 'p']);
  });
});

describe('deleting the whole line of an item', () => {
  it('removes an item whose nested list is of the same kind and moves the nested items into its list', () => {
    const root = mountRoot('<ul><li>ab<ul><li>cd</li><li>ef</li></ul></li><li>gh</li></ul>');
    const range = createRange(readItemText(root, 'ab'), 0, readItemText(root, 'cd'), 0);

    deleteRange(root, range);

    expect([root.innerHTML, range.startContainer.textContent, range.startOffset])
      .toEqual(['<ul>\n<li>cd</li>\n<li>ef</li>\n<li>gh</li></ul>', 'cd', 0]);
  });

  it('splits the list of an item whose nested list is of another kind around the lifted list, and the tail keeps counting', () => {
    const root = mountRoot('<ol><li>ab</li><li>cd<ul><li>ef</li></ul></li><li>gh</li></ol>');

    deleteRange(root, createRange(readItemText(root, 'cd'), 0, readItemText(root, 'ef'), 0));

    expect(root.innerHTML).toBe('<ol><li>ab</li></ol>\n<ul><li>ef</li></ul>\n<ol start="2"><li>gh</li></ol>');
  });

  it('leaves the emptied line of an item without nested items', () => {
    const root = mountRoot('<ul><li>ab<ul><li>cd</li></ul></li><li>ef</li></ul>');

    deleteRange(root, createRange(readItemText(root, 'cd'), 0, readItemText(root, 'ef'), 0));

    expect(root.innerHTML).toBe('<ul><li>ab<ul><li><br></li></ul></li><li>ef</li></ul>');
  });

  it('empties only the line of an item with a nested list when content replaces the line, and the range moves to the start of the line', () => {
    const root = mountRoot('<ul><li>ab<ul><li>cd</li></ul></li></ul>');
    const item = readElement(root, 'li');
    const range = createRange(readItemText(root, 'ab'), 0, readItemText(root, 'cd'), 0);

    prepareTargetBlock(root, range, undefined, false);

    expect([root.innerHTML, [range.startContainer === item, range.startOffset, range.collapsed]])
      .toEqual(['<ul><li><br><ul><li>cd</li></ul></li></ul>', [true, 0, true]]);
  });
});
