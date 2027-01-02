import { BLOCK_TAG_NAMES, isEmptyBlock, isEmptyCode, isHtmlWhitespaceOnly } from './block';
import { findAnnotatedTextEnd } from './comment-read';
import { isBlockLevelElement } from './inline-format';

// The body and replies of a comment annotation.
const COMMENT_TEXT_SELECTOR = 'comment-body, comment-reply';

/** A position a selection end can be placed at. */
export interface SelectionPoint {
  /** The container. */
  readonly node: Node;
  /** The offset inside the container. */
  readonly offset: number;
}

/**
 * A position held by a counted node.
 *
 * It does not name the parent, so it still points at the same character after the node moves to another one.
 */
export interface CountedPosition {
  /** The counted node. */
  readonly node: Text | Element;
  /** The number of characters of the node before the position. An element counts as one character. */
  readonly offset: number;
}

/**
 * Which nodes a count leaves out.
 *
 * Text counts its length and a `br` counts as one character, because converting to and from a code block exchanges
 * a `br` with a newline character. If the length changed, a count taken before a conversion would not point at the
 * same characters afterwards. The `code` of an empty code block and an empty block without a `br` count as one character
 * for the same reason: an operation exchanges them with the placeholder `br` of an empty block. An image counts as one
 * character too, so that a count tells the position after it from the one before it.
 */
export interface CountRule {
  /**
   * Whether to leave out whitespace-only text that does not show: text whose parent has a block-level child, and text in
   * an empty block. Wrapping a bare run adds the former, and filling an empty block with its placeholder drops the latter.
   */
  readonly skipsHiddenWhitespace: boolean;
  /** Whether to leave out the text, `br` elements and images inside the body and replies of a comment annotation. */
  readonly skipsCommentText: boolean;
}

/**
 * Counts the characters between two boundary points inside an element.
 *
 * @param container The element to count inside.
 * @param from The boundary point to count from.
 * @param to The boundary point to count up to.
 * @param rule Which nodes the count leaves out.
 * @param skipped The `br` elements left out of the count, because the caller removes them before resolving the count
 *   again.
 * @returns The number of characters.
 */
export function countCharacters(
  container: Element,
  from: SelectionPoint,
  to: SelectionPoint,
  rule: CountRule,
  skipped?: ReadonlySet<Node>,
): number {
  const boundary = container.ownerDocument.createRange();
  boundary.setStart(from.node, from.offset);
  boundary.setEnd(to.node, to.offset);

  let count = 0;
  for (const node of collectCountedNodes(container, rule)) {
    if (skipped?.has(node) === true) {
      continue;
    }
    // comparePoint returns -1 before the range, 0 inside it, and 1 after it.
    const position = boundary.comparePoint(node, 0);
    if (position > 0) {
      break;
    }
    if (!(node instanceof Text)) {
      if (node.contains(to.node)) {
        // The caret can be inside the code of an empty code block, or inside an empty block. It has not passed what they
        // stand for.
        break;
      }
      // A point inside an element that is counted lies where the element itself does.
      count += position === 0 ? 1 : 0;
      continue;
    }
    if (boundary.comparePoint(node, node.data.length) < 0) {
      continue;
    }
    // Only the containers of the two boundary points can be cut by them.
    const start = node === from.node ? from.offset : 0;
    const end = node === to.node ? to.offset : node.data.length;
    count += end - start;
  }
  return count;
}

/**
 * Finds the counted node that a character count points at.
 *
 * At a count that falls on a seam between two nodes, the start takes the beginning of the next one and the end takes
 * the end of the previous one. Taking the opposite would let a range cross a block separator and stop covering the
 * same characters.
 *
 * @param container The element to look inside.
 * @param count The number of characters counted from the start of the element.
 * @param side Whether the position is for the start or the end of the selection.
 * @param rule Which nodes the count leaves out.
 * @param skipped The `br` elements that were left out of the count.
 * @returns The position, at the end of the last counted node when the count runs past them, or `undefined` when
 *   the element holds nothing to count.
 */
export function findCountedNode(
  container: Element,
  count: number,
  side: 'start' | 'end',
  rule: CountRule,
  skipped?: ReadonlySet<Node>,
): CountedPosition | undefined {
  let remaining = count;
  let last: CountedPosition | undefined;
  for (const node of collectCountedNodes(container, rule)) {
    if (skipped?.has(node) === true) {
      continue;
    }
    const length = node instanceof Text ? node.data.length : 1;
    const inside = side === 'end' ? remaining <= length : remaining < length;
    if (inside) {
      return { node, offset: remaining };
    }
    remaining -= length;
    last = { node, offset: length };
  }
  return last;
}

/**
 * Finds the position a selection takes for a character count.
 *
 * @param container The element to look inside.
 * @param count The number of characters counted from the start of the element.
 * @param side Whether the position is for the start or the end of the selection.
 * @param rule Which nodes the count leaves out.
 * @returns The position, or `undefined` when the element holds nothing to count.
 */
export function findCountedPosition(
  container: Element,
  count: number,
  side: 'start' | 'end',
  rule: CountRule,
): SelectionPoint | undefined {
  const found = findCountedNode(container, count, side, rule);
  return found === undefined ? undefined : toSelectionPoint(found, container);
}

/**
 * Turns a position held by a counted node into a position a selection takes.
 *
 * A position in the body or a reply of a comment, which does not show, or in the whitespace after one becomes the end of
 * the annotated text. Otherwise what is typed next would go outside the annotated text, and Enter would split the
 * comment in two.
 *
 * @param position The position held by its node.
 * @param container The element that bounds the climb to a comment.
 * @returns The position. Next to a counted element, it is just before or just after it within the parent, except that it is
 *   inside an empty block.
 */
export function toSelectionPoint({ node, offset }: CountedPosition, container: Element): SelectionPoint {
  const textEnd = findAnnotatedTextEnd(node, container);
  if (textEnd !== undefined) {
    return { node: textEnd.container, offset: textEnd.offset };
  }
  if (node instanceof Text) {
    return { node, offset };
  }
  if (BLOCK_TAG_NAMES.has(node.localName)) {
    return { node, offset: offset === 0 ? 0 : node.childNodes.length };
  }
  const parent = node.parentNode;
  if (parent === null) {
    return { node, offset: 0 };
  }
  return { node: parent, offset: [...parent.childNodes].indexOf(node) + offset };
}

/**
 * Collects the text nodes and the elements to count, in document order.
 *
 * @param container The element to look inside.
 * @param rule Which nodes to leave out.
 * @returns The counted nodes.
 */
function collectCountedNodes(container: Element, rule: CountRule): (Text | Element)[] {
  const counted: (Text | Element)[] = [];
  const walker = container.ownerDocument.createTreeWalker(
    container,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (rule.skipsCommentText && node.parentElement?.closest(COMMENT_TEXT_SELECTOR) !== null) {
      continue;
    }
    if (node instanceof Text) {
      if (!rule.skipsHiddenWhitespace || !isHiddenWhitespace(node)) {
        counted.push(node);
      }
      continue;
    }
    if (node instanceof Element && isCountedElement(node)) {
      counted.push(node);
    }
  }
  return counted;
}

/**
 * Determines whether an element counts as one character.
 *
 * @param element The element to inspect.
 * @returns `true` for a `br`, an image, the `code` of an empty code block, and an empty block that holds no `br`.
 */
function isCountedElement(element: Element): boolean {
  if (element.localName === 'br' || element.localName === 'img' || isEmptyCode(element)) {
    return true;
  }
  if (!BLOCK_TAG_NAMES.has(element.localName) || !isEmptyBlock(element)) {
    return false;
  }
  // The whitespace in a pre shows, so it counts as text and the pre around it does not count.
  return element.localName === 'pre' ? !element.hasChildNodes() : element.childElementCount === 0;
}

/**
 * Determines whether a text node is whitespace-only text that does not show: between blocks, where the parent has a
 * block-level child, or in an empty block.
 *
 * @param text The text node to inspect.
 * @returns `true` when it holds only whitespace and does not show.
 */
function isHiddenWhitespace(text: Text): boolean {
  if (!isHtmlWhitespaceOnly(text.data)) {
    return false;
  }
  const parent = text.parentElement;
  if (parent === null) {
    return true;
  }
  if (parent.localName !== 'pre' && BLOCK_TAG_NAMES.has(parent.localName) && isEmptyBlock(parent)) {
    return true;
  }
  for (const child of parent.children) {
    if (isBlockLevelElement(child)) {
      return true;
    }
  }
  return false;
}
