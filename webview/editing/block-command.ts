import { findContainingDiagramSource, isDiagramSource } from '../diagram/diagram-source';
import { applyAlert } from './alert-apply';
import type { AlertSelection } from './alert-apply';
import { BLOCK_TAG_NAMES, findBlock, isEmptyBlock, isHtmlWhitespaceOnly } from './block';
import { convertBlock, findDroppedBreak } from './block-convert';
import { BLOCK_KIND, isConvertibleBlock, readBlockKind } from './block-format';
import type { BlockKind, BlockRewriteProgress } from './block-format';
import { collectBareRunHeads, collectBareRuns, collectTargetBlocks } from './block-collect';
import { placeCaret, placeCaretAtStart, readSelectionRange } from './caret';
import { findDirectCell, placeRange, readCellRun, wrapCellRuns } from './cell-wrap';
import { countCharacters, findCountedNode, findCountedPosition, toSelectionPoint } from './character-count';
import type { CountRule, CountedPosition, SelectionPoint } from './character-count';
import { insertDetailsSection } from './details-insert';
import { isInsideSummary } from './details-section';
import { insertDiagramSource } from './diagram-insert';
import { insertHorizontalRule } from './horizontal-rule';
import { isListOperation, runListOperation } from './list-command';
import { insertAfterListItem } from './list-split';
import { findOwningItem, isItemLineParagraph, isListItem } from './list-structure';
import type { ListOperation } from './list-target';
import { isBetweenBlocksPosition, isEffectivelyEmpty } from './materialization';
import { convertQuoteLines, isBareBlockquote, planQuoteLines, splitQuoteLines } from './quote-code-block';
import type { QuoteLinePlan, QuoteLinePoints } from './quote-code-block';
import { findTableCell } from './table-grid';
import { insertTable, insertTableIntoListItem } from './table-insert';
import { findBareRunAt, readRangeEnd, resolveRangeEnd } from './target-block';
import { excludeTouchedLine, excludeTrailingDiagrams, readTargetRange } from './target-range';
import type { EditEndpointSelections } from '../history/edit-transaction-controller';

/**
 * A block operation: conversion to a given kind, the code block toggle, a horizontal rule, an alert selection, or
 * inserting a collapsible section.
 *
 * An alert operation carries the selection alone. No separate operation is made per trigger because markdown-style
 * input calls the same operation.
 *
 * Inserting a collapsible section carries no value. No separate operation is made per trigger, and
 * later feature units call this same operation too.
 *
 * The 4 list operations are only pulled in by their shape, so they are not defined in two places. Checking the
 * preconditions, the edit attempt, and recording and restoring the selection are shared here; the list side
 * holds only the body of the rewrite.
 *
 * Inserting a diagram source block carries the source the insert dialog confirmed.
 *
 * Inserting a table carries the number of rows and columns. The same operation is used whether it is called
 * from the grid or from the input fields of the table picker.
 */
export type BlockOperation =
  | { readonly kind: 'convert'; readonly to: BlockKind }
  | { readonly kind: 'toggleCodeBlock' }
  | { readonly kind: 'horizontalRule' }
  | { readonly kind: 'alert'; readonly to: AlertSelection }
  | { readonly kind: 'insertDetails' }
  | { readonly kind: 'insertDiagram'; readonly source: string }
  | { readonly kind: 'insertTable'; readonly rows: number; readonly columns: number }
  | ListOperation;

/** A block trigger: whether the operation arrived from a command or from an input dispatcher rule. */
export type BlockTrigger = 'command' | 'rule';

/**
 * The block command ports.
 *
 * None of them hold a value; each reads afresh on every call, because replacing the document replaces the
 * editing session. The editor root is received as a type that can take focus from a state with no caret.
 */
export interface BlockCommandPorts {
  /** Returns the editor root, or `undefined` before the document is mounted. */
  readEditorRoot(): HTMLElement | undefined;

  /** Returns whether an IME composition is in progress at the time of the call. */
  isComposing(): boolean;

  /** Returns whether even one input stop reason remains. */
  isInputStopped(): boolean;

  /**
   * The command path. Closes the edit attempt as complete only when the tree was changed.
   *
   * @param endpoints The selections to record at the endpoints of the standalone edit. If omitted, the selections
   *   captured at the endpoints are recorded.
   */
  runCommandEdit(kind: string, command: () => boolean, endpoints?: EditEndpointSelections): boolean;

  /** Ensures a target block at the start point of the current selection. */
  ensureTargetBlock(): Element | undefined;

  /** Leaves a single diagnostic line for maintainers. Not used to notify the user. */
  reportDiagnostic(detail: string): void;
}

/**
 * One end of a recorded selection.
 *
 * It is held by the content next to it, because an operation moves most nodes as they are. A character count alone would
 * not point at the same character when an item gains or loses a nested list: the whitespace between the words of that
 * item then becomes whitespace between blocks, or the other way round, and the count leaves only the latter out.
 */
interface RecordedEnd {
  /**
   * The position at the content next to the end, held by its node, or `undefined` when the editor root holds nothing to
   * count.
   */
  readonly held: CountedPosition | undefined;
  /**
   * The number of characters counted up to the end. It finds the position again when the operation exchanged the node for
   * another one, such as a `br` for a newline character.
   */
  readonly count: number;
  /**
   * Which content the end stays next to: the content after it for `start`, the content before it for `end`.
   *
   * Neither the count nor the content alone can tell the end of a block from the start of the next one.
   */
  readonly side: 'start' | 'end';
}

/**
 * A recorded selection that points at the same characters before and after an operation.
 *
 * It is taken over the contents of the editor root alone, rather than as a line and column of the serialized body. That
 * way it points at the same characters even when replacing an element changes the spelling of a line.
 */
export interface BlockSelection {
  /** The start, or the caret. */
  readonly start: RecordedEnd;
  /** The end. The same as the start for a caret. */
  readonly end: RecordedEnd;
  /**
   * The ordinal, in document order, of the empty block holding the selection, together with that element.
   *
   * Present only when that block holds both ends, which leaves a caret in it. An operation can exchange all that an empty
   * block holds. Removing an item reduces the blocks before it and shifts the ordinal, so the element is recorded
   * alongside it.
   */
  readonly emptyBlock?: { readonly index: number; readonly element: Element };
}

/**
 * How a recorded selection counts the contents of the editor root.
 *
 * The text of the body and replies of a comment counts although it does not show. It tells a caret at the end of the
 * annotated text, which stays in the comment, from one right after the comment.
 */
const BLOCK_SELECTION_COUNT: CountRule = { skipsHiddenWhitespace: true, skipsCommentText: false };

// The operations that insert a new block beside or into the reference, and place the caret themselves.
const INSERTION_KINDS: ReadonlySet<BlockOperation['kind']> = new Set([
  'horizontalRule',
  'insertDetails',
  'insertDiagram',
  'insertTable',
]);

/** A bare blockquote whose lines were turned into blocks, with what restoring the selection needs from it. */
interface QuoteLineConversion {
  /** The plan the conversion followed. */
  readonly plan: QuoteLinePlan;
  /** Where the ends of the selection that were inside the blockquote go. */
  readonly points: QuoteLinePoints;
  /** How many counted characters the blockquote lost. The `br` elements that separated lines leave the tree. */
  readonly lost: number;
}

/**
 * Runs a single operation, from checking the preconditions to closing the edit attempt.
 *
 * @param ports The block command ports.
 * @param operation The block operation.
 * @param trigger The block trigger.
 * @returns `true` when the tree was changed.
 */
export function runBlockOperation(
  ports: BlockCommandPorts,
  operation: BlockOperation,
  trigger: BlockTrigger,
): boolean {
  const root = ports.readEditorRoot();
  if (root === undefined || ports.isComposing() || ports.isInputStopped()) {
    return false;
  }

  if (readSelectionRange(root) === undefined) {
    // Right after an empty file is opened there is no selection until the body is clicked, and pressing a
    // toolbar item does not move focus. A single target is determined only when the editor root is effectively
    // empty, so the caret is placed only in that case.
    if (!isEffectivelyEmpty(root)) {
      return false;
    }
    root.focus();
    placeCaret(root, 0);
    if (readSelectionRange(root) === undefined) {
      return false;
    }
  }

  const command = (): boolean => rewrite(ports, root, operation);
  if (trigger === 'rule') {
    // The input dispatcher has already opened an edit attempt. Opening another would have the start rejected and
    // silently turn the operation into a no-op.
    return command();
  }
  return ports.runCommandEdit(readEditKind(operation), command);
}

/**
 * Determines whether inserting a diagram at the current selection would insert one. Changes neither the tree nor the
 * selection.
 *
 * A horizontal rule, a collapsible section and a table take their reference the same way, so the answer holds for them
 * too, and each insertion asks before it changes anything.
 *
 * The reference is read the way the operation decides it. An effectively empty editor root and a caret between blocks
 * each get a new paragraph, so a diagram goes in. A start inside a title takes no diagram, whatever block the title
 * holds. A start directly inside a cell gets a new paragraph too, and a bare blockquote is split so that the start's line
 * becomes a paragraph, so a diagram goes in unless the range reaches a block that an inline element of that line holds.
 * The bare runs the range covers directly inside the cell of the start, or directly inside the editor root when the start
 * is in no cell, are wrapped in paragraphs first, so a run that comes before every target block becomes the reference. The
 * bare line that a caret directly inside the editor root is at, or that a range starts right after, is wrapped as well.
 * Otherwise the first target is the reference, and a diagram goes in only beside an item or into a convertible block, and
 * not when that target is inside a title.
 *
 * @param ports The block command ports.
 * @returns `true` when the operation would insert a diagram.
 */
export function canInsertDiagram(ports: BlockCommandPorts): boolean {
  const root = ports.readEditorRoot();
  if (root === undefined || ports.isComposing() || ports.isInputStopped()) {
    return false;
  }

  const range = readTargetRange(root);
  if (range === undefined) {
    // Without a selection, the operation places the caret only in an effectively empty editor root.
    return isEffectivelyEmpty(root);
  }
  if (isEffectivelyEmpty(root) || isCaretBetweenBlocks(root)) {
    return true;
  }
  if (isInsideSummary(range.startContainer, root)) {
    return false;
  }
  if (isCaretAtBareLine(root, range)) {
    return true;
  }

  const targets = collectTargetBlocks(root, range);
  const first = targets.at(0);
  const line = readStartLine(root, range);
  if (line !== undefined && (first === undefined || !line.some((node) => node.contains(first)))) {
    return true;
  }
  const cell = findTableCell(range.startContainer, root);
  if (findBlock(range.startContainer, root) === cell) {
    // The start is in no block, or in none inside its cell, such as in a dl. The paragraph that the first bare run is
    // wrapped in is then the reference, in place of the cell, unless another target block comes before the run or lies
    // inside it, such as the title of a collapsible section in an ins. That block may take no diagram.
    const run = collectBareRuns(cell ?? root, coverLineBeforeStart(root, range)).at(0);
    if (
      run !== undefined
      && (first === cell || (first !== undefined && isBefore(run[run.length - 1], first)))
      && (cell === undefined || !endsInEmptyLine(root, run))
    ) {
      return true;
    }
  }
  const reference = readInsertionReference(targets, root);
  return reference !== undefined
    && (isListItem(reference) || isItemLineParagraph(reference) || isConvertibleBlock(reference));
}

/**
 * Records the selection as it stands before an operation.
 *
 * An end at the start of a block is recorded where the target range ends, at the end of the content before it. That
 * covers the same characters, while an end recorded after the indentation of that block would come back inside a block
 * the operation left as it was. An end at the start of a line of a bare blockquote stays where it is, because the line
 * before it is in the same block.
 *
 * @param root The editor root.
 * @param dropped The `br` elements the operation drops from the end of blocks. The record leaves them out, so that it
 *   points at the same characters once they are gone.
 * @returns The recorded selection, or `undefined` when the selection lies outside the editor root.
 */
export function readBlockSelection(root: Element, dropped?: ReadonlySet<Element>): BlockSelection | undefined {
  const selected = readSelectionRange(root);
  if (selected === undefined) {
    return undefined;
  }
  const covered = excludeTouchedLine(selected, root);
  const range = findBlock(covered.endContainer, root) === findBlock(selected.endContainer, root) ? selected : covered;

  const start = recordStart(root, range, dropped);
  const end = range.collapsed
    ? start
    : recordEnd(root, countContentBefore(root, range.endContainer, range.endOffset, dropped), 'end', dropped);
  const block = findBlock(range.startContainer, root);
  return block !== undefined && isEmptyBlock(block) && block.contains(range.endContainer)
    ? { start, end, emptyBlock: { index: collectBlocks(root).indexOf(block), element: block } }
    : { start, end };
}

/**
 * Records the start of a range, or a caret.
 *
 * It stays next to the content after it, except at the end of a block, where that content is in another block and the
 * start stays at the end of its own.
 *
 * @param root The editor root.
 * @param range The range.
 * @param dropped The `br` elements to leave out of the record.
 * @returns The recorded start.
 */
function recordStart(root: Element, range: Range, dropped: ReadonlySet<Element> | undefined): RecordedEnd {
  const count = countContentBefore(root, range.startContainer, range.startOffset, dropped);
  const before = recordEnd(root, count, 'end', dropped);
  const after = recordEnd(root, count, 'start', dropped);
  const block = findBlock(range.startContainer, root);
  return block !== undefined
    && findBlock(findRecordedContent(root, before).node, root) === block
    && findBlock(findRecordedContent(root, after).node, root) !== block
    ? before
    : after;
}

/**
 * Records one end of the selection from its character count.
 *
 * @param root The editor root.
 * @param count The number of characters counted up to the end.
 * @param side Which content the end stays next to.
 * @param dropped The `br` elements that were left out of the count.
 * @returns The recorded end.
 */
function recordEnd(
  root: Element,
  count: number,
  side: 'start' | 'end',
  dropped: ReadonlySet<Element> | undefined,
): RecordedEnd {
  return { held: findCountedNode(root, count, side, BLOCK_SELECTION_COUNT, dropped), count, side };
}

/**
 * Restores the selection to the recorded position.
 *
 * @param root The editor root.
 * @param selection The recorded selection.
 */
export function restoreBlockSelection(root: Element, selection: BlockSelection): void {
  const view = root.ownerDocument.defaultView;
  const domSelection = view?.getSelection();
  if (domSelection === null || domSelection === undefined) {
    return;
  }

  if (selection.emptyBlock !== undefined) {
    // Restore into the recorded element if it is still there. If a replacement took it out, restore into the
    // replacement at the same ordinal.
    const { index, element } = selection.emptyBlock;
    const block: Element | undefined = root.contains(element) ? element : collectBlocks(root)[index];
    if (block !== undefined) {
      placeCaretAtStart(block);
      return;
    }
  }

  const start = findRecordedPosition(root, selection.start);
  const end = selection.end.count === selection.start.count ? start : findRecordedPosition(root, selection.end);
  const range = root.ownerDocument.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  domSelection.removeAllRanges();
  domSelection.addRange(range);
}

/**
 * Finds the position that a recorded end goes back to.
 *
 * @param root The editor root.
 * @param recorded The recorded end.
 * @param lost How many of the characters counted before the end left the tree.
 * @returns The position. Never in the source of a diagram.
 */
function findRecordedPosition(root: Element, recorded: RecordedEnd, lost = 0): SelectionPoint {
  return leaveDiagram(root, findRecordedContent(root, recorded, lost), recorded.side);
}

/**
 * Finds the position at the content that a recorded end stays next to.
 *
 * @param root The editor root.
 * @param recorded The recorded end.
 * @param lost How many of the characters counted before the end left the tree.
 * @returns The position, which may be in the source of a diagram.
 */
function findRecordedContent(root: Element, { held, count, side }: RecordedEnd, lost = 0): SelectionPoint {
  if (held !== undefined && root.contains(held.node)) {
    return toSelectionPoint(held, root);
  }
  return findCountedPosition(root, count - lost, side, BLOCK_SELECTION_COUNT) ?? { node: root, offset: 0 };
}

/**
 * Moves a position in the source of a diagram to beside the diagram: before it for the start of the selection, after it
 * for the end.
 *
 * The source does not show. With an end of the selection in it, whatever is typed next is dropped, and a start in it
 * makes the toolbar show a code block.
 *
 * @param root The editor root.
 * @param point The position.
 * @param side Whether the position is for the start or the end of the selection.
 * @returns The position beside the diagram, or the same position when it is in no diagram.
 */
function leaveDiagram(root: Element, point: SelectionPoint, side: 'start' | 'end'): SelectionPoint {
  const diagram = findContainingDiagramSource(point.node, root);
  const parent = diagram?.parentNode ?? null;
  if (diagram === undefined || parent === null) {
    return point;
  }
  const index = [...parent.childNodes].indexOf(diagram);
  return { node: parent, offset: side === 'start' ? index : index + 1 };
}

/**
 * Runs the body of a single operation, from recording the selection through restoring it.
 *
 * It returns whether the tree was changed instead of letting an exception escape so that, even when the rewrite
 * fails partway through, whatever was changed can still be closed as an edit. Aborting would leave the display
 * and the saved content out of step.
 *
 * @param ports The block command ports.
 * @param root The editor root.
 * @param operation The block operation.
 * @returns `true` when the tree was changed.
 */
function rewrite(ports: BlockCommandPorts, root: HTMLElement, operation: BlockOperation): boolean {
  // Where no block goes in, nothing may be wrapped or split to make room for one either. Every insertion takes its
  // reference the way a diagram does, so the answer for a diagram decides for all of them.
  if (INSERTION_KINDS.has(operation.kind) && !canInsertDiagram(ports)) {
    return false;
  }

  const progress: BlockRewriteProgress = { changed: false };
  let captured = readBlockSelection(root);
  const conversions: QuoteLineConversion[] = [];

  try {
    // Ensuring a target materializes the editor root, and the return value does not say whether it did, so this
    // is read beforehand.
    // A collapsed caret at a between-blocks position also has no target block until ensuring a target block creates a
    // paragraph at that position, so the same branch creates the paragraph before operating.
    if (isEffectivelyEmpty(root) || isCaretBetweenBlocks(root)) {
      const paragraph = ports.ensureTargetBlock();
      if (paragraph !== undefined) {
        progress.changed = true;
        // The selection from before materialization points directly beneath the editor root. Restoring it would
        // put the caret outside the paragraph, so it is recorded again.
        captured = readBlockSelection(root);
        runOperation(operation, [paragraph], root, progress, conversions);
      }
    } else {
      // The bare runs directly inside the cell of the start are wrapped in paragraphs before the targets are decided. If
      // the cell itself were the target, neither conversion nor list creation could act on it and nothing would happen.
      // Wrapping moves nodes and shifts the character counts of the captured selection, so the selection is captured
      // again on the wrapped tree for the restore after the operation. Wrapping keeps the ends the user chose, not those
      // of the target range: reading the target range again from its own end could leave out one more line.
      const range = readSelectionRange(root);
      if (range !== undefined && wrapCellRuns(root, range, progress, excludeTouchedLine(range, root)) !== undefined) {
        captured = readBlockSelection(root);
      }
      // Splitting removes the br elements between the covered lines, which the captured selection counted, so the
      // selection is captured again on the split tree, the same as after wrapping cell runs.
      if (splitQuoteForOperation(root, operation, progress)) {
        captured = readBlockSelection(root);
      }
      // The selection is captured again after wrapping runs directly inside the editor root too. A caret in such a run was
      // in no block before, so what was captured could not tell the end of its block from the start of the next one.
      if (wrapRootRuns(ports, root, progress)) {
        captured = readBlockSelection(root);
      }
      const selected = readSelectionRange(root);
      const targets = selected === undefined
        ? []
        : collectTargetBlocks(root, readOperationRange(root, operation, selected));
      // The selection is captured again without the br elements the conversion drops. An end after them would otherwise
      // come back one character too far for each.
      const dropped = collectDroppedBreaks(operation, targets);
      if (dropped.size > 0) {
        captured = readBlockSelection(root, dropped);
      }
      runOperation(operation, targets, root, progress, conversions);
    }
  } catch (error) {
    ports.reportDiagnostic(`Could not finish the block operation: ${String(error)}`);
  }

  // A horizontal rule has already put the caret in the paragraph it inserted; restoring must not overwrite it.
  // Inserting a collapsible section is the same way: the caret it placed in the title is left alone.
  // Inserting a table likewise leaves the caret it placed in the first cell alone, and inserting a diagram source
  // block the caret it placed on the first line after the block.
  if (progress.changed && captured !== undefined && !INSERTION_KINDS.has(operation.kind)) {
    if (conversions.length > 0) {
      restoreQuoteLineSelection(root, captured, conversions);
    } else {
      restoreBlockSelection(root, captured);
    }
  }
  return progress.changed;
}

/**
 * Restores the selection after the lines of bare blockquotes were turned into blocks.
 *
 * The `br` elements that separated the lines counted as characters and left the tree, so a recorded count no longer
 * points at the same characters. An end that was inside such a blockquote goes to the position the conversion
 * returned, and the count of an end outside is taken less what the blockquotes before it lost.
 *
 * @param root The editor root.
 * @param captured The selection recorded before the operation.
 * @param conversions The conversions made by the operation.
 */
function restoreQuoteLineSelection(
  root: Element,
  captured: BlockSelection,
  conversions: readonly QuoteLineConversion[],
): void {
  const domSelection = root.ownerDocument.defaultView?.getSelection();
  if (domSelection === null || domSelection === undefined) {
    return;
  }

  const start = conversions.find((conversion) => conversion.points.start !== undefined)?.points.start
    ?? findRecordedPosition(root, captured.start, countLostBefore(conversions, 'start'));
  const end = conversions.find((conversion) => conversion.points.end !== undefined)?.points.end
    ?? (captured.end.count === captured.start.count
      ? start
      : findRecordedPosition(root, captured.end, countLostBefore(conversions, 'end')));
  const range = root.ownerDocument.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  domSelection.removeAllRanges();
  domSelection.addRange(range);
}

/**
 * Returns how many counted characters the converted blockquotes before one end of the selection lost.
 *
 * @param conversions The conversions made by the operation.
 * @param side The end of the selection.
 * @returns The number of characters.
 */
function countLostBefore(conversions: readonly QuoteLineConversion[], side: 'start' | 'end'): number {
  let lost = 0;
  for (const conversion of conversions) {
    if (conversion.plan[side].place === 'after') {
      lost += conversion.lost;
    }
  }
  return lost;
}

/**
 * Splits the lines of the bare blockquote an insertion or a list creation acts on into paragraphs inside it, and puts
 * the selection back on the same characters.
 *
 * Without the split, the blockquote itself is the reference or the target: a horizontal rule, table, collapsible
 * section or diagram lands after it, and a list replaces it. Once split, the paragraph of the caret's line is the
 * reference or the target, so the same rules as outside a blockquote put the block inside it.
 *
 * @param root The editor root.
 * @param operation The block operation.
 * @param progress The holder of whether the tree was changed.
 * @returns `true` when a blockquote was split.
 */
function splitQuoteForOperation(root: Element, operation: BlockOperation, progress: BlockRewriteProgress): boolean {
  const selected = readSelectionRange(root);
  if (selected === undefined) {
    return false;
  }
  const range = readOperationRange(root, operation, selected);
  const quote = findQuoteToSplit(root, operation, range);
  if (quote === undefined) {
    return false;
  }

  const plan = planQuoteLines(quote, range);
  // An end outside the blockquote is not moved by the rewrite, so it is kept as it is.
  const outsideStart = { node: selected.startContainer, offset: selected.startOffset };
  const outsideEnd = { node: selected.endContainer, offset: selected.endOffset };
  // The rewrite changes the tree as soon as it starts. Setting the progress first closes whatever changed as an edit
  // even if it fails partway.
  progress.changed = true;
  const points = splitQuoteLines(plan);

  const domSelection = root.ownerDocument.defaultView?.getSelection();
  if (domSelection === null || domSelection === undefined) {
    return true;
  }
  const start = points.start ?? outsideStart;
  const end = points.end ?? outsideEnd;
  const restored = root.ownerDocument.createRange();
  restored.setStart(start.node, start.offset);
  restored.setEnd(end.node, end.offset);
  domSelection.removeAllRanges();
  domSelection.addRange(restored);
  return true;
}

/**
 * Returns the target range of an operation, which decides the target blocks and the blockquote to split.
 *
 * A list operation leaves out the diagrams at its end. A list is created only from blocks directly inside the element
 * that holds the whole range, and a diagram after a blockquote would make that element the one around the blockquote.
 *
 * @param root The editor root.
 * @param operation The block operation.
 * @param selected The selection range.
 * @returns The target range.
 */
function readOperationRange(root: Element, operation: BlockOperation, selected: Range): Range {
  const range = excludeTouchedLine(selected, root);
  return isListOperation(operation) ? excludeTrailingDiagrams(range, root) : range;
}

/**
 * Returns the bare blockquote whose lines an operation splits before acting.
 *
 * The cases follow how the reference and the targets are decided outside a blockquote. An insertion takes the target
 * at the start as its reference, so a blockquote holding the start is split. A list is created only from a single
 * target when the range stays inside one block, and a blockquote that a longer range passes through stays as it is,
 * so only a range inside the blockquote splits it. Toggling a list from inside an item works on the item instead.
 *
 * @param root The editor root.
 * @param operation The block operation.
 * @param range The target range.
 * @returns The blockquote to split, or `undefined` when nothing is split.
 */
function findQuoteToSplit(root: Element, operation: BlockOperation, range: Range): Element | undefined {
  const block = findBlock(range.startContainer, root);
  if (block === undefined || !isBareBlockquote(block)) {
    return undefined;
  }
  switch (operation.kind) {
    case 'horizontalRule':
    case 'insertDetails':
    case 'insertDiagram':
    case 'insertTable':
      return block;
    case 'toggleList':
      if (findOwningItem(range.startContainer, root) !== undefined) {
        return undefined;
      }
      return block.contains(range.endContainer) ? block : undefined;
    case 'createList':
      return block.contains(range.endContainer) ? block : undefined;
    default:
      return undefined;
  }
}

/**
 * Determines whether a collapsed caret is at a between-blocks position.
 *
 * @param root The editor root.
 * @returns `true` if a collapsed caret is at a between-blocks position.
 */
function isCaretBetweenBlocks(root: Element): boolean {
  const range = readSelectionRange(root);
  return range !== undefined
    && range.collapsed
    && isBetweenBlocksPosition(root, range.startContainer, range.startOffset);
}

/**
 * Determines whether a target range is a caret at a bare line directly inside the editor root.
 *
 * A caret between the children of the editor root is inside no node of the line, so it covers no bare run even though it
 * shows at an edge of that line.
 *
 * @param root The editor root.
 * @param range The target range.
 * @returns `true` if the range is collapsed, is in no block, and is at a bare line.
 */
function isCaretAtBareLine(root: Element, range: Range): boolean {
  return range.collapsed
    && findBlock(range.startContainer, root) === undefined
    && findBareRunAt(root, range.startContainer, range.startOffset) !== undefined;
}

/**
 * Extends a target range over the bare line it starts right after.
 *
 * A start at the end of a paragraph keeps that paragraph among the targets. A start at the end of a bare line comes back
 * between the children of the editor root after a save or an undo, where the range covers no node of the line.
 *
 * @param root The editor root.
 * @param range The target range.
 * @returns A new range that starts before the last node of that line. The range itself when it is a caret or does not
 *   start right after a bare line.
 */
function coverLineBeforeStart(root: Element, range: Range): Range {
  if (range.collapsed || range.startContainer !== root || range.startOffset === 0) {
    return range;
  }
  const before = root.childNodes[range.startOffset - 1];
  if (findBareRunAt(root, root, range.startOffset) !== before) {
    return range;
  }
  const covered = range.cloneRange();
  covered.setStartBefore(before);
  return covered;
}

/**
 * Returns what the paragraph of the start will hold when an insertion makes one: for a start directly inside a cell, or
 * in a bare blockquote. Changes neither the tree nor the selection.
 *
 * @param root The editor root.
 * @param range The target range.
 * @returns The nodes, or an empty list for a paragraph that starts empty. `undefined` when no paragraph is made for the
 *   start.
 */
function readStartLine(root: Element, range: Range): readonly Node[] | undefined {
  const start = findBlock(range.startContainer, root);
  if (start !== undefined && isBareBlockquote(start)) {
    const { lines, first } = planQuoteLines(start, range);
    return lines[first].nodes;
  }
  if (findDirectCell(root, range.startContainer) === undefined) {
    return undefined;
  }
  return readCellRun(root, range.startContainer, range.startOffset)?.nodes ?? [];
}

/**
 * Returns the reference of an insertion: the first target block.
 *
 * A heading or another block inside a title is not one, the same as the title itself. A range that starts outside a title
 * can still have such a block as its first target, and the new block would land in the title beside it.
 *
 * @param targets The target blocks.
 * @param root The editor root.
 * @returns The reference, or `undefined` when there is no target or the first one is inside a title.
 */
function readInsertionReference(targets: readonly Element[], root: Element): Element | undefined {
  const reference = targets.at(0);
  return reference === undefined || isInsideSummary(reference, root) ? undefined : reference;
}

/**
 * Wraps the bare runs directly inside the editor root that the target range covers in paragraphs, and puts the
 * selection back where the user made it.
 *
 * Wrapping moves nodes and pushes the ends of the selection out of them. The ends are held by their own nodes, the same
 * as when the runs of a cell are wrapped, because a character count cannot tell the end of a block from the start of the
 * next one and would drop the block of the start from the targets.
 *
 * A position between the children of the editor root is in no node of the bare line it is at. The line that a caret is at,
 * and the one that a range starts right after, are wrapped as well.
 *
 * @param ports The block command ports.
 * @param root The editor root.
 * @param progress The holder of whether the tree was changed. Set to true each time a run is wrapped.
 * @returns `true` when a run was wrapped.
 */
function wrapRootRuns(ports: BlockCommandPorts, root: Element, progress: BlockRewriteProgress): boolean {
  const range = readSelectionRange(root);
  if (range === undefined) {
    return false;
  }
  const covered = excludeTouchedLine(range, root);
  const heads = collectBareRunHeads(root, coverLineBeforeStart(root, covered));
  if (heads.length === 0) {
    // Ensuring a target from the selection as it is wraps the line and puts the selection back by itself.
    if (!isCaretAtBareLine(root, covered) || ports.ensureTargetBlock() === undefined) {
      return false;
    }
    progress.changed = true;
    return true;
  }

  const start = readRangeEnd(root, range.startContainer, range.startOffset);
  const end = readRangeEnd(root, range.endContainer, range.endOffset);
  let wrapped = false;
  for (const head of heads) {
    // Ensuring a target acts only on the single start point of the range it is given, so it is called once per
    // run with the caret at that run's first node.
    placeCaret(head, 0);
    if (ports.ensureTargetBlock() !== undefined) {
      // Recorded per run, so that an exception on a later run still leaves everything wrapped so far closable
      // as a change.
      progress.changed = true;
      wrapped = true;
    }
  }
  placeRange(range, resolveRangeEnd(root, start), resolveRangeEnd(root, end));
  return wrapped;
}

/**
 * Collects the `br` elements that an operation drops from the end of the target blocks.
 *
 * Only a conversion to a code block drops any: such a `br` shows no line, and no code block keeps one. The opposite
 * conversion turns the newline at the end of a code block into such a `br`, so a count that always left them out would
 * come back wrong there.
 *
 * @param operation The block operation.
 * @param targets The target blocks.
 * @returns The `br` elements.
 */
function collectDroppedBreaks(operation: BlockOperation, targets: readonly Element[]): Set<Element> {
  const dropped = new Set<Element>();
  if (operation.kind !== 'convert' && operation.kind !== 'toggleCodeBlock') {
    return dropped;
  }
  if (readTargetKind(operation, targets) !== BLOCK_KIND.codeBlock) {
    return dropped;
  }
  for (const target of targets) {
    // A bare blockquote is not replaced. What its lines lose is measured with them.
    const lineBreak = isBareBlockquote(target) ? undefined : findDroppedBreak(target);
    if (lineBreak !== undefined) {
      dropped.add(lineBreak);
    }
  }
  return dropped;
}

/**
 * Rewrites the tree according to the operation.
 *
 * @param operation The block operation.
 * @param targets The target blocks.
 * @param root The editor root. List operations use it to read the selection and the owning item.
 * @param progress The holder of whether the tree was changed.
 * @param conversions Receives the bare blockquotes whose lines were turned into blocks.
 */
function runOperation(
  operation: BlockOperation,
  targets: readonly Element[],
  root: Element,
  progress: BlockRewriteProgress,
  conversions: QuoteLineConversion[],
): void {
  if (isListOperation(operation)) {
    runListOperation(operation, targets, root, progress);
    return;
  }

  if (operation.kind === 'horizontalRule') {
    const reference = readInsertionReference(targets, root);
    if (reference === undefined) {
      return;
    }
    // Inserting inside an item would produce invalid nesting, so before checking convertibility, hand it to the
    // branch that splits the list and inserts in the gap.
    if (insertAfterListItem(reference, insertHorizontalRule, progress) || !isConvertibleBlock(reference)) {
      return;
    }
    if (insertHorizontalRule(reference)) {
      progress.changed = true;
    }
    return;
  }

  if (operation.kind === 'insertDetails') {
    // Shaped as the same kind of branch as the horizontal rule. From a list item it is inserted into the gap where the
    // list is split. The content of a bare cell has already been wrapped in a paragraph before the targets were
    // decided, and that paragraph becomes the reference.
    const reference = readInsertionReference(targets, root);
    if (reference === undefined) {
      return;
    }
    if (insertAfterListItem(reference, insertDetailsSection, progress) || !isConvertibleBlock(reference)) {
      return;
    }
    if (insertDetailsSection(reference)) {
      progress.changed = true;
    }
    return;
  }

  if (operation.kind === 'insertDiagram') {
    // The same branch as the collapsible section, so a diagram lands in the same places. canInsertDiagram reads the same
    // decision ahead of the insert dialog and of all four insertions, so a change to any of them goes there too.
    const reference = readInsertionReference(targets, root);
    if (reference === undefined) {
      return;
    }
    const insert = (gap: Element): boolean => insertDiagramSource(gap, operation.source);
    if (insertAfterListItem(reference, insert, progress) || !isConvertibleBlock(reference)) {
      return;
    }
    if (insert(reference)) {
      progress.changed = true;
    }
    return;
  }

  if (operation.kind === 'insertTable') {
    const reference = readInsertionReference(targets, root);
    if (reference === undefined) {
      return;
    }
    // The list item branch comes before the convertibility check. A paragraph that is an item line is not
    // convertible, so checking first would end without doing anything. The list is not split; the table goes
    // inside the item.
    const intoItem = isListItem(reference) || isItemLineParagraph(reference);
    if (!intoItem && !isConvertibleBlock(reference)) {
      return;
    }
    // Inserting a table starts changing the tree as soon as it is called. The progress is set before the call,
    // so that even if an exception occurs partway, what was inserted is closed as completed and the display
    // and the saved content do not disagree.
    const changedBefore = progress.changed;
    progress.changed = true;
    const inserted = intoItem
      ? insertTableIntoListItem(reference, operation.rows, operation.columns)
      : insertTable(reference, operation.rows, operation.columns);
    progress.changed = inserted || changedBefore;
    return;
  }

  if (operation.kind === 'alert') {
    applyAlert(targets, operation.to, progress, root);
    return;
  }

  const to = readTargetKind(operation, targets);
  if (to === undefined) {
    return;
  }
  // A bare blockquote is not replaced by a code block; the lines the selection covers become one inside it. Every
  // blockquote is planned before anything is rewritten, because rewriting moves the nodes the selection points into.
  const plans = to === BLOCK_KIND.codeBlock ? planQuoteTargets(root, targets) : new Map<Element, QuoteLinePlan>();
  for (const target of targets) {
    const plan = plans.get(target);
    if (plan !== undefined) {
      conversions.push(convertQuote(plan, progress));
      continue;
    }
    if (convertBlock(target, to) !== undefined) {
      progress.changed = true;
    }
  }
}

/**
 * Plans the lines of every bare blockquote among the targets.
 *
 * @param root The editor root.
 * @param targets The target blocks.
 * @returns The plans keyed by blockquote. Empty when there is no selection.
 */
function planQuoteTargets(root: Element, targets: readonly Element[]): Map<Element, QuoteLinePlan> {
  const plans = new Map<Element, QuoteLinePlan>();
  const range = readTargetRange(root);
  if (range === undefined) {
    return plans;
  }
  for (const target of targets) {
    if (isBareBlockquote(target)) {
      plans.set(target, planQuoteLines(target, range));
    }
  }
  return plans;
}

/**
 * Turns the covered lines of a bare blockquote into a code block and measures what the blockquote lost.
 *
 * @param plan The plan of the blockquote.
 * @param progress The holder of whether the tree was changed.
 * @returns The conversion.
 */
function convertQuote(plan: QuoteLinePlan, progress: BlockRewriteProgress): QuoteLineConversion {
  const before = countQuote(plan.quote);
  // The rewrite changes the tree as soon as it starts. Setting the progress first closes whatever changed as an
  // edit even if it fails partway.
  progress.changed = true;
  const points = convertQuoteLines(plan);
  return { plan, points, lost: before - countQuote(plan.quote) };
}

/**
 * Returns the target kind of a conversion.
 *
 * The code block toggle decides its direction from the kind of the first target alone. Deciding it from a kind
 * partway through the list would disagree with the direction the button's pressed state shows. A diagram is passed over,
 * because it is never rewritten: taking it for a code block would turn the direction back to a paragraph, which
 * leaves the paragraphs selected with it as they are.
 *
 * @param operation A block operation that converts the kind of its targets.
 * @param targets The target blocks.
 * @returns The target kind, or `undefined` when there is no target other than a diagram.
 */
function readTargetKind(
  operation: Exclude<
    BlockOperation,
    | { kind: 'horizontalRule' }
    | { kind: 'alert' }
    | { kind: 'insertDetails' }
    | { kind: 'insertDiagram' }
    | { kind: 'insertTable' }
    | ListOperation
  >,
  targets: readonly Element[],
): BlockKind | undefined {
  if (operation.kind === 'convert') {
    return operation.to;
  }
  const first = targets.find((target) => !isDiagramSource(target));
  if (first === undefined) {
    return undefined;
  }
  return readBlockKind(first) === BLOCK_KIND.codeBlock ? BLOCK_KIND.paragraph : BLOCK_KIND.codeBlock;
}

/**
 * Returns the edit kind used when sending a single operation as one standalone edit.
 *
 * History groups only typing and deletion, so the spelling merely has to differ from both of theirs.
 * Alert operations share a single spelling rather than one per selection. Standalone edits are never grouped, so
 * there is nothing to tell apart.
 *
 * @param operation The block operation.
 * @returns The edit kind.
 */
function readEditKind(operation: BlockOperation): string {
  return `block:${operation.kind === 'convert' ? operation.to : operation.kind}`;
}

/**
 * Returns the blocks in document order.
 *
 * @param root The editor root.
 * @returns The blocks.
 */
function collectBlocks(root: Element): Element[] {
  const blocks: Element[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Element && BLOCK_TAG_NAMES.has(node.localName)) {
      blocks.push(node);
    }
  }
  return blocks;
}

/**
 * Returns the number of characters counted up to a boundary.
 *
 * @param root The editor root.
 * @param container The container of the boundary.
 * @param offset The position of the boundary.
 * @param dropped The `br` elements to leave out of the count.
 * @returns The number of characters.
 */
function countContentBefore(
  root: Element,
  container: Node,
  offset: number,
  dropped?: ReadonlySet<Element>,
): number {
  return countCharacters(root, { node: root, offset: 0 }, { node: container, offset }, BLOCK_SELECTION_COUNT, dropped);
}

/**
 * Returns the number of characters that a blockquote counts as in a recorded selection.
 *
 * @param quote The blockquote.
 * @returns The number of characters. One for an empty blockquote, which counts by itself rather than by its contents.
 */
function countQuote(quote: Element): number {
  return isEmptyBlock(quote) ? 1 : countContentBefore(quote, quote, quote.childNodes.length);
}

/**
 * Determines whether the selection ends in a bare run that is an empty line.
 *
 * Wrapping such a run of a cell puts the end at the start of the paragraph. The selection then only reaches the start of
 * that line, so an operation leaves the paragraph out of its targets.
 *
 * @param root The editor root.
 * @param run The nodes of a bare run that the target range covers.
 * @returns `true` when a `br` is all the run holds and the selection does not go past the run.
 */
function endsInEmptyLine(root: Element, run: readonly Node[]): boolean {
  const content = run.filter((node) => !(node instanceof Text && isHtmlWhitespaceOnly(node.data)));
  // The part of the selection after the run. Moving the start past the end collapses it.
  const rest = readSelectionRange(root)?.cloneRange();
  rest?.setStartAfter(run[run.length - 1]);
  return rest?.collapsed === true
    && content.length === 1
    && content[0] instanceof Element
    && content[0].localName === 'br';
}

/**
 * Determines whether a node ends before another starts, in document order.
 *
 * @param node The node to check.
 * @param other The node to compare with.
 * @returns `true` when `node` comes before `other`, but not when `other` lies inside it.
 */
function isBefore(node: Node, other: Node): boolean {
  return node.compareDocumentPosition(other) === Node.DOCUMENT_POSITION_FOLLOWING;
}
