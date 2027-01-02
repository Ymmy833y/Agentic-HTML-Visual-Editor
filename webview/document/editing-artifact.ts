import { COMMENT_ENTRY_ORDER } from '../../common/index';
import { OPAQUE_TAG_NAMES } from './opaque-subtree';

/** Inline format elements that can be removed when they are empty. */
export const INLINE_FORMAT_TAG_NAMES: ReadonlySet<string> = new Set([
  'strong',
  'em',
  'code',
  's',
  'a',
  'span',
]);

/**
 * Elements displayed as blocks by default: a line ends where one of them starts and where it ends.
 *
 * A copy has no rendering to ask for its display, so the element names are listed.
 */
export const BLOCK_DISPLAY_TAG_NAMES: ReadonlySet<string> = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'caption',
  'dd',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'legend',
  'li',
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'ul',
]);

// The entries of a comment. They are not displayed on the line of the annotated text, and hold lines of their own.
const COMMENT_ENTRY_TAG_NAMES: ReadonlySet<string> = new Set(COMMENT_ENTRY_ORDER);

const HTML_WHITESPACE_ONLY_PATTERN = /^[\t\n\f\r ]*$/u;

// Elements of a nested list. A nested list starts on a line of its own, so a br right before it closes a line that
// would be closed anyway.
const NESTED_LIST_TAG_NAMES: ReadonlySet<string> = new Set(['ul', 'ol']);

// Elements that authors write without content as bookmarks, the places that links jump to, and the attributes that name
// a bookmark.
const BOOKMARK_TAG_NAMES: ReadonlySet<string> = new Set(['a', 'span']);
const BOOKMARK_ATTRIBUTE_NAMES: ReadonlySet<string> = new Set(['id', 'name']);

/**
 * Determines whether a node may be ignored when deciding what comes last.
 *
 * Text made only of HTML whitespace collapses and produces no line, and a comment
 * and a bookmark render nothing. None of them appears on screen, so none counts as
 * "content displayed after this point". NBSP does not collapse and is displayed, so
 * it is not included.
 *
 * @param node The node to inspect.
 * @returns `true` when the node does not appear on screen.
 */
function isInvisibleNode(node: Node): boolean {
  return node instanceof Comment
    || (node instanceof Text && HTML_WHITESPACE_ONLY_PATTERN.test(node.data))
    || isBookmark(node);
}

/**
 * Determines whether a node is a bookmark: an element without content that does no more than mark a place that links
 * jump to.
 *
 * An element with any other attribute is not one, because the styles of the document may draw something for it. The
 * content is judged by what appears on screen, so that a marker comment of the selection put inside does not change
 * the decision.
 *
 * @param node The node to inspect.
 * @returns `true` for a bookmark.
 */
function isBookmark(node: Node): boolean {
  return node instanceof Element
    && BOOKMARK_TAG_NAMES.has(node.localName)
    && [...node.attributes].every((attribute) => BOOKMARK_ATTRIBUTE_NAMES.has(attribute.name))
    && [...node.childNodes].every(isInvisibleNode);
}

/**
 * Determines whether an inline element holds nothing that appears on screen, whatever its attributes are.
 *
 * It cannot be told whether the styles of the document draw something for such an element. Before a `br` it does not
 * count as content, which keeps the `br`: a line that holds only the element would lose its height without it.
 *
 * @param node The node to inspect.
 * @returns `true` for an inline element without displayed content.
 */
function isBlankInline(node: Node): boolean {
  return node instanceof Element
    && INLINE_FORMAT_TAG_NAMES.has(node.localName)
    && [...node.childNodes].every((child) => isInvisibleNode(child) || isBlankInline(child));
}

/**
 * Finds the first preceding sibling that shows content or a line break.
 *
 * @param node The node to search from.
 * @returns The displayed node, or `null` when there is none before it.
 */
function previousVisibleSibling(node: Node): Node | null {
  let current = node.previousSibling;
  while (current !== null && (isInvisibleNode(current) || isBlankInline(current))) {
    current = current.previousSibling;
  }
  return current;
}

/**
 * Finds the first following sibling that appears on screen.
 *
 * @param node The node to search from.
 * @returns The displayed node, or `null` when there is none after it.
 */
function nextVisibleSibling(node: Node): Node | null {
  let current = node.nextSibling;
  while (current !== null && isInvisibleNode(current)) {
    current = current.nextSibling;
  }
  return current;
}

/**
 * Determines whether only nested lists follow a node in a list item.
 *
 * @param node The node to inspect.
 * @returns `true` when the node is in an `li` and every displayed sibling after it is a `ul` or `ol`, with at least one.
 */
function isFollowedOnlyByNestedLists(node: Node): boolean {
  if (node.parentElement?.localName !== 'li') {
    return false;
  }
  let found = false;
  for (let current = nextVisibleSibling(node); current !== null; current = nextVisibleSibling(current)) {
    if (!(current instanceof Element) || !NESTED_LIST_TAG_NAMES.has(current.localName)) {
      return false;
    }
    found = true;
  }
  return found;
}

/**
 * Determines whether a node is an entry of a comment.
 *
 * @param node The node to inspect.
 * @returns `true` for a body or a reply.
 */
function isCommentEntry(node: Node): boolean {
  return node instanceof Element && COMMENT_ENTRY_TAG_NAMES.has(node.localName);
}

/**
 * Determines whether a node that no displayed sibling follows is the last thing displayed on its line.
 *
 * A line goes on past the end of an inline element, so what follows the parent decides, out to the block that holds
 * the line. Entries of a comment are passed over, because they are not displayed on the line.
 *
 * @param node The node to inspect.
 * @returns `true` when the block ends or another block starts there. An unknown element counts as part of the line.
 */
function isLastInLine(node: Node): boolean {
  let parent = node.parentElement;
  while (parent !== null && !BLOCK_DISPLAY_TAG_NAMES.has(parent.localName) && !isCommentEntry(parent)) {
    let next = nextVisibleSibling(parent);
    while (next !== null && isCommentEntry(next)) {
      next = nextVisibleSibling(next);
    }
    if (next !== null) {
      return next instanceof Element && BLOCK_DISPLAY_TAG_NAMES.has(next.localName);
    }
    parent = parent.parentElement;
  }
  return true;
}

/**
 * Finds the `br` that a parent ends with: the last thing displayed in it, when that is a `br`.
 *
 * Inline elements without displayed content and entries of a comment are passed over. An unknown element counts as
 * displayed.
 *
 * @param parent The element or fragment to inspect.
 * @returns The `br`, at any depth, or `undefined` when the parent ends with anything else.
 */
export function findTrailingBreak(parent: ParentNode): Element | undefined {
  let last = parent.lastChild;
  while (last !== null) {
    if (isInvisibleNode(last) || isBlankInline(last) || isCommentEntry(last)) {
      last = last.previousSibling;
      continue;
    }
    if (last instanceof Element && last.localName === 'br') {
      return last;
    }
    last = last.lastChild;
  }
  return undefined;
}

function visitEditableElements(parent: ParentNode, visitor: (element: Element) => void): void {
  for (const child of [...parent.children]) {
    if (OPAQUE_TAG_NAMES.has(child.localName)) {
      continue;
    }
    visitEditableElements(child, visitor);
    visitor(child);
  }
}

/**
 * Removes, from the copy, the empty inline elements and the lone trailing `br`
 * that do not change the display. A `br` at the end of an inline element is
 * trailing only when the line ends with that element. In a list item, a `br` that
 * only nested lists follow counts as trailing.
 *
 * @param root The inverse-transformed copy whose editing artifacts are removed.
 */
export function removeEditingArtifacts(root: ParentNode): void {
  visitEditableElements(root, (element) => {
    if (
      INLINE_FORMAT_TAG_NAMES.has(element.localName)
      && element.attributes.length === 0
      && element.childNodes.length === 0
    ) {
      element.remove();
    }
  });

  visitEditableElements(root, (element) => {
    if (element.localName !== 'br') {
      return;
    }

    const previous = previousVisibleSibling(element);
    const next = nextVisibleSibling(element);
    const followsInlineContent = previous instanceof Text
      || (
        previous instanceof Element
        && (
          INLINE_FORMAT_TAG_NAMES.has(previous.localName)
          || previous.localName === 'img'
          || previous.localName === 'comment'
        )
        && findTrailingBreak(previous) === undefined
      );
    const isTrailing = next === null ? isLastInLine(element) : isFollowedOnlyByNestedLists(element);

    // A br with no displayed content before it is what gives an empty block its
    // height, so dropping it would make the empty line disappear. The same holds
    // when a br comes right before it, also as the end of an inline element: this
    // br is what closes the line that one opened. Only a trailing br that follows
    // text or a known inline element can be dropped without losing a line, and so
    // can one that only nested lists follow in an item, such as the placeholder left
    // behind when text is typed into the empty line of an item with a nested list.
    // After a block or an unknown element it is kept, because it cannot be
    // established that the display is unchanged.
    if (followsInlineContent && isTrailing) {
      element.remove();
    }
  });
}
