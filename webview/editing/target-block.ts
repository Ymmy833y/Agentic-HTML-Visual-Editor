import {
  BLOCK_SEPARATOR_TEXT,
  INLINE_RUN_TAG_NAMES,
  NESTED_BLOCK_TAG_NAMES,
  findBlock,
  isHtmlWhitespaceOnly,
  isRunMember,
} from './block';
import { collectRangeEnds, deleteRangeContents } from './block-merge';
import { placeCaret, placeCaretAtStart } from './caret';
import { doubleBreakAbove, keepEmptiedLine } from './caret-line';
import type { EditingHooks, RangeDeleteKeep } from './editing-hooks';
import { applyListRangeJoin, narrowToItemLine, readListRangeJoin } from './list-range-join';
import { isEffectivelyEmpty, materializeBetweenBlocks, materializeParagraph, readNeighbors } from './materialization';

// The set is defined in block.ts because the between-blocks position check also reads it. It is still exported from here under the same name
// so existing readers stay unchanged.
export { INLINE_RUN_TAG_NAMES };

// Matches a block that an inline element holds.
const NESTED_BLOCK_SELECTOR = [...NESTED_BLOCK_TAG_NAMES].join(',');

/**
 * An end of the range, captured before the bare runs directly inside a parent (a cell or the editor root) are wrapped.
 *
 * An end on a boundary between the parent's children is held by the children before and after it rather than by an
 * offset. Wrapping moves the parent's children into paragraphs, so an offset could no longer point to the same boundary.
 */
export type RangeEnd =
  | { readonly kind: 'node'; readonly container: Node; readonly offset: number }
  | { readonly kind: 'boundary'; readonly before: ChildNode | null; readonly after: ChildNode | null };

/** A position at which to place an end of the range. */
export interface RangePoint {
  readonly container: Node;
  readonly offset: number;
}

/**
 * Returns the run around a node: the node itself and the run members next to it on both sides.
 *
 * @param node The node to start from.
 * @returns The nodes, in document order.
 */
export function readRun<N extends Node>(node: N): (N | ChildNode)[] {
  const run: (N | ChildNode)[] = [node];
  for (let before = node.previousSibling; isRunMember(before); before = before.previousSibling) {
    run.unshift(before);
  }
  for (let after = node.nextSibling; isRunMember(after); after = after.nextSibling) {
    run.push(after);
  }
  return run;
}

/**
 * Wraps a bare run directly inside the editor root or a cell in a paragraph. Only the direct children of the parent
 * count toward the run.
 *
 * Nodes are moved without cloning, so the caret continues to reference the same node.
 *
 * @param node A node of the run directly inside the parent.
 * @param parent The parent of the run (the editor root or a cell).
 * @returns The wrapping paragraph.
 */
export function wrapBareRun(node: Node, parent: Element): Element {
  const members = readRun(node);
  const document = parent.ownerDocument;
  const paragraph = document.createElement('p');
  // Always insert one line break immediately before a new block.
  parent.insertBefore(document.createTextNode(BLOCK_SEPARATOR_TEXT), members[0]);
  parent.insertBefore(paragraph, members[0]);
  paragraph.append(...members);
  return paragraph;
}

/**
 * Finds the bare line at a position: a run directly inside the editor root that shows a line. Changes neither the tree
 * nor the selection.
 *
 * The position need not be inside a node of the run. After a save, an undo or an operation run from the keyboard, a
 * caret at an edge of a bare line comes back between the children of the editor root, and beside a bare image the
 * browser puts it there from the start. The line that touches the position comes first. Without one, whitespace and
 * HTML comments are skipped, and the line before the position is tried before the line after it.
 *
 * @param root The editor root.
 * @param container The container of the position.
 * @param offset The offset of the position.
 * @returns A node of the run, or `undefined` when the position is at no bare line.
 */
export function findBareRunAt(root: Element, container: Node, offset: number): Node | undefined {
  const touching = container === root
    ? [root.childNodes[offset - 1], root.childNodes[offset]]
    : [findRootChild(root, container)];
  const neighbors = readNeighbors(root, container, offset);
  const candidates = [...touching, neighbors?.previous, neighbors?.next];
  return candidates.find((node) => isRunMember(node) && showsLine(readRun(node))) ?? undefined;
}

/**
 * Determines whether a run shows a line of its own.
 *
 * Whitespace does not show. An inline element that holds a block, such as an `ins` around a paragraph, is not counted
 * either: the lines it shows are those of the block, and a paragraph around it would come apart when the file is reopened.
 *
 * @param run The nodes of the run.
 * @returns `true` when the run holds non-whitespace text or an inline element without a block.
 */
function showsLine(run: readonly Node[]): boolean {
  return run.some((node) => (node instanceof Text
    ? !isHtmlWhitespaceOnly(node.data)
    : node instanceof Element && node.querySelector(NESTED_BLOCK_SELECTOR) === null));
}

/**
 * Returns the child of the editor root that holds a node.
 *
 * @param root The editor root.
 * @param node The node.
 * @returns The child, which may be the node itself, or `undefined` for the editor root and a node outside it.
 */
function findRootChild(root: Element, node: Node): Node | undefined {
  let current: Node | null = node;
  while (current !== null && current.parentNode !== root) {
    current = current.parentNode;
  }
  return current ?? undefined;
}

/**
 * Captures an end of the range in its shape before wrapping.
 *
 * @param parent The parent of the runs to wrap (a cell or the editor root).
 * @param container The end's container.
 * @param offset The end's offset.
 * @returns The captured end.
 */
export function readRangeEnd(parent: Element, container: Node, offset: number): RangeEnd {
  if (container !== parent) {
    return { kind: 'node', container, offset };
  }
  return { kind: 'boundary', before: parent.childNodes[offset - 1] ?? null, after: parent.childNodes[offset] ?? null };
}

/**
 * Puts a captured end back at its position in the wrapped tree.
 *
 * An end inside a moved node keeps pointing where it did. An end on a boundary between the parent's children is put
 * back on the same boundary inside the paragraph that the child before or after it moved into.
 *
 * @param parent The parent whose runs were wrapped (a cell or the editor root).
 * @param end The captured end.
 * @returns The position at which to place the end.
 */
export function resolveRangeEnd(parent: Element, end: RangeEnd): RangePoint {
  if (end.kind === 'node') {
    return { container: end.container, offset: end.offset };
  }
  const { before, after } = end;
  const beforeParent = before?.parentNode ?? null;
  if (before !== null && beforeParent !== null && beforeParent !== parent) {
    return { container: beforeParent, offset: indexOfChild(beforeParent, before) + 1 };
  }
  const afterParent = after?.parentNode ?? null;
  if (after !== null && afterParent !== null) {
    return { container: afterParent, offset: indexOfChild(afterParent, after) };
  }
  if (before !== null && beforeParent === parent) {
    return { container: parent, offset: indexOfChild(parent, before) + 1 };
  }
  return { container: parent, offset: parent.childNodes.length };
}

/**
 * Returns the index of a child.
 *
 * @param parent The parent.
 * @param child The child.
 * @returns The index of the child.
 */
function indexOfChild(parent: Node, child: ChildNode): number {
  return [...parent.childNodes].indexOf(child);
}

/**
 * Moves a position outside a paragraph to the edge of the paragraph it is closer to.
 *
 * A position that HTML comments separate from the wrapped run is still outside the paragraph after the wrapping.
 *
 * @param paragraph The paragraph.
 * @param point The position.
 * @returns The position in the paragraph. The same position when it is already there.
 */
function moveIntoParagraph(paragraph: Element, point: RangePoint): RangePoint {
  if (paragraph.contains(point.container)) {
    return point;
  }
  const contents = paragraph.ownerDocument.createRange();
  contents.selectNodeContents(paragraph);
  const isBefore = contents.comparePoint(point.container, point.offset) < 0;
  return { container: paragraph, offset: isBefore ? 0 : paragraph.childNodes.length };
}

/**
 * Ensures a target block for a command from the selection position.
 *
 * Materializes an empty editor root and wraps a bare line directly beneath it in a paragraph, also when the start is
 * only beside that line. Bare text inside a cell is not wrapped because the cell itself is returned as the nearest block.
 * If the start is at a between-blocks position, creates an empty paragraph at that position without displacing existing children, and returns it.
 *
 * Wrapping keeps both ends of the range on the contents they pointed at. An end outside the paragraph stays where it is.
 *
 * @param root The editor root.
 * @param range The selection range.
 * @returns The target element, or `undefined` when one cannot be ensured.
 */
export function ensureTargetBlock(root: Element, range: Range | undefined): Element | undefined {
  if (range === undefined) {
    return undefined;
  }

  if (isEffectivelyEmpty(root)) {
    const { paragraph } = materializeParagraph(root);
    placeCaretAtStart(paragraph);
    // Materialization removes the node referenced by the range, so move the caller's reusable range to the
    // paragraph start as well.
    range.setStart(paragraph, 0);
    range.collapse(true);
    return paragraph;
  }

  const block = findBlock(range.startContainer, root);
  if (block !== undefined) {
    return block;
  }

  const between = materializeBetweenBlocks(root, range);
  if (between !== undefined) {
    // Next to a table on its outside there is no target block, and neither input nor the range delete has anywhere to go, so the paragraph created there becomes the target.
    // Only the start of the range moves to the start of the paragraph; the end stays. The following range delete deletes from the paragraph, and the merge tidies the paragraph away.
    const { paragraph } = between;
    const collapsed = range.collapsed;
    range.setStart(paragraph, 0);
    if (collapsed) {
      range.collapse(true);
      placeCaretAtStart(paragraph);
    }
    return paragraph;
  }

  const member = findBareRunAt(root, range.startContainer, range.startOffset)
    ?? findRootChild(root, range.startContainer);
  if (member === undefined) {
    return undefined;
  }

  // When nodes move, contained ranges and selections do not follow them and are pushed outside. Record and restore
  // the pre-wrap positions so the caret does not visibly move for the author.
  const collapsed = range.collapsed;
  const start = readRangeEnd(root, range.startContainer, range.startOffset);
  const end = readRangeEnd(root, range.endContainer, range.endOffset);
  const paragraph = wrapBareRun(member, root);
  const startPoint = moveIntoParagraph(paragraph, resolveRangeEnd(root, start));
  if (collapsed) {
    range.setStart(startPoint.container, startPoint.offset);
    range.collapse(true);
    placeCaret(startPoint.container, startPoint.offset);
    return paragraph;
  }
  // Collapsing would hide the range that a subsequent caller needs to delete, so the end stays even outside the paragraph.
  // The start is set last: an end that comes before the paragraph then collapses the range in the paragraph.
  const endPoint = resolveRangeEnd(root, end);
  range.setEnd(endPoint.container, endPoint.offset);
  range.setStart(startPoint.container, startPoint.offset);
  return paragraph;
}

/**
 * Ensures a target block and deletes a selected range when present.
 *
 * The block is ensured first. Deleting the range first could drop the caret directly under the editor root,
 * preventing a target from being ensured and leaving the deletion unreported to change tracking. Rejoining
 * crossed blocks changes the target for subsequent operations to the surviving block.
 *
 * The registered guards are called once each, in registration order, only here: after ensuring a target block and before deleting the range.
 * A call that passes no editing hooks passes an empty keep, giving the same result as when there is no guard.
 *
 * A range over list levels has its two ends joined into the line of the start item after the delete, and a range
 * over exactly one item line deletes only the content of that line.
 *
 * When the delete is all the operation does, a caret line left with nothing visible stays as an empty line, and so does
 * an empty line right above the range. Another operation puts its own content on the caret line, so before one the
 * lines are left as the delete leaves them.
 *
 * @param root The editor root.
 * @param range The selection range.
 * @param hooks The editing hooks.
 * @param pureDelete Whether the delete is all the operation does (a range delete with Backspace or Delete, or a cut).
 *   Only then does a whole-line delete take an item whose line holds nothing else away, with its line, and only then
 *   is an emptied line kept.
 * @returns The target block after range deletion, or `undefined` when one cannot be ensured.
 */
export function prepareTargetBlock(
  root: Element,
  range: Range,
  hooks?: EditingHooks,
  pureDelete = false,
): Element | undefined {
  const block = ensureTargetBlock(root, range);
  if (block === undefined) {
    return undefined;
  }
  if (range.collapsed) {
    return block;
  }
  // Read before the delete: once the range is gone, there is no telling which list items it crossed.
  const join = readListRangeJoin(range, root, pureDelete);
  if (join?.kind === 'line') {
    narrowToItemLine(range, join.line);
  }
  // Read before the delete as well, to tell the elements that the delete empties from those that were already empty.
  const rangeEnds = collectRangeEnds(range, root);
  const addedBreak = pureDelete ? doubleBreakAbove(root, range) : undefined;
  const target = range.collapsed
    ? block
    : deleteRangeContents(range, root, block, collectRangeDeleteKeep(range, root, hooks));
  const result = join === undefined ? target : applyListRangeJoin(join, range, root, target);
  addedBreak?.remove();
  if (pureDelete) {
    keepEmptiedLine(root, range, rangeEnds);
  }
  return result;
}

/**
 * Calls every registered guard and concatenates what to keep.
 *
 * The guards do not depend on each other's results; each protects tables, closed bodies or titles. The return of a guard that returns a list of elements
 * (the form protecting titles) is treated as emptied elements.
 *
 * @param range The range to delete.
 * @param root The editor root.
 * @param hooks The editing hooks.
 * @returns The concatenated range delete keep, or an empty keep if there are no hooks.
 */
function collectRangeDeleteKeep(
  range: Range,
  root: Element,
  hooks: EditingHooks | undefined,
): RangeDeleteKeep {
  const emptiedElements: Element[] = [];
  const keptNodes: Node[] = [];
  for (const guard of hooks?.rangeDeleteGuards ?? []) {
    const keep = guard(range, root);
    if ('emptiedElements' in keep) {
      emptiedElements.push(...keep.emptiedElements);
      keptNodes.push(...keep.keptNodes);
    } else {
      emptiedElements.push(...keep);
    }
  }
  return { emptiedElements, keptNodes };
}
