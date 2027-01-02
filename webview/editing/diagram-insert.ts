import { MERMAID_CLASS_NAME } from '../diagram/diagram-source';
import { createEmptyBlock, insertBlock, isEmptyBlock } from './block';
import { findCaretEdge } from './boundary-placement';
import { placeCaret } from './caret';
import type { NodeBoundary } from '../selection/selection-position';

/**
 * The source the insert dialog of a diagram starts with. A small flowchart that draws at once, so inserting it
 * unchanged shows a diagram rather than an empty card.
 */
export const DIAGRAM_SAMPLE_SOURCE = 'graph TD\n  A --> B';

/**
 * Inserts a diagram source block holding a source next to the reference.
 *
 * The block goes where a collapsible section would: immediately after a reference with content, or immediately
 * before an empty one, which stays behind as the line after the block. The caret never enters a diagram, so it is
 * placed at the start of the first line after the block, past other diagrams and horizontal rules. When no line
 * follows, an empty paragraph is added right after the block for it.
 *
 * Exceptions are not caught here; they are left to the caller's edit attempt.
 *
 * @param reference The element the operation acts on.
 * @param source The source of the diagram.
 * @returns `true` when the insert happened.
 */
export function insertDiagramSource(reference: Element, source: string): boolean {
  const document = reference.ownerDocument;
  const block = document.createElement('pre');
  block.className = MERMAID_CLASS_NAME;
  block.textContent = source;

  insertBlock(block, reference, isEmptyBlock(reference) ? 'before' : 'after');

  let placement = findLineAfter(block);
  if (placement === undefined) {
    const paragraph = createEmptyBlock(document, 'p');
    insertBlock(paragraph, block, 'after');
    placement = { container: paragraph, offset: 0 };
  }
  placeCaret(placement.container, placement.offset);
  return true;
}

/**
 * Returns the start of the first line after a diagram, among its following siblings.
 *
 * @param block The diagram source block.
 * @returns The position, or `undefined` when no line follows.
 */
function findLineAfter(block: Element): NodeBoundary | undefined {
  for (let next = block.nextSibling; next !== null; next = next.nextSibling) {
    const position = findCaretEdge(next, 'first');
    if (position !== undefined) {
      return position;
    }
  }
  return undefined;
}
