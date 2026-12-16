import { appendBlock, BLOCK_SEPARATOR_TEXT, fillPlaceholder, findBlock, isHtmlWhitespaceOnly } from './block';
import type { BlockRewriteProgress } from './block-format';
import { findMergeCandidate, removeWithSeparator } from './block-merge';
import type { MergePoint } from './block-merge';
import { hasVisibleContent, placeCaret } from './caret';
import { insertAtGap } from './list-convert';
import { moveOwnContent } from './list-delete';
import { mergeCreatedLists, moveItems } from './list-merge';
import { removeEmptyList, splitListAround } from './list-split';
import {
  collectFollowingItems,
  collectItemPath,
  findFirstBlockChild,
  findItemLineAt,
  findListTreeRoot,
  findParentItem,
  isAtItemLineStart,
  isItemOrList,
  readItemLine,
  readListKind,
} from './list-structure';
import type { ItemLine } from './list-structure';
import { isStructureCrossingRange } from './structure-boundary';

// Trailing whitespace of the text that ends a line. It only lays out the source before the nested list, so a delete of
// the line keeps it.
const TRAILING_WHITESPACE_PATTERN = /[\t\n\f\r ]+$/u;

/**
 * What a range delete over list levels has left to do once the range is deleted, read before the delete.
 *
 * A range over exactly one item line is a whole line. Any other range over list levels joins its two ends into one line.
 */
export type ListRangeJoin = LineJoin | WholeLine;

/** Joining the ends of a range over list levels into the line of the start item. */
interface LineJoin {
  readonly kind: 'join';
  /** The item line the range starts in. */
  readonly start: ItemLine;
  /** The item line the range ends in. */
  readonly end: ItemLine;
  /** The items whose lines the range covers up to its end, from the end item outward. */
  readonly chain: readonly ChainItem[];
  /** The start item and the items it is in, outermost first: the item of level n is at index n - 1. */
  readonly startPath: readonly Element[];
  /** Whether the start item holds the end item. */
  readonly startHoldsEnd: boolean;
}

/** A range over exactly one item line: from the start of the line to the start of the next line. */
interface WholeLine {
  readonly kind: 'line';
  /** The item line. */
  readonly line: ItemLine;
  /** Whether the item goes together with its line, its nested lists going one level up. */
  readonly dissolve: boolean;
}

/** An item whose line the range covers up to its end, and where it was before the delete. */
interface ChainItem {
  /** The item. */
  readonly item: Element;
  /** The list the item was in. */
  readonly list: Element;
  /** The level of the item: how many items it is in, counting itself. */
  readonly level: number;
}

/**
 * Determines whether a range is over list levels. Changes neither the tree nor the selection.
 *
 * Both ends are in item lines of the same list tree, in items that are neither the same item nor items of the same
 * list. The browser's default replacement over such a range leaves the items between the ends without a line, each
 * showing its marker on the line of its first nested item.
 *
 * @param range The selection range.
 * @param root The editor root.
 * @returns `true` for a range over list levels. `false` for a collapsed range or a structure-crossing range.
 */
export function isListLevelCrossingRange(range: Range, root: Element): boolean {
  return readCrossing(range, root) !== undefined;
}

/**
 * Reads what a range delete over list levels has to do once the range is deleted. Changes neither the tree nor the
 * selection.
 *
 * Once the range is deleted, there is no telling which items it crossed or whether it was a whole line.
 *
 * @param range The range to delete.
 * @param root The editor root.
 * @param pureDelete Whether the delete is all the operation does (a range delete with Backspace or Delete, or a cut).
 *   Only a pure delete takes the item of a whole line, since typed or pasted content goes into the line.
 * @returns What is left to do, or `undefined` when the range is not over list levels.
 */
export function readListRangeJoin(range: Range, root: Element, pureDelete: boolean): ListRangeJoin | undefined {
  const crossing = readCrossing(range, root);
  if (crossing === undefined) {
    return undefined;
  }
  const { start, end } = crossing;
  if (isWholeLine(range, start, end)) {
    return { kind: 'line', line: start, dissolve: pureDelete && holdsOnlyLists(start) };
  }
  return {
    kind: 'join',
    start,
    end,
    chain: collectChain(end.item, start.item),
    startPath: collectItemPath(start.item),
    startHoldsEnd: start.item.contains(end.item),
  };
}

/**
 * Narrows the range of a whole line to the content of the line, so the line below it is left as it is.
 *
 * Whitespace after the content stays, as it only lays out the source before a nested list.
 *
 * @param range The range of a whole line. Its start is at the start of the line.
 * @param line The item line.
 */
export function narrowToItemLine(range: Range, line: ItemLine): void {
  const end = readLineEnd(line);
  if (range.comparePoint(end.container, end.offset) < 0) {
    range.collapse(true);
    return;
  }
  range.setEnd(end.container, end.offset);
}

/**
 * Finishes a range delete over list levels, after the range has been deleted.
 *
 * A join moves the rest of the end line to the end of the start line. The items whose lines the range covered go, and
 * what they held, together with the items after them, moves to the level it had, or one level below the start item
 * when that is shallower, keeping its nested items. Left in place, each of those items would show its marker on the
 * line of its first nested item. A whole line keeps its emptied line, or, when its item goes with it, lifts the nested
 * lists one level, keeping their kind.
 *
 * @param join What was read before the delete.
 * @param range The range after the delete. Moves to where the caret goes.
 * @param root The editor root.
 * @param target The block the range delete returned.
 * @returns The block that becomes the target of subsequent operations.
 */
export function applyListRangeJoin(join: ListRangeJoin, range: Range, root: Element, target: Element): Element {
  return join.kind === 'line' ? finishWholeLine(join, range, root, target) : finishJoin(join, range, target);
}

/**
 * Returns the ends of a range over list levels.
 *
 * @param range The selection range.
 * @param root The editor root.
 * @returns The item lines of both ends, or `undefined` when the range is not over list levels.
 */
function readCrossing(range: Range, root: Element): { start: ItemLine; end: ItemLine } | undefined {
  if (range.collapsed || isStructureCrossingRange(range, root)) {
    return undefined;
  }
  const start = findItemLineAt(range.startContainer, range.startOffset, root);
  const end = findItemLineAt(range.endContainer, range.endOffset, root);
  if (start === undefined || end === undefined || start.item.parentElement === end.item.parentElement) {
    return undefined;
  }
  return findListTreeRoot(start.item) === findListTreeRoot(end.item) ? { start, end } : undefined;
}

/**
 * Determines whether a range covers exactly one item line: from the start of the line to the start of the next one.
 *
 * Triple-clicking a line selects this range.
 *
 * @param range The range.
 * @param start The item line the range starts in.
 * @param end The item line the range ends in.
 * @returns `true` when both ends are at the start of their lines and nothing visible lies between the end of the start
 *   line and the end of the range.
 */
function isWholeLine(range: Range, start: ItemLine, end: ItemLine): boolean {
  const document = range.startContainer.ownerDocument;
  if (document === null) {
    return false;
  }
  const point = document.createRange();
  point.setStart(range.startContainer, range.startOffset);
  if (!isAtItemLineStart(point, start)) {
    return false;
  }
  point.setStart(range.endContainer, range.endOffset);
  if (!isAtItemLineStart(point, end)) {
    return false;
  }
  const lineEnd = readLineEnd(start);
  const between = document.createRange();
  between.setStart(lineEnd.container, lineEnd.offset);
  between.setEnd(range.endContainer, range.endOffset);
  return !hasVisibleContent(between.cloneContents(), false);
}

/**
 * Returns the end of the content of an item line, before the whitespace that follows it.
 *
 * @param line The item line.
 * @returns The position right after the last content of the line.
 */
function readLineEnd(line: ItemLine): MergePoint {
  const container = line.block ?? line.item;
  const boundary = line.block === undefined ? findFirstBlockChild(line.item) : undefined;
  let node = boundary === undefined ? container.lastChild : boundary.previousSibling;
  while (node !== null && isWhitespaceText(node)) {
    node = node.previousSibling;
  }
  if (node === null) {
    return { container, offset: 0 };
  }
  if (node instanceof Text) {
    return { container: node, offset: node.data.replace(TRAILING_WHITESPACE_PATTERN, '').length };
  }
  return { container, offset: [...container.childNodes].indexOf(node) + 1 };
}

/**
 * Determines whether what an item holds after its line is only nested lists.
 *
 * Only such an item can go together with its line. Any other block, text or HTML comment after the line would go with
 * it.
 *
 * @param line The item line.
 * @returns `true` when at least one list and nothing but lists and whitespace follow the line.
 */
function holdsOnlyLists(line: ItemLine): boolean {
  const start = line.block === undefined ? findFirstBlockChild(line.item) ?? null : line.block.nextSibling;
  let lists = 0;
  for (let node = start; node !== null; node = node.nextSibling) {
    if (isWhitespaceText(node)) {
      continue;
    }
    if (!(node instanceof Element) || readListKind(node) === undefined) {
      return false;
    }
    lists += 1;
  }
  return lists > 0;
}

/**
 * Finishes a whole-line delete.
 *
 * @param join The whole line.
 * @param range The range after the delete.
 * @param root The editor root.
 * @param target The block the range delete returned.
 * @returns The block that becomes the target of subsequent operations.
 */
function finishWholeLine(join: WholeLine, range: Range, root: Element, target: Element): Element {
  const { line } = join;
  if (!line.item.isConnected) {
    return target;
  }
  if (join.dissolve) {
    const first = dissolveItem(line.item);
    if (first !== undefined) {
      placeRangeAtStart(range, readItemLine(first, false).block ?? first);
      return findBlock(range.startContainer, root) ?? target;
    }
  }
  const point = holdsOnlyPlaceholder(readLineNodes(line))
    ? fillEmptyLine(line)
    : { container: line.block ?? line.item, offset: 0 };
  placeRange(range, point.container, point.offset);
  return line.block ?? line.item;
}

/**
 * Removes an item whose line is gone and lifts its nested lists one level, keeping their kind.
 *
 * A nested list of another kind than the list of the item splits that list there, and goes between the halves.
 *
 * @param item The item. It holds only nested lists after its emptied line.
 * @returns The first lifted item, or `undefined`, without touching the tree, when there is none.
 */
function dissolveItem(item: Element): Element | undefined {
  const list = item.parentElement;
  const lists = [...item.children].filter((child) => readListKind(child) !== undefined);
  const first = lists.flatMap((nested) => [...nested.children]).find((child) => child.localName === 'li');
  if (list === null || first === undefined) {
    return undefined;
  }

  if (lists.every((nested) => readListKind(nested) === readListKind(list))) {
    moveItems(lists.flatMap((nested) => [...nested.childNodes].filter((node) => !isWhitespaceText(node))), list, item);
    removeWithSeparator(item);
    return first;
  }

  const progress: BlockRewriteProgress = { changed: false };
  for (const nested of lists) {
    nested.remove();
  }
  const { gap, leading, trailing } = splitListAround([item], false, progress);
  insertAtGap([...leading, ...lists, ...trailing], gap);
  mergeCreatedLists(lists, progress);
  return first;
}

/**
 * Finishes a join.
 *
 * @param join The join.
 * @param range The range after the delete.
 * @param target The block the range delete returned.
 * @returns The block that becomes the target of subsequent operations.
 */
function finishJoin(join: LineJoin, range: Range, target: Element): Element {
  const container = join.start.block ?? join.start.item;
  if (!container.isConnected) {
    // Nothing visible was left, and the editor root went back to one empty paragraph.
    return target;
  }
  const point = joinEndLine(join.start, join.end);
  relocateRemnants(join);
  placeRange(range, point.container, point.offset);
  return container;
}

/**
 * Moves the rest of the end line to the end of the start line.
 *
 * @param start The item line the range started in.
 * @param end The item line the range ended in. When the delete removed its emptied item, nothing moves.
 * @returns The join point: where the moved content starts.
 */
function joinEndLine(start: ItemLine, end: ItemLine): MergePoint {
  const container = start.block ?? start.item;
  const source = end.block ?? end.item;
  const moving = source.isConnected && !holdsOnlyPlaceholder(readLineNodes(end));
  if (moving) {
    // The placeholder kept the emptied start line visible. Left in place, it would put the moved content below an
    // empty line.
    removePlaceholder(start);
  }
  const before = findLineTail(start);
  const point = source.isConnected
    ? moveOwnContent(source, container, before)
    : { container, offset: before === null ? container.childNodes.length : [...container.childNodes].indexOf(before) };
  if (end.block !== undefined && end.block.isConnected) {
    removeWithSeparator(end.block);
  }
  if (holdsOnlyPlaceholder(readLineNodes(start))) {
    return fillEmptyLine(start);
  }
  if (before instanceof Element && !endsWithWhitespace(before.previousSibling)) {
    // The newline before the nested list went with the range. Without it, the joined line and the list tag share a
    // line in the saved file.
    before.before(before.ownerDocument.createTextNode(BLOCK_SEPARATOR_TEXT));
  }
  return point;
}

/**
 * Moves what the items of the end side held, and the items after them, out of those items, and removes the items left
 * without a line.
 *
 * Works from the end item outward, so what is moved keeps its document order. Each item goes to the level it had, or
 * to one level below the start item when that is shallower, right after what went to the same level before it.
 *
 * @param join The join.
 */
function relocateRemnants(join: LineJoin): void {
  const startLevel = join.startPath.length;
  const startItem = join.start.item;
  const anchors = new Map<number, Element>();
  const outermost = join.chain.at(-1);
  if (join.startHoldsEnd && outermost !== undefined && outermost.item.isConnected) {
    // The nested list of the start item holds the outermost item of the end side, and what goes one level below the
    // start item lines up from there.
    anchors.set(startLevel + 1, outermost.item);
  }

  const place = (item: Element, level: number): void => {
    const target = Math.min(level, startLevel + 1);
    const anchor = anchors.get(target) ?? join.startPath.at(target - 1);
    anchors.set(target, item);
    if (anchor === undefined) {
      // Nothing is one level below the start item yet: a new list takes the items, of the kind of the list the first
      // of them was in.
      const created = item.ownerDocument.createElement(readListTagName(item));
      appendBlock(created, startItem);
      moveItems([item], created, undefined);
      return;
    }
    const list = anchor.parentElement;
    if (anchor === item || list === null || findMergeCandidate(anchor, 'forward') === item) {
      return;
    }
    moveItems([item], list, anchor);
  };

  // Read before anything moves: an item moved right after one of these items is not one of its following items.
  const followings = join.chain.map((link, index) => {
    if (link.item.isConnected) {
      return collectFollowingItems(link.item);
    }
    // Every item before a removed one was inside the range, so whatever its list still holds came after it. The
    // outermost item has the start side before it, and what its list holds stays where it is.
    return index === join.chain.length - 1 ? [] : collectItems(link.list);
  });

  for (const [index, link] of join.chain.entries()) {
    const connected = link.item.isConnected;
    const following = followings[index];
    let survives = false;
    if (connected) {
      for (const child of collectLeadingListItems(link.item)) {
        place(child, link.level + 1);
      }
      removeEmptyLists(link.item);
      survives = !holdsOnlyPlaceholder([...link.item.childNodes]);
      if (survives) {
        place(link.item, link.level);
      }
    }
    for (const sibling of following) {
      place(sibling, link.level);
    }
    // Removed only now, as it may be where the items above went right after.
    if (connected && !survives) {
      removeWithSeparator(link.item);
    }
    if (link.list.isConnected && readListKind(link.list) !== undefined && ![...link.list.children].some(isItemOrList)) {
      removeEmptyList(link.list);
    }
  }
}

/**
 * Returns the items of the lists at the start of what an item holds, up to the first other content.
 *
 * Only those items would show their markers on the line the item no longer has.
 *
 * @param item An item whose line is gone.
 * @returns The items, in document order.
 */
function collectLeadingListItems(item: Element): Element[] {
  const items: Element[] = [];
  for (const child of item.childNodes) {
    if (isWhitespaceText(child)) {
      continue;
    }
    if (!(child instanceof Element) || readListKind(child) === undefined) {
      break;
    }
    items.push(...collectItems(child));
  }
  return items;
}

/**
 * Returns the items of a list, including those of a list placed directly in it in handwritten HTML.
 *
 * @param list The list.
 * @returns The items, in document order.
 */
function collectItems(list: Element): Element[] {
  return [...list.children].flatMap((child) => {
    if (child.localName === 'li') {
      return [child];
    }
    return readListKind(child) === undefined ? [] : collectItems(child);
  });
}

/**
 * Removes the lists in an item that are left with neither items nor lists.
 *
 * @param item The item.
 */
function removeEmptyLists(item: Element): void {
  for (const child of [...item.children]) {
    if (readListKind(child) !== undefined && ![...child.children].some(isItemOrList)) {
      removeEmptyList(child);
    }
  }
}

/**
 * Returns the items whose lines a range covers up to its end.
 *
 * @param end The item the range ends in.
 * @param start The item the range starts in.
 * @returns The end item and the items it is in that do not hold the start item, from the end item outward.
 */
function collectChain(end: Element, start: Element): ChainItem[] {
  const chain: ChainItem[] = [];
  for (let item: Element | undefined = end; item !== undefined && !item.contains(start); item = findParentItem(item)) {
    const list = item.parentElement;
    if (list !== null) {
      chain.push({ item, list, level: collectItemPath(item).length });
    }
  }
  return chain;
}

/**
 * Returns the nodes of an item line.
 *
 * @param line The item line.
 * @returns The children of the paragraph that is the line, or the own content of the item.
 */
function readLineNodes(line: ItemLine): ChildNode[] {
  if (line.block !== undefined) {
    return [...line.block.childNodes];
  }
  const boundary = findFirstBlockChild(line.item);
  const nodes: ChildNode[] = [];
  for (let node = line.item.firstChild; node !== null && node !== boundary; node = node.nextSibling) {
    nodes.push(node);
  }
  return nodes;
}

/**
 * Returns the child of the line container that what joins the line goes right before.
 *
 * @param line The item line.
 * @returns The first of the whitespace before the first block child (or the block child itself), or `null` for the end
 *   of the container.
 */
function findLineTail(line: ItemLine): ChildNode | null {
  if (line.block !== undefined) {
    return null;
  }
  const boundary = findFirstBlockChild(line.item) ?? null;
  let before: ChildNode | null = boundary;
  for (
    let node = boundary === null ? line.item.lastChild : boundary.previousSibling;
    node !== null && isWhitespaceText(node);
    node = node.previousSibling
  ) {
    before = node;
  }
  return before;
}

/**
 * Removes the placeholder of an item line that holds nothing else.
 *
 * @param line The item line.
 */
function removePlaceholder(line: ItemLine): void {
  const nodes = readLineNodes(line);
  if (!holdsOnlyPlaceholder(nodes)) {
    return;
  }
  for (const node of nodes) {
    if (isBreak(node)) {
      node.remove();
    }
  }
}

/**
 * Keeps an emptied item line visible with a placeholder.
 *
 * @param line The item line. It shows nothing but at most a placeholder.
 * @returns The position right before the placeholder. Typed text goes there, on the line, and not after the
 *   newline before a nested list.
 */
function fillEmptyLine(line: ItemLine): MergePoint {
  if (line.block !== undefined || findFirstBlockChild(line.item) === undefined) {
    const container = line.block ?? line.item;
    fillPlaceholder(container);
    return { container, offset: 0 };
  }
  const placeholder = readLineNodes(line).find(isBreak);
  if (placeholder !== undefined) {
    return { container: line.item, offset: [...line.item.childNodes].indexOf(placeholder) };
  }
  line.item.insertBefore(line.item.ownerDocument.createElement('br'), line.item.firstChild);
  return { container: line.item, offset: 0 };
}

/**
 * Determines whether a node is text that ends with whitespace.
 *
 * @param node The node, or `null` for none.
 * @returns `true` for text whose last character is HTML whitespace.
 */
function endsWithWhitespace(node: Node | null): boolean {
  return node instanceof Text && TRAILING_WHITESPACE_PATTERN.test(node.data);
}

/**
 * Determines whether nodes show nothing but a placeholder.
 *
 * @param nodes The nodes.
 * @returns `true` for whitespace and at most one `br`.
 */
function holdsOnlyPlaceholder(nodes: readonly Node[]): boolean {
  const content = nodes.filter((node) => !isWhitespaceText(node));
  return content.length === 0 || (content.length === 1 && isBreak(content[0]));
}

/**
 * Returns the name of the element for a new list that takes an item, the same as the list the item is in.
 *
 * @param item The item.
 * @returns `ul` or `ol`.
 */
function readListTagName(item: Element): string {
  const list = item.parentElement;
  return list !== null && readListKind(list) !== undefined ? list.localName : 'ul';
}

/**
 * Places the range and the caret at the start of the line of an item.
 *
 * @param range The range to move.
 * @param item The item.
 */
function placeRangeAtStart(range: Range, item: Element): void {
  const first = item.firstChild;
  if (first instanceof Text) {
    placeRange(range, first, 0);
    return;
  }
  placeRange(range, item, 0);
}

/**
 * Places the range and the caret at the same position.
 *
 * @param range The range to move.
 * @param container The node of the position.
 * @param offset The offset of the position.
 */
function placeRange(range: Range, container: Node, offset: number): void {
  placeCaret(container, offset);
  range.setStart(container, offset);
  range.collapse(true);
}

/**
 * Determines whether a node is a `br`.
 *
 * @param node The node.
 * @returns `true` for a `br`.
 */
function isBreak(node: Node): boolean {
  return node instanceof Element && node.localName === 'br';
}

/**
 * Determines whether a node is whitespace-only text.
 *
 * @param node The node.
 * @returns `true` for whitespace-only text, including empty text.
 */
function isWhitespaceText(node: Node): boolean {
  return node instanceof Text && isHtmlWhitespaceOnly(node.data);
}
