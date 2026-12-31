/**
 * Builds the element that stands in for the editor root.
 *
 * @param html The contents of the editor root.
 * @returns The editor root holding the contents.
 */
export function createRoot(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

/**
 * Puts the editor root into the document. Needed whenever the selection is used.
 *
 * @param html The contents of the editor root.
 * @returns The editor root placed in the document.
 */
export function mountRoot(html: string): HTMLElement {
  const root = createRoot(html);
  document.body.replaceChildren(root);
  return root;
}

/**
 * Looks up an element.
 *
 * @param root Where to search from.
 * @param selector A CSS selector.
 * @returns The element that was found.
 */
export function readElement(root: Element, selector: string): Element {
  const element = root.querySelector(selector);
  if (element === null) {
    throw new Error(`element not found: ${selector}`);
  }
  return element;
}

/**
 * Takes a text node out of a node's children.
 *
 * @param parent The parent node.
 * @param index The child index.
 * @returns The text node that was taken out.
 */
export function readChildText(parent: Node, index: number): Text {
  const node = parent.childNodes[index];
  if (!(node instanceof Text)) {
    throw new Error(`text not found: ${index}`);
  }
  return node;
}

/**
 * Builds a range whose ends are the two given positions.
 *
 * @param startNode The start's container.
 * @param startOffset The start's offset.
 * @param endNode The end's container.
 * @param endOffset The end's offset.
 * @returns The range that was built.
 */
export function createRange(
  startNode: Node,
  startOffset: number,
  endNode: Node,
  endOffset: number,
): Range {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

/**
 * Makes a range the current selection.
 *
 * @param range The range to select.
 */
export function select(range: Range): void {
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/**
 * Puts contents into the document and selects the part between the marks `[` and `]`, which are taken out.
 *
 * @param html The contents of the editor root. Each mark appears once, in text.
 * @returns The editor root placed in the document.
 */
export function mountSelection(html: string): HTMLElement {
  const root = mountRoot(html);
  const range = document.createRange();
  const start = takeMark(root, '[');
  range.setStart(start.node, start.offset);
  // Taking the end mark out can remove the text that holds the start. The live range follows that by itself.
  const end = takeMark(root, ']');
  range.setEnd(end.node, end.offset);
  select(range);
  return root;
}

/**
 * Writes a range as marks. Changes neither the tree nor the range.
 *
 * @param root The editor root.
 * @param range A range inside the editor root.
 * @returns The contents of the editor root, with `[` at the start of the range and `]` at its end.
 */
export function markRange(root: Element, range: Range): string {
  const copy = createRoot('');
  copy.append(...[...root.childNodes].map((child) => child.cloneNode(true)));
  const findCopy = (node: Node): Node => {
    if (node === root || node.parentNode === null) {
      return copy;
    }
    return findCopy(node.parentNode).childNodes[[...node.parentNode.childNodes].findIndex((child) => child === node)];
  };

  const start = createRange(
    findCopy(range.startContainer),
    range.startOffset,
    findCopy(range.endContainer),
    range.endOffset,
  );
  const end = start.cloneRange();
  end.collapse(false);
  end.insertNode(document.createTextNode(']'));
  start.insertNode(document.createTextNode('['));
  return copy.innerHTML;
}

/**
 * Takes a mark out of the text of the editor root.
 *
 * @param root The editor root.
 * @param mark The mark.
 * @returns The position the mark was at.
 */
function takeMark(root: Element, mark: string): { readonly node: Node; readonly offset: number } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const offset = node instanceof Text ? node.data.indexOf(mark) : -1;
    if (!(node instanceof Text) || offset < 0) {
      continue;
    }
    node.deleteData(offset, 1);
    const parent = node.parentNode;
    if (node.data.length > 0 || parent === null) {
      return { node, offset };
    }
    // Parsing never leaves an empty text behind, so a text that held only the mark goes away with it.
    const text = node;
    const index = [...parent.childNodes].findIndex((child) => child === text);
    text.remove();
    return { node: parent, offset: index };
  }
  throw new Error(`mark not found: ${mark}`);
}
