import { COMMENT_TAG_NAME } from '../../common/index';
import { isConvertibleBlock } from './block-format';
import { readSelectionRange } from './caret';
import {
  OWNING_ITEM_STOP_TAG_NAMES,
  findItemLineAt,
  findListTreeRoot,
  findOwningItem,
  isAtItemLineStart,
  isListItem,
  readItemLine,
  readListKind,
} from './list-structure';
import type { ItemLine, ListKind } from './list-structure';
import { excludeTouchedLine, excludeTrailingDiagrams } from './target-range';

/**
 * A list operation. One of 4: toggle, create (each with a list kind), indent, and outdent.
 *
 * Every trigger (buttons, keys, markers, and the Enter and backward delete rules) calls this same operation.
 * Making a separate operation per trigger would let an operation that looks the same give different results
 * depending on the path.
 */
export type ListOperation =
  | { readonly kind: 'toggleList'; readonly to: ListKind }
  | { readonly kind: 'createList'; readonly to: ListKind }
  | { readonly kind: 'indentList' }
  | { readonly kind: 'outdentList' };

/** A group: the selected items directly under one list, which sit next to each other, in document order. */
export type ItemGroup = readonly Element[];

/**
 * The decided mode and its targets. A value for a single operation only; it is not held across calls.
 *
 * The groups are in the order they are rewritten in: deepest level first for unwrap, document order for indent and
 * outdent.
 */
export type ListRewrite =
  | { readonly mode: 'create'; readonly blocks: readonly Element[]; readonly to: ListKind }
  | { readonly mode: 'switch'; readonly lists: readonly Element[]; readonly to: ListKind }
  | { readonly mode: 'unwrap'; readonly groups: readonly ItemGroup[] }
  | { readonly mode: 'indent'; readonly groups: readonly ItemGroup[] }
  | { readonly mode: 'outdent'; readonly groups: readonly ItemGroup[] }
  | { readonly mode: 'none' };

// Listable blocks. Turning a code block into an item would lose the `pre` and break the newlines in its content.
const LISTABLE_TAG_NAMES: ReadonlySet<string> = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'div',
  'blockquote',
]);

// Blocks turned into items when the range spans several blocks. A blockquote that the range merely passes
// through is left in place as structure.
const SPANNED_LISTABLE_TAG_NAMES: ReadonlySet<string> = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'div',
]);

// Element names of entries (body and replies). They are shown only in the popup, not in the document flow, so a
// range over a comment never visibly covers a list inside them.
const ENTRY_TAG_NAMES: ReadonlySet<string> = new Set([COMMENT_TAG_NAME.body, COMMENT_TAG_NAME.reply]);

/**
 * Decides the mode and its targets from the operation and the selection. Changes neither the tree nor the
 * selection.
 *
 * A toggle acts on the selected items only when the start is on the line of the owning item; from any other block,
 * such as the second paragraph of an item, it creates. Its direction is decided by all the selected items, and the
 * pressed state by the same decision, so the pressed state and the result of pressing never disagree in direction.
 *
 * @param operation The list operation.
 * @param targets The target blocks, taken from the target range without the diagrams it ends with. Bare runs are already
 *   wrapped, and an effectively empty root is already materialized.
 * @param range The selection range.
 * @param root The editor root.
 * @returns The mode and its targets, or no target when there is not a single target.
 */
export function decideListRewrite(
  operation: ListOperation,
  targets: readonly Element[],
  range: Range,
  root: Element,
): ListRewrite {
  // Create is called from markers. It creates without looking at the owning item, so the result never disagrees
  // with the marker typed.
  if (operation.kind === 'createList') {
    return decideCreation(targets, range, operation.to, root);
  }

  const owning = findOwningItem(range.startContainer, root);
  const selected = owning === undefined ? [] : collectSelectedItems(owning, range, root);
  if (operation.kind === 'toggleList') {
    if (owning === undefined || selected[0] !== owning) {
      return decideCreation(targets, range, operation.to, root);
    }
    if (readSharedKind(selected) === operation.to) {
      return { mode: 'unwrap', groups: orderDeepestFirst(groupByList(selected)) };
    }
    return { mode: 'switch', lists: collectLists(selected), to: operation.to };
  }

  if (owning === undefined) {
    return { mode: 'none' };
  }
  // From a block that is not the line, the owning item is moved as before, so Tab in its second paragraph still
  // moves the item.
  const items = selected[0] === owning ? selected : [owning, ...selected];
  const groups = dropCarriedGroups(groupByList(items));
  return operation.kind === 'indentList' ? { mode: 'indent', groups } : { mode: 'outdent', groups };
}

/**
 * Returns the selected items: the items whose line the range is on, within the list tree of the owning item.
 *
 * Word and Google Docs act on every line the selection touches, whatever its level. A range that ends right at the
 * start of a line leaves that line out, as triple-clicking a line selects up to the start of the next one. Items
 * beyond a cell or collapsible section are left alone, since those are edited on their own; the owning item is not
 * looked for beyond them either. Items inside the entries of a comment are left alone too.
 *
 * @param owning The owning item.
 * @param range The selection range.
 * @param root The editor root.
 * @returns The selected items in document order. With a caret, the item whose line holds it. Empty when the start
 *   is in a block of the owning item that is not the line and the range reaches no later line.
 */
export function collectSelectedItems(owning: Element, range: Range, root: Element): Element[] {
  const start = findSelectionLineAt(range.startContainer, range.startOffset, root)?.item;
  if (range.collapsed) {
    return start === owning ? [owning] : [];
  }

  const tree = findListTreeRoot(owning);
  if (tree === undefined) {
    return [];
  }
  const excluded = findLineEndingRange(range, root);
  // A subtree the range does not overlap holds no line it is on, so the walk skips it just like a cell, collapsible
  // section or entry.
  const walker = tree.ownerDocument.createTreeWalker(tree, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) => (
      node instanceof Element
        && !OWNING_ITEM_STOP_TAG_NAMES.has(node.localName)
        && !ENTRY_TAG_NAMES.has(node.localName)
        && range.intersectsNode(node)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT
    ),
  });
  const items: Element[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node instanceof Element) || !isListItem(node)) {
      continue;
    }
    // A line that starts inside the range is on it, even an empty one between the ends.
    const line = readItemLine(node, false).block ?? node;
    if (node === start || (node !== excluded && range.comparePoint(line, 0) === 0)) {
      items.push(node);
    }
  }
  return items;
}

/**
 * Picks the creation blocks from the target blocks.
 *
 * A table, blockquote or collapsible section that the range merely passes through is left in place with its
 * content. Turning the inside of a spanned structure into items would change that structure's content.
 *
 * @param targets The target blocks.
 * @param range The target range, the one the target blocks were taken from.
 * @returns The creation blocks, in document order. With a single target block, that block only when it is a
 *   listable block. With two or more, only the convertible paragraphs, headings and `div` elements directly under
 *   the range parent.
 */
export function collectCreationBlocks(targets: readonly Element[], range: Range): Element[] {
  if (targets.length <= 1) {
    return targets.filter((target) => isListableBlock(target));
  }

  const ancestor = range.commonAncestorContainer;
  const parent = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  return targets.filter((target) => target.parentElement === parent
    && SPANNED_LISTABLE_TAG_NAMES.has(target.localName)
    && isConvertibleBlock(target));
}

/**
 * Returns the list kind of the selected items, without wrapping or ensuring anything. Changes neither the tree nor
 * the selection.
 *
 * Pressing the button of the returned kind unwraps, so a pressed button always means that pressing it takes the
 * markers off.
 *
 * @param root The editor root.
 * @returns The list kind shared by the lists of all the selected items, or `undefined` when there is no selection,
 *   the selection is outside the editor root, the start is not on the line of an owning item, or the lists are of
 *   different kinds.
 */
export function readListKindAt(root: Element): ListKind | undefined {
  const range = readSelectionRange(root);
  const owning = range === undefined ? undefined : findOwningItem(range.startContainer, root);
  if (range === undefined || owning === undefined) {
    return undefined;
  }
  const selected = collectSelectedItems(owning, range, root);
  return selected[0] === owning ? readSharedKind(selected) : undefined;
}

/**
 * Determines whether a block is a listable block.
 *
 * @param block The block to check.
 * @returns `true` only for a convertible block that is a paragraph, heading, `div` or blockquote.
 */
export function isListableBlock(block: Element): boolean {
  return LISTABLE_TAG_NAMES.has(block.localName) && isConvertibleBlock(block);
}

/**
 * Decides the create mode.
 *
 * @param targets The target blocks.
 * @param range The selection range.
 * @param to The target list kind.
 * @param root The editor root.
 * @returns The create mode, or no target when there are no creation blocks.
 */
function decideCreation(targets: readonly Element[], range: Range, to: ListKind, root: Element): ListRewrite {
  const blocks = collectCreationBlocks(targets, excludeTrailingDiagrams(excludeTouchedLine(range, root), root));
  return blocks.length === 0 ? { mode: 'none' } : { mode: 'create', blocks, to };
}

/**
 * Returns the item whose line a range ends at the start of.
 *
 * Uses the same check as the whole-line range of a delete, so a triple-clicked line is the only line selected.
 *
 * @param range A range that is not collapsed.
 * @param root The editor root.
 * @returns The item, or `undefined` when the end is not at the start of an item line.
 */
function findLineEndingRange(range: Range, root: Element): Element | undefined {
  const line = findSelectionLineAt(range.endContainer, range.endOffset, root);
  if (line === undefined) {
    return undefined;
  }
  const point = root.ownerDocument.createRange();
  point.setStart(range.endContainer, range.endOffset);
  return isAtItemLineStart(point, line) ? line.item : undefined;
}

/**
 * Returns the item line that holds an end of the selection.
 *
 * A first child that is a heading, `div` or blockquote with inline-only children is the line too, as for backward
 * delete. The marker sits beside it, and creating a list from it would leave its item without a line.
 *
 * @param container The node of the position.
 * @param offset The offset of the position.
 * @param root The editor root.
 * @returns The item line, or `undefined` when the position is not on one.
 */
function findSelectionLineAt(container: Node, offset: number, root: Element): ItemLine | undefined {
  return findItemLineAt(container, offset, root) ?? findItemLineAt(container, offset, root, true);
}

/**
 * Returns the list kind that the lists of all the items share.
 *
 * @param items The items.
 * @returns The list kind, or `undefined` when there are no items or their lists are of different kinds.
 */
function readSharedKind(items: readonly Element[]): ListKind | undefined {
  const kinds = new Set(collectLists(items).map((list) => readListKind(list)));
  const [kind] = kinds;
  return kinds.size === 1 ? kind : undefined;
}

/**
 * Returns the lists that the items are directly under.
 *
 * Switching each of them keeps the switch to whole lists, so a list never mixes kinds.
 *
 * @param items The items, in document order.
 * @returns The lists, each once, in the document order of their first item.
 */
function collectLists(items: readonly Element[]): Element[] {
  return [...new Set(items.flatMap((item) => (item.parentElement === null ? [] : [item.parentElement])))];
}

/**
 * Splits the selected items into groups, one per list.
 *
 * A range is continuous, so the selected items of one list always sit next to each other.
 *
 * @param items The selected items, in document order.
 * @returns The groups, in the document order of their first items.
 */
function groupByList(items: readonly Element[]): Element[][] {
  const groups = new Map<Element, Element[]>();
  for (const item of items) {
    const list = item.parentElement;
    if (list === null) {
      continue;
    }
    const group = groups.get(list);
    if (group === undefined) {
      groups.set(list, [item]);
    } else {
      group.push(item);
    }
  }
  return [...groups.values()];
}

/**
 * Orders the groups from the deepest level up.
 *
 * Unwrapping an item moves its nested lists out and can merge them with the list that follows, so the groups inside
 * it are unwrapped first, while their lists are as the selection found them.
 *
 * @param groups The groups, in document order.
 * @returns The groups, deepest first. Groups of the same level keep their document order.
 */
function orderDeepestFirst(groups: readonly ItemGroup[]): ItemGroup[] {
  return [...groups].sort((first, second) => readLevel(second) - readLevel(first));
}

/**
 * Returns the level of a group: how many items its first item is in, counting itself.
 *
 * @param group The group.
 * @returns The level.
 */
function readLevel(group: ItemGroup): number {
  let level = 0;
  for (let element = group.at(0) ?? null; element !== null; element = element.parentElement) {
    if (element.localName === 'li') {
      level += 1;
    }
  }
  return level;
}

/**
 * Leaves out the groups that move together with an earlier group: those inside its items, or inside what sits between
 * them.
 *
 * Indent and outdent move an item with its nested lists, so moving such a group again would move it two levels. This
 * is decided before anything moves; a group that an earlier move only carries along to keep the visual order is still
 * moved.
 *
 * @param groups The groups, in document order.
 * @returns The groups to move, in document order.
 */
function dropCarriedGroups(groups: readonly ItemGroup[]): ItemGroup[] {
  const kept: ItemGroup[] = [];
  for (const group of groups) {
    const list = group.at(0)?.parentElement;
    if (list === null || list === undefined || kept.some((earlier) => isWithinGroup(list, earlier))) {
      continue;
    }
    kept.push(group);
  }
  return kept;
}

/**
 * Determines whether a node is inside a group, counting what sits between its items.
 *
 * @param node The node.
 * @param group The group.
 * @returns `true` when the node is a child of the group's list from its first item to its last item, or inside one.
 */
function isWithinGroup(node: Node, group: ItemGroup): boolean {
  const first = group.at(0);
  const last = group.at(-1);
  const list = first?.parentNode;
  if (first === undefined || last === undefined || list === null || list === undefined) {
    return false;
  }
  let child: Node | null = node;
  while (child !== null && child.parentNode !== list) {
    child = child.parentNode;
  }
  if (child === null) {
    return false;
  }
  const fromFirst = child === first || (first.compareDocumentPosition(child) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const toLast = child === last || (child.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  return fromFirst && toLast;
}
