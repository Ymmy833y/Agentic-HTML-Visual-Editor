import { COMMENT_TAG_NAME } from '../../common/index';
import { placeCaret, readSelectionRange } from './caret';
import { findFirstBlockChild, findItemLineAt, isAtItemLineStart, readListKind } from './list-structure';
import type { ItemLine } from './list-structure';

// Trailing whitespace of the text that ends a line. It only lays out the source before the nested list, so the caret
// goes before it; typing after it would show the newline as a space.
const TRAILING_WHITESPACE_PATTERN = /[\t\n\f\r ]+$/u;

// Element names of comment entries (body and replies). They are shown only in the popup, so the end of a line is never
// inside them.
const ENTRY_TAG_NAMES: ReadonlySet<string> = new Set([COMMENT_TAG_NAME.body, COMMENT_TAG_NAME.reply]);

/** A position: a node and an offset in it. */
interface CaretPoint {
  readonly container: Node;
  readonly offset: number;
}

/**
 * Attaches the receiver that corrects a click to the right of the line of an item with a nested list.
 *
 * The editor root stays the same element even across a tree swap, so this is called once, on a successful mount.
 *
 * @param root The editor root.
 */
export function attachListReceivers(root: HTMLElement): void {
  root.addEventListener('click', (event) => {
    moveCaretToClickedLineEnd(root, event);
  });
}

/**
 * Moves the caret to the end of the line of an item with a nested list when a click to the right of the line has put
 * it at the start of the line.
 *
 * Chromium puts the caret at the start of such a line when the click lands past its last character, though it puts it
 * at the end for any other line; what is typed next would go to the start. The click on the marker, to the left of the
 * line, is left as it is.
 *
 * @param root The editor root.
 * @param event The click.
 */
function moveCaretToClickedLineEnd(root: Element, event: MouseEvent): void {
  if (event.button !== 0 || event.detail !== 1 || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) {
    return;
  }
  const range = readSelectionRange(root);
  if (range === undefined || !range.collapsed) {
    return;
  }
  const line = findItemLineAt(range.startContainer, range.startOffset, root);
  if (line === undefined || line.block !== undefined || !hasNestedList(line.item) || !isAtItemLineStart(range, line)) {
    return;
  }
  const end = findLineEnd(line);
  if (end === undefined) {
    return;
  }

  // Only a click past the last row of the line text is corrected; a click on the text itself keeps the caret the
  // browser placed.
  const text = root.ownerDocument.createRange();
  text.setStart(line.item, 0);
  text.setEnd(end.container, end.offset);
  const rows = text.getClientRects();
  const last = rows.item(rows.length - 1);
  if (last === null || event.clientX <= last.right || event.clientY < last.top || event.clientY > last.bottom) {
    return;
  }
  placeCaret(end.container, end.offset);
}

/**
 * Determines whether an item has a nested list.
 *
 * @param item The item.
 * @returns `true` when a child of the item is a `ul` or `ol`.
 */
function hasNestedList(item: Element): boolean {
  return [...item.children].some((child) => readListKind(child) !== undefined);
}

/**
 * Returns the end of the text of an item line whose own content is the line.
 *
 * @param line The item line.
 * @returns The position right after the last character or image of the line, before trailing whitespace and line
 *   breaks, or `undefined` for a line with nothing in it.
 */
function findLineEnd(line: ItemLine): CaretPoint | undefined {
  const nodes = [...line.item.childNodes];
  const boundary = findFirstBlockChild(line.item);
  const end = boundary === undefined ? nodes.length : nodes.indexOf(boundary);
  for (let index = end - 1; index >= 0; index -= 1) {
    const point = findLastPoint(nodes[index]);
    if (point !== undefined) {
      return point;
    }
  }
  return undefined;
}

/**
 * Returns the position right after the last visible content of a node.
 *
 * @param node The node, or `undefined` for none.
 * @returns The position: at the end of the last text, without its trailing whitespace, or right after an image.
 *   `undefined` when the node shows nothing but whitespace and line breaks.
 */
function findLastPoint(node: Node | undefined): CaretPoint | undefined {
  if (node instanceof Text) {
    const length = node.data.replace(TRAILING_WHITESPACE_PATTERN, '').length;
    return length === 0 ? undefined : { container: node, offset: length };
  }
  if (!(node instanceof Element) || ENTRY_TAG_NAMES.has(node.localName)) {
    return undefined;
  }
  if (node.localName === 'img') {
    const parent = node.parentNode;
    return parent === null ? undefined : { container: parent, offset: [...parent.childNodes].indexOf(node) + 1 };
  }
  for (let child = node.lastChild; child !== null; child = child.previousSibling) {
    const point = findLastPoint(child);
    if (point !== undefined) {
      return point;
    }
  }
  return undefined;
}
