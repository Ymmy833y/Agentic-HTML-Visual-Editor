import { describe, expect, it } from 'vitest';

import { EDITOR_ROOT_ELEMENT_ID, createLocalizer } from '../../common/index';
import { registerDiagramButton } from '../../webview/ui/diagram-button';
import { attachToolbar } from '../../webview/ui/toolbar';
import { ToolbarActivation } from '../../webview/ui/toolbar-activation';
import { TOOLBAR_SLOT } from '../../webview/ui/toolbar-slots';
import { TooltipController } from '../../webview/ui/tooltip';
import { createRange, readChildText, readElement, select } from './helpers/format-dom';

/**
 * Sets up the editor root and the toolbar, and registers the diagram item.
 *
 * @returns The editor root and the number of times the item called its operation.
 */
function createHarness(): { root: HTMLElement; runs: { count: number } } {
  document.body.replaceChildren();
  const root = document.createElement('div');
  root.id = EDITOR_ROOT_ELEMENT_ID;
  root.innerHTML = '<p>ab</p>';
  document.body.append(root);
  const text = readChildText(readElement(root, 'p'), 0);
  select(createRange(text, 2, text, 2));

  const activation = new ToolbarActivation(window, {
    isInputStopped: () => false,
    isComposing: () => false,
    notifyPopupOpened: () => undefined,
    notifyPopupClosed: () => undefined,
    notifyBeforeRun: () => undefined,
  });
  const toolbar = attachToolbar(window, createLocalizer({}), activation, new TooltipController(window));
  if (toolbar === undefined) {
    throw new Error('could not attach the toolbar');
  }
  const runs = { count: 0 };
  registerDiagramButton(toolbar, () => {
    runs.count += 1;
  });
  return { root, runs };
}

describe('registering the diagram item', () => {
  it('registers one item into the diagram slot, and a press calls the given operation once without changing the tree', () => {
    const { root, runs } = createHarness();
    const buttons = document.querySelectorAll(`[data-slot="${TOOLBAR_SLOT.diagram}"] button`);

    buttons.forEach((button) => (button instanceof HTMLButtonElement ? button.click() : undefined));

    expect([buttons.length, runs.count, root.innerHTML]).toEqual([1, 1, '<p>ab</p>']);
  });
});
