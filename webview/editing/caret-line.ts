import { COMMENT_TAG_NAME } from '../../common/index';
import { BLOCK_DISPLAY_TAG_NAMES } from '../document/editing-artifact';
import type { NodeBoundary } from '../selection/selection-position';
import { containsNode, findBlock, isInsidePre } from './block';
import { hasVisibleContent, placeCaret } from './caret';

/** Form controls. They are drawn without any text, so like an image they already give their line a height. */
export const FORM_CONTROL_SELECTOR = 'input, meter, progress, select, textarea';

/**
 * Doubles the break that ends the line right above a range, for the time the range is deleted.
 *
 * An empty line above the range is a single break. When the delete takes all the text after it, the block holds nothing
 * else and looks like an empty block, so the delete would take the break for the placeholder and the line would be gone.
 * A block with two breaks does not look empty.
 *
 * @param root The editor root.
 * @param range The range to delete. It still covers the same content afterward.
 * @returns The added break, to remove once the range is deleted. `undefined` when no line above the range is in its
 *   block. A break with nothing visible after it is a placeholder, not the end of a line.
 */
export function doubleBreakAbove(root: Element, range: Range): Element | undefined {
  const line = readLineAt(root, { container: range.startContainer, offset: range.startOffset });
  const above = line?.startContainer.childNodes[line.startOffset - 1];
  if (line === undefined || !(above instanceof Element) || above.localName !== 'br' || isBlank(line)) {
    return undefined;
  }
  const added = root.ownerDocument.createElement('br');
  above.before(added);
  return added;
}

/**
 * Keeps the caret line as an empty line when a delete has left nothing visible on it.
 *
 * An emptied format element, a bookmark or the text of the line before keeps the block from counting as empty, so the
 * block gets no placeholder: the line then has no height, and the next character lands on a neighboring line. Deleting
 * the characters one at a time leaves an empty line instead, because the browser takes out the elements it empties and
 * the whitespace on the line, and puts a break there. This gives the same result, so elements that held an end of the
 * range go whatever their attributes, and elements that were already empty stay.
 *
 * @param root The editor root.
 * @param range The collapsed range the delete has left. Moved right before the placeholder together with the caret.
 * @param rangeEnds The elements that held an end of the range before the delete.
 */
export function keepEmptiedLine(root: Element, range: Range, rangeEnds: ReadonlySet<Element>): void {
  const block = findBlock(range.startContainer, root);
  const line = readLineAt(root, { container: range.startContainer, offset: range.startOffset });
  if (block === undefined || line === undefined || !isBlank(line)) {
    return;
  }
  if (block.localName === 'td' || block.localName === 'th') {
    const content = root.ownerDocument.createRange();
    content.selectNodeContents(block);
    // The table keeps the height of a cell without content, so a break there would only be written to the file.
    if (isBlank(content)) {
      return;
    }
  }

  // Taking a node out shrinks the live range of the line, so the nodes are collected before the first one goes.
  const emptied = new Set([...rangeEnds].filter((element) => root.contains(element) && containsNode(line, element)));
  // Deleting the characters one by one takes the whitespace of the HTML source away as well. Left after the
  // placeholder, it would show as a space once the author types here and joins the next block to this line.
  for (const text of readWhitespace(line, emptied)) {
    text.remove();
  }
  for (const element of emptied) {
    element.replaceWith(...element.childNodes);
  }

  // The next character must go after a bookmark, or it would push the place that links jump to down the line.
  let last: ChildNode | undefined;
  let next: ChildNode | null = range.startContainer.childNodes[range.startOffset] ?? null;
  while (isInLine(next)) {
    last = next;
    next = next.nextSibling;
  }
  const placeholder = root.ownerDocument.createElement('br');
  if (last === undefined) {
    range.insertNode(placeholder);
  } else {
    last.after(placeholder);
  }
  range.setStartBefore(placeholder);
  range.collapse(true);
  placeCaret(range.startContainer, range.startOffset);
}

/**
 * Returns the part of a block that is on the same line as a position. Changes neither the tree nor the selection.
 *
 * The line is the part of the run after the last break before the position: the content of block children, such as the
 * nested list of an item, and the text before a break are on other lines. A break after the position stays in the
 * range, because it already gives the line its height. Inside `pre`, line breaks in the text separate the lines, so no
 * line is returned there.
 *
 * @param root The editor root.
 * @param position The position.
 * @returns The range of the line. `undefined` inside `pre` or when there is no run at the position.
 */
export function readLineAt(root: Element, position: NodeBoundary): Range | undefined {
  if (isInsidePre(position.container, root)) {
    return undefined;
  }
  const run = readRunAt(findBlock(position.container, root) ?? root, position);
  const first = run.at(0);
  const last = run.at(-1);
  if (first === undefined || last === undefined) {
    return undefined;
  }
  const line = root.ownerDocument.createRange();
  line.setStartBefore(first);
  line.setEnd(position.container, position.offset);
  const previous = run.flatMap((node) => readLineBreaks(node)).filter((element) => containsNode(line, element)).at(-1);
  if (previous !== undefined) {
    line.setStartAfter(previous);
  }
  line.setEndAfter(last);
  return line;
}

/**
 * Returns whether a range shows nothing. Changes neither the tree nor the selection.
 *
 * @param range The range, outside `pre`.
 * @returns `true` when it holds no text, image, break, comment annotation or form control.
 */
function isBlank(range: Range): boolean {
  const content = range.cloneContents();
  return !hasVisibleContent(content, false) && content.querySelector(FORM_CONTROL_SELECTOR) === null;
}

/**
 * Returns the whitespace of a blank line, in document order. Changes neither the tree nor the selection.
 *
 * Whitespace in an element that stays on the line, such as the indentation in an `svg`, is not the whitespace of the line.
 *
 * @param line The range of the line.
 * @param emptied The elements on the line that do not stay.
 * @returns The text nodes, including empty ones.
 */
function readWhitespace(line: Range, emptied: ReadonlySet<Element>): Text[] {
  const walker = document.createTreeWalker(line.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement;
    const stays = parent !== null && containsNode(line, parent) && !emptied.has(parent);
    if (node instanceof Text && containsNode(line, node) && !stays) {
      texts.push(node);
    }
  }
  return texts;
}

/**
 * Returns the line breaks in a node of a run, in document order. Changes neither the tree nor the selection.
 *
 * Breaks in entries are left out, because entries are not displayed and their breaks end no line.
 *
 * @param node The node of the run.
 * @returns The `br` elements.
 */
function readLineBreaks(node: ChildNode): Element[] {
  if (!(node instanceof Element)) {
    return [];
  }
  const breaks: Element[] = node.localName === 'br' ? [node] : [...node.querySelectorAll('br')];
  return breaks.filter((element) => element.closest(`${COMMENT_TAG_NAME.body}, ${COMMENT_TAG_NAME.reply}`) === null);
}

/**
 * Returns the run of the block's children around a position, in document order. Changes neither the tree nor the selection.
 *
 * A child displayed as a block, such as a nested list or a `summary`, ends the run.
 *
 * @param block The block holding the position, or the editor root.
 * @param position The position.
 * @returns The nodes of the run. Empty when no child at the position belongs in a run.
 */
function readRunAt(block: Element, position: NodeBoundary): ChildNode[] {
  let member: ChildNode | null;
  if (position.container === block) {
    const before = block.childNodes[position.offset - 1] ?? null;
    member = isInLine(before) ? before : block.childNodes[position.offset] ?? null;
  } else {
    member = [...block.childNodes].find((child) => child.contains(position.container)) ?? null;
  }
  if (!isInLine(member)) {
    return [];
  }
  let first = member;
  while (isInLine(first.previousSibling)) {
    first = first.previousSibling;
  }
  const run: ChildNode[] = [];
  for (let current: ChildNode | null = first; isInLine(current); current = current.nextSibling) {
    run.push(current);
  }
  return run;
}

/**
 * Returns whether a node stays on the line of the text beside it.
 *
 * Ensuring a target ends a bare run at an HTML comment and at an element that is not phrasing content, such as `font`.
 * Here both belong in the run: they are displayed without starting a line of their own.
 *
 * @param node The node to inspect.
 * @returns `true` for any node other than an element displayed as a block.
 */
function isInLine(node: ChildNode | null): node is ChildNode {
  return node !== null && !(node instanceof Element && BLOCK_DISPLAY_TAG_NAMES.has(node.localName));
}
