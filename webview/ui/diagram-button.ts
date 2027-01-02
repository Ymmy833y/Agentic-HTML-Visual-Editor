import type { Toolbar } from './toolbar';
import { TOOLBAR_SLOT } from './toolbar-slots';

/**
 * The icon representing a diagram.
 *
 * Drawn as one path in a 24x24 viewBox with no color of its own, so the toolbar's color is used and it stays visible
 * in high-contrast themes. Two boxes joined by a connector.
 */
export const DIAGRAM_ICON_PATH = 'M3 4h7v5H3z M14 15h7v5h-7z M6.5 9v3.5h11V15';

/**
 * Registers an item that opens the insert dialog of a diagram when pressed into the toolbar's diagram slot.
 *
 * No pressed state is passed, since this is an insert operation and does not represent a current state. If the
 * registration is rejected, it returns without throwing and does not stop the other items from being registered.
 *
 * @param toolbar The toolbar to register into.
 * @param run The operation to call when pressed.
 */
export function registerDiagramButton(toolbar: Toolbar, run: () => void): void {
  toolbar.register(TOOLBAR_SLOT.diagram, {
    kind: 'button',
    messageKey: 'toolbar.diagram',
    iconPath: DIAGRAM_ICON_PATH,
    run,
  });
}
