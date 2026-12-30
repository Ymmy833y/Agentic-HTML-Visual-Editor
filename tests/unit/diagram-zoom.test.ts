import { describe, expect, it } from 'vitest';

import { createLocalizer } from '../../common/index';
import { DIAGRAM_ERROR_MARK_NAME, DIAGRAM_MARK_NAME, DIAGRAM_MARK_NAMESPACE } from '../../webview/diagram/diagram-view';
import {
  DIAGRAM_ZOOM_ELEMENT_ID,
  attachDiagramZoom,
  readNextZoomLevel,
  readWheelZoomAction,
} from '../../webview/ui/diagram-zoom';
import { mountRoot, readElement } from './helpers/format-dom';

// Only the zoom level gets a message, so that it reads as a percentage; the other keys resolve to themselves.
const LEVEL_CATALOG = { 'diagramZoom.level': '{level}%' };

/**
 * Mounts one diagram source block carrying a mark and attaches the zoom buttons to it. The ports record every zoom
 * level the buttons set and read back the last one, as the diagram view does.
 *
 * @param mark The mark the block carries.
 * @param level The zoom level the diagram starts at.
 * @returns The block, the recorded zoom levels and the element that holds the buttons.
 */
function attachToDiagram(mark: string, level = 1): { block: Element; levels: number[]; bar: Element } {
  const root = mountRoot('<pre class="mermaid">flowchart TD</pre>');
  const block = readElement(root, 'pre');
  block.setAttributeNS(DIAGRAM_MARK_NAMESPACE, mark, 'diagram-1');
  const levels: number[] = [];
  attachDiagramZoom(window, root, 'other', {
    localizer: createLocalizer(LEVEL_CATALOG),
    registerTooltip: () => undefined,
    readAreaTop: () => 0,
    readZoom: () => levels[levels.length - 1] ?? level,
    zoomDiagram: (_block, next) => {
      levels.push(next);
    },
  });
  return { block, levels, bar: readElement(document.body, `#${DIAGRAM_ZOOM_ELEMENT_ID}`) };
}

/**
 * Moves the pointer onto a diagram, which shows the buttons for it.
 *
 * @param block The diagram source block.
 */
function hoverDiagram(block: Element): void {
  block.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
}

/**
 * Reads the zoom level the strip shows.
 *
 * @param bar The element that holds the buttons.
 * @returns The text of the zoom level.
 */
function readLevelText(bar: Element): string | null {
  return readElement(bar, 'span').textContent;
}

/**
 * Looks up a button by its accessible name. The names are the message keys, since they have no message here.
 *
 * @param bar The element that holds the buttons.
 * @param key The message key of the button's name.
 * @returns The button.
 */
function readButton(bar: Element, key: string): HTMLElement {
  const button = readElement(bar, `button[aria-label="${key}"]`);
  if (!(button instanceof HTMLElement)) {
    throw new Error(`not a button: ${key}`);
  }
  return button;
}

/**
 * Turns the wheel over an element with Ctrl held.
 *
 * @param target Where the wheel is turned.
 * @param deltaY The vertical amount. Negative is a turn away from the user.
 * @param time The time stamp of the event in ms.
 * @returns The dispatched event.
 */
function turnWheel(target: Element, deltaY: number, time: number): WheelEvent {
  const event = new WheelEvent('wheel', { deltaY, ctrlKey: true, bubbles: true, cancelable: true });
  // jsdom stamps an event with the time it was created, so the stamp is replaced to set the gap between events.
  Object.defineProperty(event, 'timeStamp', { value: time });
  target.dispatchEvent(event);
  return event;
}

describe('a second editing area', () => {
  it('shows the buttons over a drawn diagram of an added area, right after the element given for it', () => {
    const root = mountRoot('<p>a</p>');
    const zoom = attachDiagramZoom(window, root, 'other', {
      localizer: createLocalizer({}),
      registerTooltip: () => undefined,
      readAreaTop: () => 0,
      readZoom: () => 1,
      zoomDiagram: () => undefined,
    });
    const popup = document.createElement('div');
    const field = document.createElement('div');
    field.innerHTML = '<pre class="mermaid">flowchart TD</pre>';
    popup.append(field);
    document.body.append(popup);
    readElement(field, 'pre').setAttributeNS(DIAGRAM_MARK_NAMESPACE, DIAGRAM_MARK_NAME, '1');
    zoom.addRoot(field, popup);

    readElement(field, 'pre').dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    const bar = popup.nextElementSibling;
    expect([bar instanceof HTMLElement && !bar.hidden, bar?.querySelectorAll('button').length]).toEqual([true, 3]);
  });
});

describe('the zoom level in the strip', () => {
  it('shows the zoom level of the diagram when the strip appears, and the new level after a press and after a wheel turn', () => {
    const { block, bar } = attachToDiagram(DIAGRAM_MARK_NAME, 0.75);
    hoverDiagram(block);
    const shown = readLevelText(bar);
    readButton(bar, 'diagramZoom.zoomIn').click();
    const pressed = readLevelText(bar);

    turnWheel(block, -100, 1000);

    expect([shown, pressed, readLevelText(bar)]).toEqual(['75%', '100%', '125%']);
  });

  it('marks only the zoom in button at 400% and only the zoom out button at 50% as not pressable, and neither once a press moves the diagram in between', () => {
    const readMarks = (bar: Element): (string | null)[] => ['zoomIn', 'zoomOut', 'reset'].map(
      (action) => readButton(bar, `diagramZoom.${action}`).getAttribute('aria-disabled'),
    );
    const states = [4, 0.5].map((level) => {
      const { block, bar } = attachToDiagram(DIAGRAM_MARK_NAME, level);
      hoverDiagram(block);
      const atEnd = readMarks(bar);
      readButton(bar, level === 4 ? 'diagramZoom.zoomOut' : 'diagramZoom.zoomIn').click();
      return [atEnd, readLevelText(bar), readMarks(bar)];
    });

    expect(states).toEqual([
      [['true', 'false', null], '300%', ['false', 'false', null]],
      [['false', 'true', null], '75%', ['false', 'false', null]],
    ]);
  });
});

describe('the next zoom level', () => {
  it('steps up from 100% to 125%', () => {
    expect(readNextZoomLevel(1, 'zoomIn')).toBe(1.25);
  });

  it('stays at 400% when zooming in at the top', () => {
    expect(readNextZoomLevel(4, 'zoomIn')).toBe(4);
  });

  it('stays at 50% when zooming out at the bottom', () => {
    expect(readNextZoomLevel(0.5, 'zoomOut')).toBe(0.5);
  });

  it('steps down from 200% to 150%', () => {
    expect(readNextZoomLevel(2, 'zoomOut')).toBe(1.5);
  });

  it('goes back to 100% on reset', () => {
    expect(readNextZoomLevel(3, 'reset')).toBe(1);
  });
});

describe('the zoom of a wheel turn', () => {
  it('zooms in on a turn away and out on a turn toward the user with the primary modifier, and not on a sideways turn', () => {
    expect([
      readWheelZoomAction(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true }), 'other'),
      readWheelZoomAction(new WheelEvent('wheel', { deltaY: 100, ctrlKey: true }), 'other'),
      readWheelZoomAction(new WheelEvent('wheel', { deltaX: 100, ctrlKey: true }), 'other'),
    ]).toEqual(['zoomIn', 'zoomOut', undefined]);
  });

  it('takes the wheel with Meta as the zoom on macOS, and not the wheel with Ctrl', () => {
    expect([
      readWheelZoomAction(new WheelEvent('wheel', { deltaY: -100, metaKey: true }), 'mac'),
      readWheelZoomAction(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true }), 'mac'),
    ]).toEqual(['zoomIn', undefined]);
  });
});

describe('zooming a diagram with the wheel', () => {
  it('moves no step on a turn that follows the previous one in the same direction within 50 ms, and still cancels it', () => {
    const { block, levels } = attachToDiagram(DIAGRAM_MARK_NAME);
    turnWheel(block, -100, 1000);

    const followed = turnWheel(block, -100, 1049);

    expect([levels, followed.defaultPrevented]).toEqual([[1.25], true]);
  });

  it('moves one step on a turn in the same direction 50 ms after the previous one', () => {
    const { block, levels } = attachToDiagram(DIAGRAM_MARK_NAME);
    turnWheel(block, -100, 1000);

    turnWheel(block, -100, 1050);

    expect(levels).toEqual([1.25, 1.5]);
  });

  it('moves one step on a turn in the other direction even within 50 ms of the previous one', () => {
    const { block, levels } = attachToDiagram(DIAGRAM_MARK_NAME);
    turnWheel(block, -100, 1000);

    turnWheel(block, 100, 1010);

    expect(levels).toEqual([1.25, 1]);
  });

  it('neither cancels the turn nor zooms over a diagram that shows the error card', () => {
    const { block, levels } = attachToDiagram(DIAGRAM_ERROR_MARK_NAME);

    const event = turnWheel(block, -100, 1000);

    expect([levels, event.defaultPrevented]).toEqual([[], false]);
  });

  it('keeps a diagram at 400% on a turn that zooms in, and still cancels it', () => {
    const { block, levels } = attachToDiagram(DIAGRAM_MARK_NAME, 4);

    const event = turnWheel(block, -100, 1000);

    expect([levels, event.defaultPrevented]).toEqual([[4], true]);
  });
});
