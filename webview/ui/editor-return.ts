import type { EncodedSelection } from '../../common/index';
import { captureSelection } from '../selection/selection-capture';
import { restoreSelection } from '../selection/selection-restore';

/** The ports the editor return receives from outside. Nothing is cached; they are read on every call. */
export interface EditorReturnPorts {
  /**
   * Returns the editing area to return to: the editor root, or a field of the comment popup the user was writing in.
   * `undefined` before mounting.
   */
  readEditorRoot(): HTMLElement | undefined;

  /** Whether the editor root is editable. False while at least one input stop reason remains. */
  isEditable(): boolean;

  /** Whether the view has focus. */
  hasViewFocus(): boolean;

  /**
   * Returns whether the node is inside an item bar, including popup contents.
   *
   * @param node The node to check.
   */
  isInItemBar(node: Node | null): boolean;

  /**
   * Returns whether the node is inside the search panel.
   *
   * Used only as a condition for returning just before running an operation. Not used for capturing when focus
   * leaves the editor root or for restoring when it enters. The search panel captures and restores its own return
   * selection.
   *
   * @param node The target node.
   */
  isInSearchPanel(node: Node | null): boolean;

  /**
   * Returns whether the node is inside the sidebar.
   *
   * Used only as a condition for returning just before running an operation, in the same way as the search panel.
   *
   * @param node The target node.
   */
  isInSidebar(node: Node | null): boolean;

  /** Moves focus to the stop of the fixed toolbar. */
  focusToolbarStop(): void;
}

/** A selection captured when focus left an editing area, together with that area. */
interface CapturedSelection {
  readonly root: HTMLElement;
  readonly selection: EncodedSelection;
}

/** An element that can receive focus. */
type FocusTarget = HTMLElement | SVGElement;

/** A deferred return. One without a selection to restore returns focus only. */
interface DeferredReturn {
  readonly selection: EncodedSelection | undefined;
  /**
   * The place before leaving the view, when it is outside the editing areas. `undefined` returns to the editing area,
   * which is also where focus goes when the place can no longer receive it.
   */
  readonly place: FocusTarget | undefined;
}

/**
 * Returns focus and the selection to the editor root from an item bar or a popup, and at the
 * request of later UI components.
 *
 * Whether the selection survives while focus is in an item bar depends on the browser, so the
 * selection to restore is captured at the moment focus leaves the editor root. While the view does
 * not have focus, the return is deferred so as not to steal keystrokes from another editor, and it
 * is carried out once it becomes possible. When the view gains focus, focus also goes back to the
 * place before leaving. Exactly one is created per view, at startup.
 */
export class EditorReturn {
  // The selection at the moment focus left an editing area for an item bar.
  private captured: CapturedSelection | undefined;

  private deferred: DeferredReturn | undefined;

  // The element that last received focus in the view. Focus has already left it by the time the view loses focus,
  // so this is what tells the place before leaving.
  private lastFocused: Element | undefined;

  // The editor root and the fields of the comment popup. Focus last in one of them returns to the editing area.
  private readonly areas = new Set<HTMLElement>();

  // Set while this object itself is returning focus. A focusin during that time neither returns
  // focus again nor discards the captured selection.
  private returning = false;

  /**
   * @param view The view's window.
   * @param ports The ports for the editor root, whether it is editable, the view focus, whether a
   *   node is inside an item bar, and moving to the stop.
   */
  constructor(
    private readonly view: Window,
    private readonly ports: EditorReturnPorts,
  ) {
    view.addEventListener('focus', () => this.handleViewFocused());
    // Listened to in the capture phase, so that the element is recorded even when a listener stops propagation.
    view.document.addEventListener('focusin', (event) => {
      this.lastFocused = event.target instanceof Element ? event.target : undefined;
    }, true);
  }

  /**
   * Subscribes to focus entering and leaving an editing area, and to pointer presses on it.
   *
   * Called once for the editor root, on the first mount, and once for each field of the comment popup. Neither is
   * replaced on a document replacement.
   *
   * @param root The editing area.
   */
  attach(root: HTMLElement): void {
    this.areas.add(root);
    root.addEventListener('focusout', (event) => this.handleEditorFocusOut(event, root));
    root.addEventListener('focusin', (event) => this.handleEditorFocusIn(event, root));
    root.addEventListener('pointerdown', () => this.handleEditorPointerDown());
  }

  /**
   * Captures the selection at the moment of leaving when focus is moving into an item bar.
   *
   * Nothing is captured when focus leaves for a dialog or for outside the view; returning to the
   * editor root from there is handled by a different mechanism. When focus leaves during an IME
   * composition, this event arrives after the focus move has committed the composition, so the
   * selection after the commit is captured.
   *
   * @param event The focusout on the editing area.
   * @param root The editing area focus leaves.
   */
  handleEditorFocusOut(event: FocusEvent, root: HTMLElement): void {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !this.ports.isInItemBar(next)) {
      return;
    }
    const selection = captureSelection(root)?.selection;
    this.captured = selection === undefined ? undefined : { root, selection };
  }

  /**
   * Restores the captured selection when focus entered from an item bar by the default focus
   * movement, and otherwise discards it without restoring. The deferred return is discarded either
   * way.
   *
   * @param event The focusin on the editing area.
   * @param root The editing area focus enters.
   */
  handleEditorFocusIn(event: FocusEvent, root: HTMLElement): void {
    if (this.returning) {
      return;
    }
    const captured = this.captured;
    this.captured = undefined;
    this.deferred = undefined;

    const previous = event.relatedTarget;
    if (captured?.root !== root || !(previous instanceof Node) || !this.isFromItemBar(previous)) {
      return;
    }
    restoreSelection(root, captured.selection);
  }

  /**
   * Entering by pointer cannot be told apart from the default focus movement by the previous
   * element alone, so the captured selection is discarded at the moment of the press. The
   * selection placed where the pointer was pressed is not overwritten with the captured one.
   */
  handleEditorPointerDown(): void {
    this.captured = undefined;
  }

  /**
   * When editable, returns focus to the editor root, and restores and discards the captured
   * selection if there is one.
   *
   * Does nothing while not editable or while the view does not have focus. Without a captured
   * selection, the selection is left untouched.
   */
  returnToEditor(): void {
    this.returnWith(undefined);
  }

  /**
   * Just before an operation is called, returns to the editor root if the focus at the moment of
   * the press was inside an item bar or a popup.
   *
   * The registrant's operations are called on the premise that the editor root has focus, so this
   * lets them be called on the same premise when run from the keyboard.
   * Also returns when focus was in the search panel at the time of the press. Pressing an item does not move focus,
   * so without returning, the operation would act on an editor root that has no selection.
   * The same goes for the sidebar: without returning, the operation would run while focus stays on a sidebar item.
   *
   * @param focusedAtPress The focus at the moment of the press.
   */
  handleBeforeRun(focusedAtPress: Element | null): void {
    if (
      focusedAtPress === null
      || !(
        this.isFromItemBar(focusedAtPress)
        || this.ports.isInSearchPanel(focusedAtPress)
        || this.ports.isInSidebar(focusedAtPress)
      )
    ) {
      return;
    }
    this.returnToEditor();
  }

  /**
   * Returns whether focus is being moved to the editor root.
   *
   * Used to tell the `focusin` the editor root receives during that move apart from focus entering by other means.
   *
   * @returns True only while the editor root's `focus` is being called.
   */
  isReturning(): boolean {
    return this.returning;
  }

  /**
   * Keeps focus from being stranded when the floating menu hides while holding focus.
   *
   * While not editable, focus moves to the stop of the fixed toolbar, so that Esc can return once
   * the stop lifts. While the view does not have focus, focus is not moved, and the return is
   * deferred if editable.
   */
  handleFloatingMenuHidden(): void {
    if (this.ports.hasViewFocus()) {
      if (this.ports.isEditable()) {
        this.returnToEditor();
        return;
      }
      this.ports.focusToolbarStop();
      return;
    }
    if (this.ports.isEditable()) {
      this.deferReturn(this.readCapturedFor(this.ports.readEditorRoot()));
    }
  }

  /**
   * Receives a selection that the input stop controller did not restore because the view did not
   * have focus, and defers the return.
   *
   * Also receives from later UI parts (the table context menu). The menu passes its selection here, whether or not
   * the editor root is editable, when it closes because the view lost focus and when it closes while the editor root
   * is not editable. Once a menu that had focus disappears, the caret would not return to the editor root either
   * when the stop ends or when focus comes back to the view.
   * Also received from the comment popup. When it closes while holding focus, during a time when editing is disabled or the
   * view does not have focus, it passes its return selection (or none) here. As with the table menu, it would otherwise not
   * return to the editor root even after the stop ends.
   *
   * @param selection The selection to restore. `undefined` when none was captured.
   */
  deferReturn(selection: EncodedSelection | undefined): void {
    this.deferred = { selection, place: undefined };
    this.captured = undefined;
  }

  /**
   * Once the stop lifts, discards the deferred return if the view has focus and an element has it. Otherwise carries
   * it out if possible, and keeps it if not.
   *
   * The check waits for a microtask, because an action dialog lifts its stop before it reports that it closed, and that
   * report moves focus back to where it was when the dialog opened; checking at once would pass focus through the
   * editing area on the way. If kept while an element has focus, the deferred return would send focus to an old place
   * the next time the view gains focus.
   */
  handleResumed(): void {
    queueMicrotask(() => {
      if (this.ports.hasViewFocus() && this.readFocusedElement() !== undefined) {
        this.deferred = undefined;
        return;
      }
      this.resumeDeferred();
    });
  }

  /**
   * When the view gains focus, returns focus to the place before leaving, or carries out the deferred return.
   *
   * The frame that hosts the view does not give focus back to the element that had it: focus stays on the body while
   * the selection still shows, and keystrokes go nowhere. So when no element has focus, a return to the place before
   * leaving is deferred and carried out under the same conditions as any deferred return. A return deferred while the
   * view did not have focus is more specific, so it is kept. If an element already has focus, the deferred return is
   * discarded so as not to take away the place the user chose.
   */
  handleViewFocused(): void {
    if (this.readFocusedElement() !== undefined) {
      this.deferred = undefined;
      return;
    }
    this.deferred ??= { selection: undefined, place: this.readPlaceBeforeLeaving() };
    this.resumeDeferred();
  }

  /**
   * After the first mount, carries out the deferred return if possible.
   *
   * The view can gain focus before the document arrives, when there is no editing area to return to yet. That return
   * is carried out here, and with no selection in the editor root the browser places the caret at the start of the
   * document.
   */
  handleMounted(): void {
    this.resumeDeferred();
  }

  /**
   * On a document replacement, discards the captured selection and the selection of the deferred
   * return.
   *
   * After the replacement, the selection it placed is authoritative and is not overwritten with
   * stale coordinates. The deferred return itself is kept, and when carried out it returns focus
   * only.
   */
  handleDocumentReplaced(): void {
    this.captured = undefined;
    const deferred = this.deferred;
    if (deferred !== undefined) {
      this.deferred = { selection: undefined, place: deferred.place };
    }
  }

  /**
   * The single port through which later UI components return to the editor root.
   *
   * When editable, returns focus and the given selection (or the captured one if none is given),
   * and discards the captured selection. Does nothing while not editable or while the view does not
   * have focus.
   *
   * @param selection The selection to restore. When omitted, the captured selection is restored.
   */
  requestReturn(selection?: EncodedSelection): void {
    this.returnWith(selection);
  }

  /**
   * Returns whether the node came from inside an item bar or a popup.
   *
   * A closed popup is removed together with its contents, and the before run notification for an
   * operation inside it, as well as the focusin when leaving it with Tab, arrive after it has
   * closed. The only nodes removed from the document in the middle of a press or a move are the
   * contents of a closed popup, so a detached node is treated as having been inside a popup.
   *
   * @param node The previous element, or the focus at the moment of the press.
   */
  private isFromItemBar(node: Node): boolean {
    return !node.isConnected || this.ports.isInItemBar(node);
  }

  /**
   * Returns focus and the selection only when editable and the view has focus.
   *
   * @param selection The selection to restore. `undefined` restores the one captured from the same editing area, if
   *   any, and otherwise leaves the selection untouched.
   */
  private returnWith(selection: EncodedSelection | undefined): void {
    if (!this.ports.isEditable() || !this.ports.hasViewFocus()) {
      return;
    }
    const root = this.ports.readEditorRoot();
    if (root === undefined) {
      return;
    }
    this.focusRoot(root, selection ?? this.readCapturedFor(root));
  }

  /**
   * Returns the captured selection when it was captured from an editing area. A selection captured from another area
   * counts the characters of that area and would land elsewhere.
   *
   * @param root The editing area.
   * @returns The selection, or `undefined`.
   */
  private readCapturedFor(root: HTMLElement | undefined): EncodedSelection | undefined {
    return this.captured?.root === root ? this.captured?.selection : undefined;
  }

  /**
   * Returns the place before leaving when it is outside the editing areas.
   *
   * @returns The element, or `undefined` when focus was last in an editing area, when no element has received focus
   *   yet, or when the element is not one that can receive focus.
   */
  private readPlaceBeforeLeaving(): FocusTarget | undefined {
    const place = this.lastFocused;
    if (place === undefined || [...this.areas].some((area) => area.contains(place))) {
      return undefined;
    }
    return place instanceof HTMLElement || place instanceof SVGElement ? place : undefined;
  }

  /**
   * Carries out the deferred return if there is one and the conditions for it are met.
   *
   * Focus goes to the place before leaving, and to the editing area when there is none or it can no longer receive
   * focus. Without an editing area, before the first mount, the deferred return is kept.
   */
  private resumeDeferred(): void {
    const deferred = this.deferred;
    if (
      deferred === undefined
      || !this.ports.hasViewFocus()
      || !this.ports.isEditable()
      || this.readFocusedElement() !== undefined
    ) {
      return;
    }
    if (deferred.place !== undefined && this.focusPlace(deferred.place)) {
      return;
    }
    const root = this.ports.readEditorRoot();
    if (root === undefined) {
      return;
    }
    this.focusRoot(root, deferred.selection);
  }

  /**
   * Moves focus to the place before leaving, and discards the deferred return once focus is there.
   *
   * The captured selection is kept, so that Esc from an item bar still restores it.
   *
   * @param place The place before leaving.
   * @returns Whether focus is on the place. False when it has been removed, hidden or disabled since.
   */
  private focusPlace(place: FocusTarget): boolean {
    if (!place.isConnected) {
      return false;
    }
    // Without preventScroll the browser would scroll the place into view, moving a document the user left scrolled.
    place.focus({ preventScroll: true });
    if (this.view.document.activeElement !== place) {
      return false;
    }
    this.deferred = undefined;
    return true;
  }

  /**
   * Moves focus to an editing area and restores the selection if there is one. The captured
   * selection and the deferred return are discarded here.
   *
   * @param root The editing area.
   * @param selection The selection to restore. `undefined` leaves the selection untouched.
   */
  private focusRoot(root: HTMLElement, selection: EncodedSelection | undefined): void {
    this.captured = undefined;
    this.deferred = undefined;
    this.returning = true;
    try {
      // Without preventScroll the browser scrolls the editor root into view, which jumps the page to the top of a long document.
      root.focus({ preventScroll: true });
    } finally {
      this.returning = false;
    }
    if (selection !== undefined) {
      restoreSelection(root, selection);
    }
  }

  /**
   * Returns the focused element.
   *
   * An element that is not rendered, such as an item of a hidden floating menu, is not counted,
   * because keystrokes do not reach it even when it receives focus.
   *
   * @returns The focused element, or `undefined` when no element has focus.
   */
  private readFocusedElement(): Element | undefined {
    const document = this.view.document;
    const active = document.activeElement;
    if (active === null || active === document.body || active.getClientRects().length === 0) {
      return undefined;
    }
    return active;
  }
}
