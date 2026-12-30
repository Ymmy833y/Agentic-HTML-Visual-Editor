import { describe, expect, it } from 'vitest';

import { createLocalizer } from '../../common/index';
import type { BlockCommandPorts } from '../../webview/editing/block-command';
import { readSelectionRange } from '../../webview/editing/caret';
import { DIAGRAM_SAMPLE_SOURCE } from '../../webview/editing/diagram-insert';
import { ensureTargetBlock } from '../../webview/editing/target-block';
import type { ActionDialogResult, ActionDialogSpec } from '../../webview/ui/action-dialog';
import {
  buildDiagramDialogSpec,
  buildDiagramInsertDialogSpec,
  openDiagramDialog,
  openDiagramInsertDialog,
} from '../../webview/ui/diagram-dialog';
import type { DiagramDialogPorts, DiagramInsertDialogPorts } from '../../webview/ui/diagram-dialog';
import { createRange, mountRoot, readChildText, readElement, select } from './helpers/format-dom';

// An empty catalog resolves every key to itself, which shows which message each place asks for.
const LOCALIZER = createLocalizer({});

/** The state of the editing area the insert dialog is asked to open for. */
interface InsertState {
  readonly composing?: boolean;
  readonly stopped?: boolean;
  /** Runs while the dialog is open. */
  readonly whileOpen?: () => void;
}

/**
 * Creates the ports of the diagram insert dialog, answering the dialog with a fixed result and recording the edit
 * kinds of the edits begun.
 *
 * @param root The editor root.
 * @param result The result the dialog returns.
 * @param state Whether a composition is in progress, whether input is stopped, and what happens while the dialog is open.
 * @returns The ports, the specs the dialog was opened with and the edit kinds.
 */
function createInsertPorts(
  root: HTMLElement,
  result: ActionDialogResult,
  state: InsertState = {},
): { ports: DiagramInsertDialogPorts; specs: ActionDialogSpec[]; edits: string[] } {
  const specs: ActionDialogSpec[] = [];
  const edits: string[] = [];
  const blockPorts: BlockCommandPorts = {
    readEditorRoot: () => root,
    isComposing: () => state.composing === true,
    isInputStopped: () => state.stopped === true,
    runCommandEdit: (kind, command) => {
      edits.push(kind);
      return command();
    },
    ensureTargetBlock: () => ensureTargetBlock(root, readSelectionRange(root)),
    reportDiagnostic: () => undefined,
  };
  const ports: DiagramInsertDialogPorts = {
    blockPorts,
    openDialog: (spec) => {
      specs.push(spec);
      state.whileOpen?.();
      return Promise.resolve(result);
    },
    localizer: LOCALIZER,
  };
  return { ports, specs, edits };
}

/**
 * Mounts an editor root and puts the caret after the first character of the text that starts an element.
 *
 * @param html The contents of the editor root.
 * @param selector The CSS selector of the element.
 * @returns The editor root.
 */
function mountWithCaret(html: string, selector: string): HTMLElement {
  const root = mountRoot(html);
  const text = readChildText(readElement(root, selector), 0);
  select(createRange(text, 1, text, 1));
  return root;
}

/**
 * Creates the ports of the diagram dialog, answering the dialog with a fixed result and recording the edits asked for.
 *
 * @param root The editor root.
 * @param result The result the dialog returns.
 * @returns The ports, the specs the dialog was opened with and the edits asked for.
 */
function createPorts(
  root: Element,
  result: ActionDialogResult,
): { ports: DiagramDialogPorts; specs: ActionDialogSpec[]; calls: string[] } {
  const specs: ActionDialogSpec[] = [];
  const calls: string[] = [];
  const ports: DiagramDialogPorts = {
    readEditorRoot: () => root,
    isComposing: () => false,
    isInputStopped: () => false,
    openDialog: (spec) => {
      specs.push(spec);
      return Promise.resolve(result);
    },
    updateSource: (_block, source) => {
      calls.push(`update:${source}`);
      return true;
    },
    removeDiagram: () => {
      calls.push('remove');
      return true;
    },
    localizer: LOCALIZER,
    reportDiagnostic: () => undefined,
  };
  return { ports, specs, calls };
}

describe('the spec of the diagram dialog', () => {
  it('holds one multi-line field with the current source, the save, cancel and delete labels, and rejects an empty source', () => {
    const spec = buildDiagramDialogSpec(LOCALIZER, 'graph TD');

    expect([
      spec.fields,
      [spec.confirmLabel, spec.cancelLabel, spec.extraActionLabel],
      spec.validate?.({ source: ' \n ' }),
      spec.validate?.({ source: 'graph TD' }),
    ]).toEqual([
      [{ name: 'source', label: 'diagramDialog.source', initialValue: 'graph TD', multiline: true, required: true }],
      ['diagramDialog.save', 'diagramDialog.cancel', 'diagramDialog.delete'],
      'diagramDialog.sourceRequired',
      undefined,
    ]);
  });

  it('marks the source field as required and gives the requirement badge texts', () => {
    const spec = buildDiagramDialogSpec(LOCALIZER, 'graph TD');

    expect(spec.requirementLabels).toEqual({
      required: 'actionDialog.required',
      optional: 'actionDialog.optional',
    });
  });
});

describe('the spec of the diagram insert dialog', () => {
  it('holds the insert title, one required multi-line field with the sample source, the insert and cancel labels and no delete, and rejects an empty source', () => {
    const spec = buildDiagramInsertDialogSpec(LOCALIZER);

    expect([
      spec.title,
      spec.fields,
      spec.requirementLabels,
      [spec.confirmLabel, spec.cancelLabel, spec.extraActionLabel],
      spec.validate?.({ source: ' \n ' }),
      spec.validate?.({ source: 'graph TD' }),
    ]).toEqual([
      'diagramDialog.insertTitle',
      [
        {
          name: 'source',
          label: 'diagramDialog.source',
          initialValue: DIAGRAM_SAMPLE_SOURCE,
          multiline: true,
          required: true,
        },
      ],
      { required: 'actionDialog.required', optional: 'actionDialog.optional' },
      ['diagramDialog.insert', 'diagramDialog.cancel', undefined],
      'diagramDialog.sourceRequired',
      undefined,
    ]);
  });
});

describe('opening the diagram insert dialog', () => {
  it('inserts a diagram holding the source of the field without its trailing whitespace as one edit on insert, and neither changes the tree nor begins an edit on cancel', async () => {
    const insertRoot = mountWithCaret('<p>ab</p>', 'p');
    const inserted = createInsertPorts(insertRoot, { confirmed: true, values: { source: 'graph LR\n  X --> Y\n\n' } });
    await openDiagramInsertDialog(inserted.ports);
    const sources = [...insertRoot.querySelectorAll('pre.mermaid')].map((block) => block.textContent);
    const cancelRoot = mountWithCaret('<p>ab</p>', 'p');
    const canceled = createInsertPorts(cancelRoot, { confirmed: false });

    await openDiagramInsertDialog(canceled.ports);

    expect([inserted.specs.length, inserted.edits, sources, canceled.specs.length, canceled.edits, cancelRoot.innerHTML])
      .toEqual([1, ['block:insertDiagram'], ['graph LR\n  X --> Y'], 1, [], '<p>ab</p>']);
  });

  it('does not open where no diagram can go, while a composition is in progress, or while input is stopped', async () => {
    const result: ActionDialogResult = { confirmed: true, values: { source: 'graph TD' } };
    const summaryRoot = mountWithCaret('<details open><summary>ab</summary><p>cd</p></details>', 'summary');
    const inSummary = createInsertPorts(summaryRoot, result);
    await openDiagramInsertDialog(inSummary.ports);
    const summaryTree = summaryRoot.innerHTML;
    const root = mountWithCaret('<p>ab</p>', 'p');
    const composing = createInsertPorts(root, result, { composing: true });
    const stopped = createInsertPorts(root, result, { stopped: true });

    await openDiagramInsertDialog(composing.ports);
    await openDiagramInsertDialog(stopped.ports);

    expect([
      [inSummary.specs.length, composing.specs.length, stopped.specs.length],
      [...inSummary.edits, ...composing.edits, ...stopped.edits],
      summaryTree,
      root.innerHTML,
    ]).toEqual([[0, 0, 0], [], '<details open=""><summary>ab</summary><p>cd</p></details>', '<p>ab</p>']);
  });

  it('inserts the diagram after the bare line the caret was in, although the dialog returns the caret beside the line, directly inside the editor root', async () => {
    const root = mountRoot('<p>ab</p>cd');
    const line = readChildText(root, 1);
    select(createRange(line, 0, line, 0));
    const { ports } = createInsertPorts(
      root,
      { confirmed: true, values: { source: 'graph TD' } },
      { whileOpen: () => select(createRange(root, 1, root, 1)) },
    );

    await openDiagramInsertDialog(ports);

    expect(root.innerHTML).toBe('<p>ab</p>\n<p>cd</p>\n<pre class="mermaid">graph TD</pre>\n<p><br></p>');
  });
});

describe('opening the diagram dialog', () => {
  it('rewrites the source without its trailing whitespace on save, removes the diagram on delete, and does nothing on cancel', async () => {
    const root = mountRoot('<pre class="mermaid">graph TD</pre>');
    const block = readElement(root, 'pre');
    const saved = createPorts(root, { confirmed: true, values: { source: 'graph LR\n\n' } });
    const deleted = createPorts(root, { confirmed: false, extraAction: true });
    const canceled = createPorts(root, { confirmed: false });

    await openDiagramDialog(saved.ports, block);
    await openDiagramDialog(deleted.ports, block);
    await openDiagramDialog(canceled.ports, block);

    expect([saved.specs[0]?.fields[0]?.initialValue, saved.calls, deleted.calls, canceled.calls])
      .toEqual(['graph TD', ['update:graph LR'], ['remove'], []]);
  });

  it('shows the source without its trailing line break, and puts the line break back on save so an untouched source stays the same', async () => {
    const root = mountRoot('<pre class="mermaid">graph TD\n  A --&gt; B\n</pre>');
    const block = readElement(root, 'pre');
    const untouched = createPorts(root, { confirmed: true, values: { source: 'graph TD\n  A --> B' } });
    const changed = createPorts(root, { confirmed: true, values: { source: 'graph LR\n  A --> B  \n' } });

    await openDiagramDialog(untouched.ports, block);
    await openDiagramDialog(changed.ports, block);

    expect([untouched.specs[0]?.fields[0]?.initialValue, untouched.calls, changed.calls]).toEqual([
      'graph TD\n  A --> B',
      ['update:graph TD\n  A --> B\n'],
      ['update:graph LR\n  A --> B\n'],
    ]);
  });
});
