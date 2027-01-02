import { COMMENT_TAG_NAME } from '../../common/index';
import { findContainingDiagramSource } from '../diagram/diagram-source';
import { INLINE_RUN_TAG_NAMES, hasFollowingContent, isEmptyCode, isHtmlWhitespaceOnly, isInsidePre } from './block';
import { readSelectionRange } from './caret';
import { isBareBlockquote } from './quote-code-block';

// Element names of entries (body and replies). They are shown only in the popup, not in the document flow, so nothing
// inside them is content of a line.
const ENTRY_TAG_NAMES: ReadonlySet<string> = new Set([COMMENT_TAG_NAME.body, COMMENT_TAG_NAME.reply]);

// Inline elements that are content of a line even though they hold no text.
const CONTENT_TAG_NAMES: ReadonlySet<string> = new Set(['br', 'img']);

/** The closest content before a position. */
interface ContentBefore {
  /** The shown text, `br`, image, `code` of an empty code block, or block without any content, such as a horizontal rule. */
  readonly node: Node;
  /** Whether the content is on the same line as the position. */
  readonly isOnSameLine: boolean;
}

/**
 * Returns the target range of the current selection: the range that decides which blocks and lines an operation
 * changes. Changes neither the tree nor the selection.
 *
 * Triple-clicking a line selects up to the start of the next one. Nothing of the next line shows as selected, so an
 * operation that changed every block the selection reaches would also change a line the user did not choose.
 *
 * @param root The editor root.
 * @returns The target range, or `undefined` when there is no selection or it crosses the boundary of the editor root.
 */
export function readTargetRange(root: Element): Range | undefined {
  const range = readSelectionRange(root);
  return range === undefined ? undefined : excludeTouchedLine(range, root);
}

/**
 * Leaves out of a range the line that the range only reaches the start of.
 *
 * Only a line that an operation can change by itself counts: the first line of a block, or a line of a bare
 * blockquote. A line after a `br` or a newline character inside any other block changes together with its block, so
 * leaving it out would change nothing.
 *
 * @param range The range.
 * @param root The editor root.
 * @returns A new range that ends with the content before that line, collapsed at the start when the range holds no
 *   content. The range itself when it does not end at the start of a line.
 */
export function excludeTouchedLine(range: Range, root: Element): Range {
  const content = range.collapsed ? undefined : findContentBefore(range.endContainer, range.endOffset, root);
  if (content === undefined || content.isOnSameLine) {
    return range;
  }

  const { node } = content;
  const excluded = range.cloneRange();
  if (node instanceof Text) {
    excluded.setEnd(node, node.data.length);
  } else if (isBreak(node) && (isLineSeparator(node, range.endContainer) || endsContent(node, root))) {
    // The position after a br that separates the lines of a bare blockquote is on the line left out. A br after content
    // only ends its line, so the end goes after that content. A br that is all its line holds is the line itself, so
    // the end goes after it.
    excluded.setEndBefore(node);
  } else {
    excluded.setEndAfter(node);
  }
  // When the range holds no content, the end went before the start and took the start with it. Putting the start back
  // collapses the range at it.
  excluded.setStart(range.startContainer, range.startOffset);
  return excluded;
}

/**
 * Leaves out of a target range the diagrams it ends with.
 *
 * The source of a diagram does not show, so triple-clicking the line before one selects up to the line after it. An
 * operation that never acts on a diagram, such as creating a list, then acts on that line as if there were no diagram.
 *
 * @param range The target range.
 * @param root The editor root.
 * @returns A range that ends with the content before those diagrams, collapsed at the start when there is none. The range
 *   itself when it does not end with a diagram, or when the start is in that diagram.
 */
export function excludeTrailingDiagrams(range: Range, root: Element): Range {
  let current = range;
  for (;;) {
    const content = current.collapsed ? undefined : findContentBefore(current.endContainer, current.endOffset, root);
    const diagram = content === undefined ? undefined : findContainingDiagramSource(content.node, root);
    if (diagram === undefined || diagram.contains(current.startContainer)) {
      return current;
    }
    const shortened = current.cloneRange();
    shortened.setEndBefore(diagram);
    shortened.setStart(current.startContainer, current.startOffset);
    // Without the diagram, the range can only reach the start of the line the diagram was in, such as an item.
    current = excludeTouchedLine(shortened, root);
  }
}

/**
 * Finds the closest content before a position, walking back from the position to the first content it meets.
 *
 * @param container The container of the position.
 * @param offset The offset of the position.
 * @param root The editor root.
 * @returns The content, or `undefined` when none comes before the position.
 */
function findContentBefore(container: Node, offset: number, root: Element): ContentBefore | undefined {
  const parent = findLineParent(container, root);
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) => (
      node instanceof Element && ENTRY_TAG_NAMES.has(node.localName)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
    ),
  });

  let leftBlock = false;
  for (let node = moveBefore(walker, container, offset); node !== null && node !== root; node = walker.previousNode()) {
    if (node.contains(container)) {
      if (node instanceof Text && isShownText(node.data.slice(0, offset), node, root)) {
        return { node, isOnSameLine: true };
      }
      // The walk goes on to what comes before this node, so nothing in it before the end is content.
      leftBlock = leftBlock || isLineBoundary(node);
      continue;
    }
    if (!isContent(node, root)) {
      continue;
    }
    const isOnSameLine = !leftBlock
      && !isLineBoundary(node)
      && findLineParent(node, root) === parent
      && !(isBreak(node) && isLineSeparator(node, container));
    return { node, isOnSameLine };
  }
  return undefined;
}

/**
 * Moves a walker to the last node that starts before a position.
 *
 * It starts from the position itself. Starting from the end of the document would make every operation on a range take
 * longer the more blocks follow the range.
 *
 * @param walker The walker.
 * @param container The container of the position.
 * @param offset The offset of the position.
 * @returns The node, which is the container when nothing in it comes before the position.
 */
function moveBefore(walker: TreeWalker, container: Node, offset: number): Node | null {
  const next = container instanceof Element ? container.childNodes.item(offset) : null;
  if (next !== null) {
    walker.currentNode = next;
    return walker.previousNode();
  }
  walker.currentNode = container;
  while (walker.lastChild() !== null) {
    // Goes down to the last node inside the container.
  }
  return walker.currentNode;
}

/**
 * Determines whether a node is content that a line shows.
 *
 * A block counts too. The walk meets it only after finding no content inside it, so it is one that shows without any,
 * such as a horizontal rule.
 *
 * @param node The node to inspect.
 * @param root The editor root.
 * @returns `true` for shown text, a `br`, an image, the `code` of an empty code block, and an element that lines end at.
 */
function isContent(node: Node, root: Element): boolean {
  if (node instanceof Text) {
    return isShownText(node.data, node, root);
  }
  return isLineBoundary(node)
    || (node instanceof Element && (CONTENT_TAG_NAMES.has(node.localName) || isEmptyCode(node)));
}

/**
 * Determines whether a `br` separates two lines of a bare blockquote, with a given node in the same blockquote.
 *
 * A `br` that ends the content of the blockquote separates nothing: the position after it is still on the last line.
 *
 * @param lineBreak The `br`.
 * @param node A node that comes after the `br`, or one that holds it.
 * @returns `true` when the blockquote holds both and a line follows the `br`.
 */
function isLineSeparator(lineBreak: Element, node: Node): boolean {
  const parent = lineBreak.parentElement;
  return parent !== null
    && parent.contains(node)
    && isBareBlockquote(parent)
    && hasFollowingContent(lineBreak);
}

/**
 * Determines whether a `br` comes after other content of its line.
 *
 * @param lineBreak The `br`.
 * @param root The editor root.
 * @returns `false` when the `br` is all its line holds.
 */
function endsContent(lineBreak: Element, root: Element): boolean {
  const before = root.ownerDocument.createRange();
  before.setEndBefore(lineBreak);
  return findContentBefore(before.endContainer, before.endOffset, root)?.isOnSameLine === true;
}

/**
 * Determines whether a part of a text shows. Whitespace alone shows only inside a `pre`.
 *
 * @param data The part of the text.
 * @param text The text.
 * @param root The editor root.
 * @returns `true` when it shows.
 */
function isShownText(data: string, text: Text, root: Element): boolean {
  return isInsidePre(text, root) ? data.length > 0 : !isHtmlWhitespaceOnly(data);
}

/**
 * Returns the closest element around a node that lines end at.
 *
 * @param node The node.
 * @param root The editor root.
 * @returns The element, which may be the node itself, or the editor root when there is none inside it.
 */
function findLineParent(node: Node, root: Element): Element {
  let current = node instanceof Element ? node : node.parentElement;
  while (current !== null && current !== root && !isLineBoundary(current)) {
    current = current.parentElement;
  }
  return current ?? root;
}

/**
 * Determines whether a node is an element that lines end at: one that cannot be part of a run, such as a paragraph, an
 * item or a table.
 *
 * @param node The node to inspect.
 * @returns `true` for an element that ends a run.
 */
function isLineBoundary(node: Node): boolean {
  return node instanceof Element && !INLINE_RUN_TAG_NAMES.has(node.localName);
}

/**
 * Determines whether a node is a `br`.
 *
 * @param node The node to inspect.
 * @returns `true` for a `br`.
 */
function isBreak(node: Node): node is Element {
  return node instanceof Element && node.localName === 'br';
}
