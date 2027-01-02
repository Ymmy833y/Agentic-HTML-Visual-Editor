import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { EDITOR_ROOT_ELEMENT_ID, VIEW_TO_HOST_MESSAGE_TYPE } from '../../common/index';
import { INPUT_STOP_REASON } from '../../webview/ui/input-stop';
import { ORDERED_LIST_DIGIT_PATHS } from '../../webview/ui/list-buttons';
import { TOOLBAR_ELEMENT_ID } from '../../webview/ui/toolbar';
import { TOOLBAR_SLOT } from '../../webview/ui/toolbar-slots';
import {
  EDITOR_ROOT,
  deleteWordBackward,
  focusEditor,
  openEditor,
  paste,
  placeCaret,
  pressPrimaryShortcut,
  readBodyHtml,
  readTextBox,
  selectAll,
  tripleClickLine,
} from './helpers/editing';
import { IDLE_ICON_COLOR, getOutboundMessages, nameIconStroke } from './helpers/page';

const PROLOGUE = '<!DOCTYPE html>\n<html><body>';
const EPILOGUE = '</body></html>';

const TOOLBAR = `#${TOOLBAR_ELEMENT_ID}`;

/** The 2 list slots. */
const LIST_SLOTS = [TOOLBAR_SLOT.bulletList, TOOLBAR_SLOT.orderedList];

/** A numbered list three levels deep, laid out one tag per line as a person writes it. */
const NESTED_LISTS = [
  '\n<ol>',
  '<li>Prepare the build',
  '<ul>',
  '<li>Update the version',
  '<ul>',
  '<li>package.json</li>',
  '<li>CHANGELOG</li>',
  '</ul>',
  '</li>',
  '<li>Write the changelog</li>',
  '</ul>',
  '</li>',
  '<li>Publish</li>',
  '</ol>\n',
].join('\n');

/** The outline of the nested lists as they are opened. */
const NESTED_OUTLINE = [
  '1. Prepare the build',
  '  - Update the version',
  '    - package.json',
  '    - CHANGELOG',
  '  - Write the changelog',
  '1. Publish',
];

/** An item without a line of its own: a nested list right at its start, its marker on the line of the nested item. */
const LINE_LESS_ITEM = /<li[^>]*>\s*<(?:ul|ol)[\s>]/u;

/** The colours given by the light, dark and high-contrast themes. */
const THEME_COLORS = [
  { background: 'rgb(255, 255, 255)', foreground: 'rgb(31, 35, 40)' },
  { background: 'rgb(31, 31, 31)', foreground: 'rgb(204, 204, 204)' },
  { background: 'rgb(0, 0, 0)', foreground: 'rgb(255, 255, 255)' },
];

declare global {
  interface Window {
    /** The forwarded key record: the codes of keydown events that reached the window's bubbling phase, in arrival order. */
    __forwardedKeys?: string[];
  }
}

/** A position in text: which child of which element, and at which character. */
interface TextPoint {
  readonly selector: string;
  readonly childIndex: number;
  readonly offset: number;
}

/** A position in the first text node of the editor root that starts with the given text. */
interface TextAnchor {
  readonly text: string;
  readonly offset: number;
}

/**
 * Moves focus to the editor root and places the caret in the text that is the first child of an element.
 *
 * @param page The page to operate on.
 * @param selector The selector of the element holding the text.
 * @param offset The offset within the text.
 */
async function placeCaretInText(page: Page, selector: string, offset: number): Promise<void> {
  await focusEditor(page);
  await placeCaret(page, { selector, childIndex: 0, offset });
}

/**
 * Moves focus to the editor root and places the caret at the start of an element without children.
 *
 * @param page The page to operate on.
 * @param selector The selector of the element.
 */
async function placeCaretAtElementStart(page: Page, selector: string): Promise<void> {
  await focusEditor(page);
  await page.evaluate((target) => {
    const element = document.querySelector(target);
    if (element === null) {
      throw new Error(`element not found: ${target}`);
    }
    const range = document.createRange();
    range.setStart(element, 0);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, selector);
}

/**
 * Selects between two positions. Focus is put on the editor root.
 *
 * @param page The page to operate on.
 * @param start The start point.
 * @param end The end point.
 */
async function selectRange(page: Page, start: TextPoint, end: TextPoint): Promise<void> {
  await page.evaluate((argument) => {
    const readNode = (point: { selector: string; childIndex: number }): Node => {
      const node = document.querySelector(point.selector)?.childNodes[point.childIndex];
      if (node === undefined) {
        throw new Error(`text not found: ${point.selector}`);
      }
      return node;
    };

    const range = document.createRange();
    range.setStart(readNode(argument.start), argument.start.offset);
    range.setEnd(readNode(argument.end), argument.end.offset);
    document.getElementById(argument.rootId)?.focus();
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, { start, end, rootId: EDITOR_ROOT_ELEMENT_ID });
}

/**
 * Presses a toolbar item.
 *
 * @param page The page to operate on.
 * @param slot The slot of the item to press.
 */
async function pressToolbarItem(page: Page, slot: string): Promise<void> {
  await page.locator(`${TOOLBAR} [data-slot="${slot}"] > button`).click();
}

/**
 * Reads the pressed state of a toolbar item.
 *
 * @param page The page to operate on.
 * @param slot The slot of the item to read.
 * @returns The value of `aria-pressed`, or `null` when the attribute is absent.
 */
async function readPressed(page: Page, slot: string): Promise<string | null> {
  return page.locator(`${TOOLBAR} [data-slot="${slot}"] > button`).getAttribute('aria-pressed');
}

/**
 * Waits for the coalescing wait (one frame) of the caret follow to end.
 *
 * @param page The page to operate on.
 */
async function settleFollow(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
}

/**
 * Reads the caret position as the text of its node and the offset.
 *
 * @param page The page to operate on.
 * @returns The text of the node holding the caret, and the offset within it.
 */
async function readCaret(page: Page): Promise<[string | null, number]> {
  return page.evaluate((): [string | null, number] => {
    const selection = window.getSelection();
    return [selection?.anchorNode?.textContent ?? null, selection?.anchorOffset ?? -1];
  });
}

/**
 * Determines whether the caret is inside an element.
 *
 * @param page The page to operate on.
 * @param selector The selector of the element.
 * @returns `true` when inside.
 */
async function isCaretInside(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((target) => {
    const anchor = window.getSelection()?.anchorNode ?? null;
    const element = document.querySelector(target);
    return anchor !== null && element !== null && element.contains(anchor);
  }, selector);
}

/**
 * Returns how many of the sent messages are of the given type.
 *
 * @param page The page to operate on.
 * @param type The message type.
 * @returns The count.
 */
async function countMessages(page: Page, type: string): Promise<number> {
  const messages = await getOutboundMessages(page);
  return messages.filter((message) => (
    typeof message === 'object' && message !== null && Reflect.get(message, 'type') === type
  )).length;
}

/**
 * Starts recording the codes of keydown events that reach the window's bubbling phase, mimicking VS Code's
 * forwarding.
 *
 * @param page The page to operate on.
 */
async function installForwardRecord(page: Page): Promise<void> {
  await page.evaluate(() => {
    const record: string[] = [];
    window.__forwardedKeys = record;
    window.addEventListener('keydown', (event) => record.push(event.code));
  });
}

/**
 * Reads the forwarded key record.
 *
 * @param page The page to operate on.
 * @returns The codes of the keydown events that arrived, in arrival order.
 */
async function readForwardedKeys(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__forwardedKeys ?? []);
}

/**
 * Calls the replace document entry point to swap the body.
 *
 * @param page The page to operate on.
 * @param body The new body.
 */
async function replaceBody(page: Page, body: string): Promise<void> {
  await page.evaluate((text) => window.__documentReplacementProbe?.(text), `${PROLOGUE}${body}${EPILOGUE}`);
}

/**
 * Selects between two positions given by the text they are in. Focus is put on the editor root.
 *
 * @param page The page to operate on.
 * @param start The start point.
 * @param end The end point.
 */
async function selectBetweenTexts(page: Page, start: TextAnchor, end: TextAnchor): Promise<void> {
  await page.evaluate((argument) => {
    const root = document.getElementById(argument.rootId);
    if (root === null) {
      throw new Error('editor root not found');
    }
    const find = (anchor: { text: string }): Node => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (node.textContent?.startsWith(anchor.text) === true) {
          return node;
        }
      }
      throw new Error(`text not found: ${anchor.text}`);
    };

    const range = document.createRange();
    range.setStart(find(argument.start), argument.start.offset);
    range.setEnd(find(argument.end), argument.end.offset);
    root.focus();
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, { start, end, rootId: EDITOR_ROOT_ELEMENT_ID });
}

/**
 * Clicks to the right of the text of a line, so the browser places the caret as it does for a person.
 *
 * @param page The page to operate on.
 * @param text The whole text of the line.
 * @param gap How far right of the end of the text to click, in CSS pixels.
 */
async function clickRightOfLine(page: Page, text: string, gap: number): Promise<void> {
  const box = await readTextBox(page, text);
  await page.mouse.click(box.right + gap, (box.top + box.bottom) / 2);
}

/**
 * Reads the lines one each: for a list item, the indent of its level, the marker of the list kind and the text of its
 * line; for a paragraph that is not the line of an item, the indent of the items it is in and its text.
 *
 * An item without a line reads as a marker with no text, followed by its first nested item.
 *
 * @param page The page to operate on.
 * @returns The lines, in document order.
 */
async function readOutline(page: Page): Promise<string[]> {
  return page.evaluate((rootId) => {
    const root = document.getElementById(rootId);
    const blocks = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'table', 'details', 'hr', 'ul', 'ol']);
    const isBlank = (node: Node): boolean => node instanceof Text && node.data.trim() === '';
    const readIndent = (element: Element): string => {
      let depth = 0;
      for (let parent = element.parentElement; parent !== null && parent !== root; parent = parent.parentElement) {
        if (parent.localName === 'li') {
          depth += 1;
        }
      }
      return '  '.repeat(depth);
    };
    const lines: string[] = [];
    for (const element of root?.querySelectorAll('li, p') ?? []) {
      const parent = element.parentElement;
      const leading = parent === null ? undefined : [...parent.childNodes].find((node) => !isBlank(node));
      if (element.localName === 'p') {
        if (parent?.localName !== 'li' || leading !== element) {
          lines.push(`${readIndent(element)}${element.textContent?.trim() ?? ''}`.trimEnd());
        }
        continue;
      }
      const first = [...element.childNodes].find((node) => !isBlank(node));
      let text = first instanceof Element && first.localName === 'p' ? first.textContent ?? '' : '';
      for (const node of first instanceof Element && first.localName === 'p' ? [] : element.childNodes) {
        if (node instanceof Element && blocks.has(node.localName)) {
          break;
        }
        text += node.textContent ?? '';
      }
      const marker = parent?.localName === 'ol' ? '1.' : '-';
      lines.push(`${readIndent(element)}${marker} ${text.trim()}`.trimEnd());
    }
    return lines;
  }, EDITOR_ROOT_ELEMENT_ID);
}

/**
 * Reads the body that saving writes.
 *
 * @param page The page to operate on.
 * @returns The saved body. Empty before mounting.
 */
async function readSavedBody(page: Page): Promise<string> {
  return page.evaluate(() => window.__serializationProbe?.()?.body ?? '');
}

/**
 * Applies theme colours, then reads the colour the 2 icons are drawn in and the toolbar background colour.
 *
 * VS Code puts the theme colours on the root element, so they are reproduced in the same place.
 *
 * @param page The page to operate on.
 * @param colors The theme colours to apply.
 * @returns The stroke colours of the icons and the toolbar background colour.
 */
async function readIconColors(
  page: Page,
  colors: { background: string; foreground: string },
): Promise<{ strokes: string[]; background: string }> {
  await page.evaluate((given) => {
    document.documentElement.style.setProperty('--vscode-editor-background', given.background);
    document.documentElement.style.setProperty('--vscode-editor-foreground', given.foreground);
  }, colors);

  const strokes: string[] = [];
  for (const slot of LIST_SLOTS) {
    strokes.push(await nameIconStroke(page, await page
      .locator(`${TOOLBAR} [data-slot="${slot}"] button svg`)
      .evaluate((element) => getComputedStyle(element).stroke)));
  }
  // The page background rather than the strip's, which is translucent glass.
  const background = await page.locator('body').evaluate((element) => getComputedStyle(element).backgroundColor);
  return { strokes, background };
}

/** The bounds of a path, in view box units. */
interface PathBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Draws each path on its own in a scratch `svg` and reads its bounds.
 *
 * An icon draws all of its parts as one path, so a part cannot be measured from the icon drawn in the toolbar.
 *
 * @param page The page to operate on.
 * @param paths The paths to measure.
 * @returns The bounds of each path, in the order given.
 */
async function readPathBounds(page: Page, paths: readonly string[]): Promise<PathBounds[]> {
  return page.evaluate((given) => given.map((data) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', data);
    svg.append(path);
    // Bounds are only computed for a path that is in the document.
    document.body.append(svg);
    const { x, y, width, height } = path.getBBox();
    svg.remove();
    return { x, y, width, height };
  }), paths);
}

test.describe('registering the entry points', () => {
  test('after mounting, the bulleted list and numbered list items appear between clear formatting and horizontal rule, in slot order', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n');

    const slots = await page.locator(`${TOOLBAR} [data-slot]`)
      .evaluateAll((items) => items.map((item) => item.getAttribute('data-slot')));

    expect(slots.slice(slots.indexOf(TOOLBAR_SLOT.clearFormatting), slots.indexOf(TOOLBAR_SLOT.horizontalRule) + 1))
      .toEqual([
        TOOLBAR_SLOT.clearFormatting,
        TOOLBAR_SLOT.link,
        TOOLBAR_SLOT.image,
        TOOLBAR_SLOT.bulletList,
        TOOLBAR_SLOT.orderedList,
        TOOLBAR_SLOT.horizontalRule,
      ]);
  });

  test('in each of the light, dark and high-contrast themes, the 2 icons are drawn in the idle icon colour, a softened foreground that differs from the background', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n');

    const drawn: { strokes: string[]; background: string }[] = [];
    for (const colors of THEME_COLORS) {
      drawn.push(await readIconColors(page, colors));
    }

    expect(drawn).toEqual(THEME_COLORS.map((colors) => ({
      strokes: LIST_SLOTS.map(() => IDLE_ICON_COLOR),
      background: colors.background,
    })));
  });

  test('each digit of the numbered list icon sits at the top of its own row, leaving a gap before the next digit', async ({ page }) => {
    const digits = await readPathBounds(page, ORDERED_LIST_DIGIT_PATHS);

    // The lines lie 6 apart at 6, 12 and 18, so each row is 6 tall. A digit 3.5 tall is drawn 5 tall with the 1.5 wide
    // stroke; at the top of its row it leaves a gap of 1, which falls on a whole pixel row at 100% scale.
    expect(digits.map((digit) => [digit.y, digit.y + digit.height])).toEqual([
      [expect.closeTo(3.75, 3), expect.closeTo(7.25, 3)],
      [expect.closeTo(9.75, 3), expect.closeTo(13.25, 3)],
      [expect.closeTo(15.75, 3), expect.closeTo(19.25, 3)],
    ]);
  });

  test('an unopenable document shows neither item and raises no exception', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await openEditor(page, '\n<script>a</script>\n');

    expect([await page.locator(TOOLBAR).count(), pageErrors]).toEqual([0, []]);
  });
});

test.describe('creating, unwrapping and switching lists', () => {
  test('pressing bulleted list with the caret in a paragraph turns the paragraph into a ul item, and the caret stays before the same character', async ({ page }) => {
    await openEditor(page, '\n<p>abcd</p>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 2);

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect([await readBodyHtml(page), await readCaret(page)]).toEqual(['\n<ul><li>abcd</li></ul>\n', ['abcd', 2]]);
  });

  test('pressing bulleted list over two lines of a blockquote makes them two items of a list inside it, keeping the selection over the same string', async ({ page }) => {
    await openEditor(page, '\n<blockquote data-alert="note">ab<br>cd<br>ef</blockquote>\n');
    await selectRange(
      page,
      { selector: `${EDITOR_ROOT} blockquote`, childIndex: 0, offset: 1 },
      { selector: `${EDITOR_ROOT} blockquote`, childIndex: 2, offset: 1 },
    );

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect([await readBodyHtml(page), await page.evaluate(() => window.getSelection()?.toString())]).toEqual([
      '\n<blockquote data-alert="note"><ul><li>ab</li>\n<li>cd</li></ul>\n<p>ef</p></blockquote>\n',
      'b\nc',
    ]);
  });

  test('pressing bulleted list over a range from a line of a blockquote into the paragraph after it leaves the blockquote as it is', async ({ page }) => {
    await openEditor(page, '\n<blockquote>ab<br>cd</blockquote>\n<p>ef</p>\n');
    await selectRange(
      page,
      { selector: `${EDITOR_ROOT} blockquote`, childIndex: 2, offset: 1 },
      { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 1 },
    );

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page)).toBe('\n<blockquote>ab<br>cd</blockquote>\n<ul><li>ef</li></ul>\n');
  });

  const listsFromLine = [
    { name: 'bulleted', slot: TOOLBAR_SLOT.bulletList, body: '\n<ul><li>alpha</li></ul>\n<p>beta</p>\n' },
    { name: 'numbered', slot: TOOLBAR_SLOT.orderedList, body: '\n<ol><li>alpha</li></ol>\n<p>beta</p>\n' },
  ];
  for (const given of listsFromLine) {
    test(`pressing ${given.name} list after triple-clicking a paragraph turns only that paragraph into an item`, async ({ page }) => {
      await openEditor(page, '\n<p>alpha</p>\n<p>beta</p>\n');
      await tripleClickLine(page, 'alpha');

      await pressToolbarItem(page, given.slot);

      expect(await readBodyHtml(page)).toBe(given.body);
    });
  }

  test('pressing bulleted list after triple-clicking a line of a blockquote turns only that line into an item', async ({ page }) => {
    await openEditor(page, '\n<blockquote>alpha<br>beta<br>gamma</blockquote>\n');
    await tripleClickLine(page, 'alpha');

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page))
      .toBe('\n<blockquote><ul><li>alpha</li></ul>\n<p>beta<br>gamma</p></blockquote>\n');
  });

  const diagram = '<pre class="mermaid">flowchart TD\n  A --&gt; B</pre>';
  const linesBeforeDiagram = [
    {
      name: 'the last paragraph of a blockquote',
      body: `\n<blockquote><p>alpha</p><p>beta</p></blockquote>\n${diagram}\n<p>gamma</p>\n`,
      saved: `\n<blockquote><p>alpha</p><ul><li>beta</li></ul></blockquote>\n${diagram}\n<p>gamma</p>\n`,
    },
    {
      name: 'the last line of an alert without paragraphs',
      body: `\n<blockquote data-alert="note">alpha<br>beta</blockquote>\n${diagram}\n<p>gamma</p>\n`,
      saved: `\n<blockquote data-alert="note"><p>alpha</p>\n<ul><li>beta</li></ul></blockquote>\n${diagram}\n<p>gamma</p>\n`,
    },
    {
      name: 'the second paragraph of the last item of a list',
      body: `\n<ul><li><p>alpha</p><p>beta</p></li></ul>\n${diagram}\n<p>gamma</p>\n`,
      saved: `\n<ul><li><p>alpha</p><ul><li>beta</li></ul></li></ul>\n${diagram}\n<p>gamma</p>\n`,
    },
  ];
  for (const given of linesBeforeDiagram) {
    test(`pressing bulleted list after triple-clicking ${given.name} turns only that line into an item when a diagram follows`, async ({ page }) => {
      await openEditor(page, given.body);
      await tripleClickLine(page, 'beta');

      await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

      expect(await readSavedBody(page)).toBe(given.saved);
    });
  }

  test('pressing bulleted list in a bulleted list item turns the item back into a paragraph', async ({ page }) => {
    await openEditor(page, '\n<ul><li>abcd</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 2);

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page)).toBe('\n<p>abcd</p>\n');
  });

  test('turning the only item of a list with bare text directly under it back into a paragraph keeps the text in the body, wrapped in a paragraph', async ({ page }) => {
    await openEditor(page, '\n<ul>intro<li>abcd</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 2);

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page)).toBe('\n<p>intro</p>\n<p>abcd</p>\n');
  });

  test('pressing numbered list in a bulleted list item turns the whole list into an ol, leaving the nested list as a ul', async ({ page }) => {
    await openEditor(page, '\n<ul>\n<li>a<ul><li>b</li></ul></li>\n<li>c</li>\n</ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} > ul > li:last-child`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.orderedList);

    expect(await readBodyHtml(page)).toBe('\n<ol>\n<li>a<ul><li>b</li></ul></li>\n<li>c</li>\n</ol>\n');
  });

  test('selecting all in a bulleted list with a nested list and pressing numbered list turns the nested list into an ol as well', async ({ page }) => {
    await openEditor(page, '\n<ul>\n<li>a<ul><li>b</li></ul></li>\n<li>c</li>\n</ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 0);

    await selectAll(page);
    await pressToolbarItem(page, TOOLBAR_SLOT.orderedList);

    expect(await readBodyHtml(page)).toBe('\n<ol>\n<li>a<ol><li>b</li></ol></li>\n<li>c</li>\n</ol>\n');
  });

  test('pressing bulleted list right after opening an empty file, without clicking the body, materializes a paragraph and turns it into an item', async ({ page }) => {
    await openEditor(page, '');

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page)).toBe('\n<ul><li><br></li></ul>');
  });

  test('pressing bulleted list with a selection spanning paragraph, table and paragraph turns each paragraph into an item, leaving the table where it was', async ({ page }) => {
    const table = '<table><tbody><tr><td>cd</td></tr></tbody></table>';
    await openEditor(page, `\n<p>ab</p>\n${table}\n<p>ef</p>\n`);
    await selectRange(
      page,
      { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 1 },
      { selector: `${EDITOR_ROOT} p:last-of-type`, childIndex: 0, offset: 1 },
    );

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page)).toBe(`\n<ul><li>ab</li></ul>\n${table}\n<ul><li>ef</li></ul>\n`);
  });

  test('pressing bulleted list with a selection including bare text directly under the editor root wraps it in a paragraph and then turns it into an item', async ({ page }) => {
    await openEditor(page, 'ab');
    await selectRange(
      page,
      { selector: EDITOR_ROOT, childIndex: 0, offset: 0 },
      { selector: EDITOR_ROOT, childIndex: 0, offset: 2 },
    );

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page)).toBe('\n<ul><li>ab</li></ul>');
  });

  test('pressing bulleted list with a selection from the end of a paragraph into the bare text right after it turns both lines into items', async ({ page }) => {
    await openEditor(page, '<p>ab</p>cd');
    await selectRange(
      page,
      { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 2 },
      { selector: EDITOR_ROOT, childIndex: 1, offset: 1 },
    );

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page)).toBe('<ul><li>ab</li>\n<li>cd</li></ul>');
  });

  test('after selecting several paragraphs and pressing bulleted list, the selection still covers the same text as before the operation', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n<p>def</p>\n');
    await selectRange(
      page,
      { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 1 },
      { selector: `${EDITOR_ROOT} p:last-of-type`, childIndex: 0, offset: 2 },
    );

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await page.evaluate(() => {
      const range = window.getSelection()?.getRangeAt(0);
      return [range?.startContainer.textContent, range?.startOffset, range?.endContainer.textContent, range?.endOffset];
    })).toEqual(['abc', 1, 'def', 2]);
  });

  test('pressing numbered list in a paragraph right after a numbered list makes it the last item of the existing list, continuing the numbering', async ({ page }) => {
    await openEditor(page, '\n<ol start="3">\n<li>a</li>\n</ol>\n<p>b</p>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.orderedList);

    expect(await readBodyHtml(page)).toBe('\n<ol start="3">\n<li>a</li>\n<li>b</li>\n</ol>\n');
  });

  test('turning a paragraph between two lists of the same kind into an item merges all three into one list', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li></ul>\n<p>b</p>\n<ul><li>c</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a</li>\n<li>b</li>\n<li>c</li></ul>\n');
  });

  test('a list is not merged even when switching its kind leaves it next to a list of the same kind', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li></ul>\n<ol><li>b</li></ol>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.orderedList);

    expect(await readBodyHtml(page)).toBe('\n<ol><li>a</li></ol>\n<ol><li>b</li></ol>\n');
  });

  test('pressing numbered list in a middle item of a numbered list puts a paragraph in between, and the tail continues the numbering', async ({ page }) => {
    await openEditor(page, '\n<ol>\n<li>a</li>\n<li>b</li>\n<li>c</li>\n</ol>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li:nth-child(2)`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.orderedList);

    expect(await readBodyHtml(page))
      .toBe('\n<ol>\n<li>a</li>\n</ol>\n<p>b</p>\n<ol start="2">\n<li>c</li></ol>\n');
  });

  test('pressing bulleted list with a selection spanning 2 of 3 items turns only the selected items back into paragraphs', async ({ page }) => {
    await openEditor(page, '\n<ul>\n<li>a</li>\n<li>b</li>\n<li>c</li>\n</ul>\n');
    await selectRange(
      page,
      { selector: `${EDITOR_ROOT} li`, childIndex: 0, offset: 0 },
      { selector: `${EDITOR_ROOT} li:nth-child(2)`, childIndex: 0, offset: 1 },
    );

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page)).toBe('\n\n<p>a</p>\n<p>b</p>\n<ul>\n<li>c</li>\n</ul>\n');
  });

  test('pressing bulleted list once sends exactly one edit unit pair to the host', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    await expect.poll(() => countMessages(page, VIEW_TO_HOST_MESSAGE_TYPE.editTransaction)).toBe(1);
  });

  test('pressing bulleted list while an overlay is up leaves the tree unchanged', async ({ page }) => {
    const body = '\n<p>ab</p>\n';
    await openEditor(page, body);
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 1);
    await page.evaluate((reason) => {
      window.__uiShellProbe?.()?.overlay.present(reason, { heading: '', descriptions: [], actions: [] });
    }, INPUT_STOP_REASON.saveRoundTrip);

    await page.locator(`${TOOLBAR} [data-slot="${TOOLBAR_SLOT.bulletList}"] > button`).dispatchEvent('click');

    expect(await readBodyHtml(page)).toBe(body);
  });

  test('pressing bulleted list in a paragraph in a cell inside an item leaves the outer list alone and creates a new list inside the cell', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<table><tbody><tr><td><p>c</p></td></tr></tbody></table></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} td p`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page))
      .toBe('\n<ul><li>a<table><tbody><tr><td><ul><li>c</li></ul></td></tr></tbody></table></li></ul>\n');
  });

  test('turning a paragraph into a bulleted list and back makes the saved body the same as the original body', async ({ page }) => {
    const body = '\n<p>abcd</p>\n';
    await openEditor(page, body);
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 2);

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);
    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await page.evaluate(() => window.__serializationProbe?.()?.current)).toBe(body);
  });
});

test.describe('indenting and outdenting with Tab and Shift+Tab', () => {
  test('pressing Tab in the second item makes it an item of the previous item\'s nested list', async ({ page }) => {
    await openEditor(page, '\n<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li:nth-child(2)`, 1);

    await page.keyboard.press('Tab');

    expect(await readBodyHtml(page)).toBe('\n<ul>\n<li>a\n<ul>\n<li>b</li></ul></li>\n</ul>\n');
  });

  test('pressing Shift+Tab in a nested item makes it an item of the list one level out', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ul><li>b</li></ul></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li li`, 1);

    await page.keyboard.press('Shift+Tab');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a</li>\n<li>b</li></ul>\n');
  });

  test('pressing Shift+Tab in a top-level middle item turns it into a paragraph and splits the list around it', async ({ page }) => {
    await openEditor(page, '\n<ul>\n<li>a</li>\n<li>b</li>\n<li>c</li>\n</ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li:nth-child(2)`, 1);

    await page.keyboard.press('Shift+Tab');

    expect(await readBodyHtml(page)).toBe('\n<ul>\n<li>a</li>\n</ul>\n<p>b</p>\n<ul>\n<li>c</li></ul>\n');
  });

  test('pressing Tab in the first item changes neither the tree nor the focus, and the key does not reach the forwarded key record', async ({ page }) => {
    const body = '\n<ul><li>a</li><li>b</li></ul>\n';
    await openEditor(page, body);
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 1);
    await installForwardRecord(page);

    await page.keyboard.press('Tab');

    expect([
      await readBodyHtml(page),
      await page.evaluate(() => document.activeElement?.id),
      (await readForwardedKeys(page)).includes('Tab'),
    ]).toEqual([body, EDITOR_ROOT_ELEMENT_ID, false]);
  });

  test('pressing Tab in a paragraph outside the list leaves the paragraph and the list unchanged, and the key does not reach the forwarded key record', async ({ page }) => {
    const body = '\n<p>a</p>\n<ul><li>b</li></ul>\n';
    await openEditor(page, body);
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 1);
    await installForwardRecord(page);

    await page.keyboard.press('Tab');

    expect([await readBodyHtml(page), (await readForwardedKeys(page)).includes('Tab')]).toEqual([body, false]);
  });

  test('pressing Tab in a cell inside an item leaves the list unchanged', async ({ page }) => {
    // Tab in the last cell adds a row to the table, so press it where a next cell exists and check that the
    // tree does not change.
    const body = '\n<ul><li>a</li><li>b<table><tbody><tr><td>c</td><td>d</td></tr></tbody></table></li></ul>\n';
    await openEditor(page, body);
    await placeCaretInText(page, `${EDITOR_ROOT} td`, 1);

    await page.keyboard.press('Tab');

    expect(await readBodyHtml(page)).toBe(body);
  });

  test('pressing Tab in the second item of a list inside a cell nests it', async ({ page }) => {
    await openEditor(page, '\n<table><tbody><tr><td><ul><li>a</li><li>b</li></ul></td></tr></tbody></table>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li:nth-child(2)`, 1);

    await page.keyboard.press('Tab');

    expect(await readBodyHtml(page))
      .toBe('\n<table><tbody><tr><td><ul><li>a\n<ul><li>b</li></ul></li></ul></td></tr></tbody></table>\n');
  });

  test('pressing Tab with a selection spanning the last 2 of 3 items nests both together', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li><li>b</li><li>c</li></ul>\n');
    await selectRange(
      page,
      { selector: `${EDITOR_ROOT} li:nth-child(2)`, childIndex: 0, offset: 0 },
      { selector: `${EDITOR_ROOT} li:nth-child(3)`, childIndex: 0, offset: 1 },
    );

    await page.keyboard.press('Tab');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a\n<ul><li>b</li>\n<li>c</li></ul></li></ul>\n');
  });

  test('pressing Shift+Tab in the first item of a nested list moves the following items into its nested list, keeping their visual level', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ul><li>b</li><li>c</li></ul></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li li`, 1);

    await page.keyboard.press('Shift+Tab');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a</li>\n<li>b\n<ul><li>c</li></ul></li></ul>\n');
  });

  test('keeps document order after Shift+Tab when the parent item has a paragraph after the nested list', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ul><li>b</li></ul><p>p</p></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li li`, 1);

    await page.keyboard.press('Shift+Tab');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a</li>\n<li>b\n<p>p</p></li></ul>\n');
  });

  test('keeps bare text after the nested list in the parent item after the placed item following Shift+Tab', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ul><li>b</li></ul>note</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li li`, 1);

    await page.keyboard.press('Shift+Tab');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a</li>\n<li>b\n<p>note</p></li></ul>\n');
  });
});

test.describe('Enter in list items', () => {
  test('pressing Enter in an empty nested item makes it an item of the list one level out', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ul><li><br></li></ul></li></ul>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} li li`);

    await page.keyboard.press('Enter');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a</li>\n<li><br></li></ul>\n');
  });

  test('pressing Enter in an empty top-level item turns it into a paragraph, and the caret stays in that paragraph', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li><li><br></li></ul>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} li:nth-child(2)`);

    await page.keyboard.press('Enter');

    expect([await readBodyHtml(page), await isCaretInside(page, `${EDITOR_ROOT} p`)])
      .toEqual(['\n<ul><li>a</li></ul>\n<p><br></p>\n', true]);
  });

  test('pressing Enter twice in the last empty nested item leaves the top level and becomes a paragraph', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ul><li>b</li><li><br></li></ul></li></ul>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} li li:nth-child(2)`);

    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a<ul><li>b</li></ul></li></ul>\n<p><br></p>\n');
  });

  test('pressing Enter at the end of the line of an item with a nested list creates an empty item at the start of the nested list', async ({ page }) => {
    await openEditor(page, '\n<ul><li>ab<ul><li>c</li></ul></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 2);

    await page.keyboard.press('Enter');

    expect([await readBodyHtml(page), await isCaretInside(page, `${EDITOR_ROOT} li li:first-of-type`)])
      .toEqual(['\n<ul><li>ab<ul>\n<li><br></li>\n<li>c</li></ul></li></ul>\n', true]);
  });

  test('pressing Enter in the middle of the line of an item with a nested list moves the following text and the nested list to a new item', async ({ page }) => {
    await openEditor(page, '\n<ul><li>ab<ul><li>c</li></ul></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 1);

    await page.keyboard.press('Enter');

    expect([await readBodyHtml(page), await readCaret(page)])
      .toEqual(['\n<ul><li>a</li>\n<li>b<ul><li>c</li></ul></li></ul>\n', ['b', 0]]);
  });

  test('pressing Enter at the start of the line of an item with a nested list creates an empty item right before, and the caret stays in the original item', async ({ page }) => {
    await openEditor(page, '\n<ul><li>ab<ul><li>c</li></ul></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 0);

    await page.keyboard.press('Enter');

    expect([await readBodyHtml(page), await readCaret(page)])
      .toEqual(['\n<ul>\n<li><br></li>\n<li>ab<ul><li>c</li></ul></li></ul>\n', ['ab', 0]]);
  });

  test('pressing Enter on an empty line inside a format, in an item that goes on with a paragraph, creates an empty item above that Arrow Up moves into', async ({ page }) => {
    await openEditor(page, '\n<ul>\n<li>ab</li>\n<li><strong><br></strong>\n<p>cd</p></li>\n</ul>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} strong`);

    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.type('X');

    expect(await readOutline(page)).toEqual(['- ab', '- X', '-', '  cd']);
  });

  test('pressing Enter in the trailing empty paragraph of an item removes the paragraph and creates the next item', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ul><li>b</li></ul>\n<p><br></p></li></ul>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} p`);

    await page.keyboard.press('Enter');

    expect([await readBodyHtml(page), await isCaretInside(page, `${EDITOR_ROOT} > ul > li:last-child`)])
      .toEqual(['\n<ul><li>a<ul><li>b</li></ul></li>\n<li><br></li></ul>\n', true]);
  });

  test('pressing Enter at the end of an item whose line is a paragraph creates the next item, whose line is also a paragraph', async ({ page }) => {
    await openEditor(page, '\n<ul><li><p>ab</p></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 2);

    await page.keyboard.press('Enter');

    expect(await readBodyHtml(page)).toBe('\n<ul><li><p>ab</p></li>\n<li><p><br></p></li></ul>\n');
  });

  test('pressing Enter in an empty item whose line is a paragraph leaves the list and becomes a paragraph', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li><li><p><br></p></li></ul>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} p`);

    await page.keyboard.press('Enter');

    expect([await readBodyHtml(page), await isCaretInside(page, `${EDITOR_ROOT} > p`)])
      .toEqual(['\n<ul><li>a</li></ul>\n<p><br></p>\n', true]);
  });

  test('selecting from the line of an item with a nested list into a nested item and pressing Enter joins both ends into the line of the item and splits it there', async ({ page }) => {
    await openEditor(page, '\n<ul><li>abc<ul><li>def</li></ul></li></ul>\n');
    await selectRange(
      page,
      { selector: `${EDITOR_ROOT} li`, childIndex: 0, offset: 1 },
      { selector: `${EDITOR_ROOT} li li`, childIndex: 0, offset: 1 },
    );

    await page.keyboard.press('Enter');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a</li>\n<li>ef</li></ul>\n');
  });

  test('pressing Enter in the middle of an inline-only item splits it into two items', async ({ page }) => {
    await openEditor(page, '\n<ul><li>ab</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 1);

    await page.keyboard.press('Enter');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a</li>\n<li>b</li></ul>\n');
  });

  test('pressing Shift+Enter on the line of an item with a nested list inserts a line break within the block without splitting', async ({ page }) => {
    await openEditor(page, '\n<ul><li>ab<ul><li>c</li></ul></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 1);

    await page.keyboard.press('Shift+Enter');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a<br>b<ul><li>c</li></ul></li></ul>\n');
  });

  test('pressing Enter in an empty item delivers exactly one settled edit unit to the host', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li><li><br></li></ul>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} li:nth-child(2)`);

    await page.keyboard.press('Enter');

    await expect.poll(() => countMessages(page, VIEW_TO_HOST_MESSAGE_TYPE.editTransaction)).toBe(1);
  });

  test('Enter in an empty item still leaves the list after the document is replaced', async ({ page }) => {
    await openEditor(page, '\n<p>x</p>\n');
    await replaceBody(page, '\n<ul><li>a</li><li><br></li></ul>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} li:nth-child(2)`);

    await page.keyboard.press('Enter');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a</li></ul>\n<p><br></p>\n');
  });
});

test.describe('backward delete at the start of the first item', () => {
  test('pressing Backspace at the start of the first item turns it into a paragraph, and the caret stays before the same character', async ({ page }) => {
    await openEditor(page, '\n<ul><li>ab</li><li>cd</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 0);

    await page.keyboard.press('Backspace');

    expect([await readBodyHtml(page), await readCaret(page)])
      .toEqual(['\n\n<p>ab</p>\n<ul><li>cd</li></ul>\n', ['ab', 0]]);
  });

  test('pressing Backspace at the start of the first item of a nested list makes it an item of the list one level out', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ul><li>b</li></ul></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li li`, 0);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a</li>\n<li>b</li></ul>\n');
  });

  test('pressing Backspace twice in an empty first item turns it into an empty paragraph, then merges it into the end of the previous paragraph', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n<ul><li><br></li></ul>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} li`);

    await page.keyboard.press('Backspace');
    const afterFirst = await readBodyHtml(page);
    await page.keyboard.press('Backspace');

    expect([afterFirst, await readBodyHtml(page)]).toEqual(['\n<p>ab</p>\n<p><br></p>\n', '\n<p>ab</p>\n']);
  });

  test('a word-wise backward delete at the start of the first item turns it into a paragraph, just like a character-wise one', async ({ page }) => {
    await openEditor(page, '\n<ul><li>ab</li><li>cd</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 0);

    await deleteWordBackward(page);

    expect(await readBodyHtml(page)).toBe('\n\n<p>ab</p>\n<ul><li>cd</li></ul>\n');
  });

  test('pressing Backspace at the start of the heading of an item whose first child is a heading moves it out of the item as a heading', async ({ page }) => {
    await openEditor(page, '\n<ul><li><h2>ab</h2></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} h2`, 0);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<h2>ab</h2>\n');
  });

  test('turning the only item of a list with an HTML comment back into a paragraph with Backspace at its start keeps the comment in the body', async ({ page }) => {
    await openEditor(page, '\n<ul><!-- memo --><li>ab</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 0);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<!-- memo -->\n<p>ab</p>\n');
  });
});

test.describe('deleting at list boundaries', () => {
  test('pressing Backspace at the start of an item whose previous item has a nested list merges into the end of the last nested item', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ul><li>x</li></ul></li><li>b</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} > ul > li:nth-child(2)`, 0);

    await page.keyboard.press('Backspace');

    expect([await readBodyHtml(page), await isCaretInside(page, `${EDITOR_ROOT} li li`)])
      .toEqual(['\n<ul><li>a<ul><li>xb</li></ul></li></ul>\n', true]);
  });

  test('pressing Backspace at the start of an empty paragraph right after a list removes the paragraph and moves the caret to the end of the last item', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li></ul>\n<p><br></p>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} p`);

    await page.keyboard.press('Backspace');

    expect([await readBodyHtml(page), await isCaretInside(page, `${EDITOR_ROOT} li`)])
      .toEqual(['\n<ul><li>a</li></ul>\n', true]);
  });

  test('merging a paragraph between two numbered lists with Backspace merges the lists into one, continuing the numbering', async ({ page }) => {
    await openEditor(page, '\n<ol><li>a</li></ol>\n<p>b</p>\n<ol><li>c</li></ol>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 0);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<ol><li>ab</li>\n<li>c</li></ol>\n');
  });

  test('pressing Backspace at the start of an item that has its own nested list moves its content to the previous item, keeping the nested items\' level', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} > ul > li:nth-child(2)`, 0);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>ab\n<ul><li>c</li></ul></li></ul>\n');
  });

  test('pressing Backspace at the start of an item with text after its nested list keeps that text in the previous item, wrapped in a paragraph', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li><li>b<ul><li>c</li></ul>note</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} > ul > li:nth-child(2)`, 0);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>ab\n<ul><li>c</li></ul>\n<p>note</p></li></ul>\n');
  });

  test('pressing Backspace at the start of a paragraph inside an item with own content moves the paragraph content to the end of the own content', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<p>p</p></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 0);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>ap</li></ul>\n');
  });

  test('when the merge target is an empty item, that item is removed and the item holding the caret stays as it is', async ({ page }) => {
    await openEditor(page, '\n<ul><li><br></li><li>b<ul><li>c</li></ul></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} > ul > li:nth-child(2)`, 0);

    await page.keyboard.press('Backspace');

    expect([await readBodyHtml(page), await readCaret(page)])
      .toEqual(['\n<ul><li>b<ul><li>c</li></ul></li></ul>\n', ['b', 0]]);
  });

  test('pressing Backspace at the start of an item whose previous item ends with a code block leaves the tree unchanged', async ({ page }) => {
    const body = '\n<ul><li>a<pre><code>x</code></pre></li><li>b</li></ul>\n';
    await openEditor(page, body);
    await placeCaretInText(page, `${EDITOR_ROOT} > ul > li:nth-child(2)`, 0);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe(body);
  });

  test('pressing Delete at the end of the own content of an item with a nested list leaves the tree unchanged', async ({ page }) => {
    const body = '\n<ul><li>ab<ul><li>c</li></ul></li></ul>\n';
    await openEditor(page, body);
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 2);

    await page.keyboard.press('Delete');

    expect(await readBodyHtml(page)).toBe(body);
  });

  test('pressing Delete in the empty line of an item whose nested list starts on the next line of the HTML, also right after deleting the text of that line, changes nothing, and the next character goes into the line', async ({ page }) => {
    const body = '\n<ul>\n<li><br>\n<ul>\n<li>cd</li>\n</ul>\n</li>\n</ul>\n';
    await openEditor(page, body);
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} li`);
    await page.keyboard.press('Delete');
    const unchanged = await readBodyHtml(page);
    await page.keyboard.type('X');
    const typed = await readOutline(page);

    await openEditor(page, '\n<ul>\n<li>ab\n<ul>\n<li>cd</li>\n</ul>\n</li>\n</ul>\n');
    const line = { selector: `${EDITOR_ROOT} li`, childIndex: 0 };
    await selectRange(page, { ...line, offset: 0 }, { ...line, offset: 2 });
    await page.keyboard.press('Delete');
    await page.keyboard.press('Delete');
    await page.keyboard.type('X');

    expect([unchanged, typed, await readOutline(page)]).toEqual([body, ['- X', '  - cd'], ['- X', '  - cd']]);
  });

  test('pressing Delete at the end of the paragraph of an item whose line is a paragraph merges it with the following paragraph', async ({ page }) => {
    await openEditor(page, '\n<ul><li><p>ab</p><p>cd</p></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 2);

    await page.keyboard.press('Delete');

    expect(await readBodyHtml(page)).toBe('\n<ul><li><p>abcd</p></li></ul>\n');
  });

  test('pressing Backspace at the start of an item when both items are inline-only merges it with the previous item', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li><li>b</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li:nth-child(2)`, 0);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>ab</li></ul>\n');
  });
});

test.describe('ranges over list levels', () => {
  // Grant permissions so that paste can be checked with the real clipboard.
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('pressing Backspace over a range from an item line into a deeper nested item joins both ends into the line of the start item, and the items after the end move one level below it', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'Prepare the build', offset: 4 }, { text: 'package.json', offset: 4 });

    await page.keyboard.press('Backspace');

    expect(await readOutline(page)).toEqual([
      '1. Prepage.json',
      '  - CHANGELOG',
      '  - Write the changelog',
      '1. Publish',
    ]);
    expect(await readSavedBody(page)).toBe([
      '\n<ol>',
      '<li>Prepage.json',
      '<ul>',
      '<li>CHANGELOG</li>',
      '<li>Write the changelog</li>',
      '</ul>',
      '</li>',
      '<li>Publish</li>',
      '</ol>\n',
    ].join('\n'));
  });

  test('typing over a range from an item line into a deeper nested item puts the character on the joined line', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'Prepare the build', offset: 4 }, { text: 'package.json', offset: 4 });

    await page.keyboard.type('X');

    expect(await readOutline(page)).toEqual([
      '1. PrepXage.json',
      '  - CHANGELOG',
      '  - Write the changelog',
      '1. Publish',
    ]);
    expect(await readSavedBody(page)).not.toMatch(LINE_LESS_ITEM);
  });

  test('pasting text over a range from an item line into a deeper nested item puts the text on the joined line', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'Prepare the build', offset: 4 }, { text: 'package.json', offset: 4 });

    await paste(page, { 'text/plain': 'X' });

    expect(await readOutline(page)).toEqual([
      '1. PrepXage.json',
      '  - CHANGELOG',
      '  - Write the changelog',
      '1. Publish',
    ]);
    expect(await readSavedBody(page)).toBe([
      '\n<ol>',
      '<li>PrepXage.json',
      '<ul>',
      '<li>CHANGELOG</li>',
      '<li>Write the changelog</li>',
      '</ul>',
      '</li>',
      '<li>Publish</li>',
      '</ol>\n',
    ].join('\n'));
  });

  test('committing an IME composition over a range from an item line into a deeper nested item puts the characters at the start and leaves the range in place', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'Prepare the build', offset: 4 }, { text: 'package.json', offset: 4 });
    const ime = await page.context().newCDPSession(page);

    await ime.send('Input.imeSetComposition', { text: 'あ', selectionStart: 1, selectionEnd: 1 });
    await ime.send('Input.insertText', { text: '亜' });

    expect(await readSavedBody(page)).toBe(NESTED_LISTS.replace('Prepare the build', 'Prep亜are the build'));
  });

  const shallowerEnds = [
    {
      name: 'from the last nested item to the next top-level item with Delete',
      start: { text: 'CHANGELOG', offset: 4 },
      end: { text: 'Publish', offset: 3 },
      key: 'Delete',
      outline: ['1. Prepare the build', '  - Update the version', '    - package.json', '    - CHANlish'],
    },
    {
      name: 'from a third-level item to a second-level item with Backspace',
      start: { text: 'package.json', offset: 4 },
      end: { text: 'Write the changelog', offset: 3 },
      key: 'Backspace',
      outline: ['1. Prepare the build', '  - Update the version', '    - packte the changelog', '1. Publish'],
    },
    {
      name: 'from a second-level item to a top-level item with Delete',
      start: { text: 'Write the changelog', offset: 3 },
      end: { text: 'Publish', offset: 3 },
      key: 'Delete',
      outline: ['1. Prepare the build', '  - Update the version', '    - package.json', '    - CHANGELOG', '  - Wrilish'],
    },
  ];
  for (const given of shallowerEnds) {
    test(`deleting a range into a shallower item joins both ends at the level of the start item: ${given.name}`, async ({ page }) => {
      await openEditor(page, NESTED_LISTS);
      await selectBetweenTexts(page, given.start, given.end);

      await page.keyboard.press(given.key);

      expect(await readOutline(page)).toEqual(given.outline);
      expect(await readSavedBody(page)).not.toMatch(LINE_LESS_ITEM);
    });
  }

  test('typing over a range from a nested item into a shallower item puts the character on the line of the start item', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'CHANGELOG', offset: 4 }, { text: 'Publish', offset: 3 });

    await page.keyboard.type('X');

    expect(await readOutline(page))
      .toEqual(['1. Prepare the build', '  - Update the version', '    - package.json', '    - CHANXlish']);
  });

  test('typing over a range from the start of an item line to the end of a deeper nested item leaves one line at the start level, and Enter after the character adds an item at that level', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'Update the version', offset: 0 }, { text: 'CHANGELOG', offset: 9 });

    await page.keyboard.type('X');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Y');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - X',
      '  - Y',
      '  - Write the changelog',
      '1. Publish',
    ]);
    expect(await readSavedBody(page)).not.toMatch(LINE_LESS_ITEM);
  });

  test('triple-clicking the line of an item with a nested list and typing replaces only the text of the line', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await tripleClickLine(page, 'Update the version');

    await page.keyboard.type('X');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - X',
      '    - package.json',
      '    - CHANGELOG',
      '  - Write the changelog',
      '1. Publish',
    ]);
    const saved = await readSavedBody(page);
    expect([LINE_LESS_ITEM.test(saved), /<li>X\n<ul>/u.test(saved)]).toEqual([false, true]);
  });

  test('triple-clicking the line of a nested item without nested items and pressing Delete leaves the emptied line, and the next item keeps its level', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await tripleClickLine(page, 'CHANGELOG');

    await page.keyboard.press('Delete');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - Update the version',
      '    - package.json',
      '    -',
      '  - Write the changelog',
      '1. Publish',
    ]);
  });

  test('triple-clicking the line of an item with a nested list and pressing Delete removes the item and lifts the nested list one level, keeping its kind', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await tripleClickLine(page, 'Prepare the build');

    await page.keyboard.press('Delete');

    expect([await readOutline(page), await readCaret(page)]).toEqual([
      ['- Update the version', '  - package.json', '  - CHANGELOG', '- Write the changelog', '1. Publish'],
      ['Update the version\n', 0],
    ]);
    expect(await readSavedBody(page)).toBe([
      '\n\n<ul>',
      '<li>Update the version',
      '<ul>',
      '<li>package.json</li>',
      '<li>CHANGELOG</li>',
      '</ul>',
      '</li>',
      '<li>Write the changelog</li>',
      '</ul>',
      '<ol>',
      '<li>Publish</li>',
      '</ol>\n',
    ].join('\n'));
  });

  test('pressing Delete over a range from the start of an item line to the start of the next line removes the item as triple-clicking does', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'Prepare the build', offset: 0 }, { text: 'Update the version', offset: 0 });

    await page.keyboard.press('Delete');

    expect(await readOutline(page))
      .toEqual(['- Update the version', '  - package.json', '  - CHANGELOG', '- Write the changelog', '1. Publish']);
  });

  test('pressing Delete over a range from the end of an item line to the start of its first nested item joins the two lines', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'Prepare the build', offset: 17 }, { text: 'Update the version', offset: 0 });

    await page.keyboard.press('Delete');

    expect(await readSavedBody(page)).toBe([
      '\n<ol>',
      '<li>Prepare the buildUpdate the version',
      '<ul>',
      '<li>package.json</li>',
      '<li>CHANGELOG</li>',
      '<li>Write the changelog</li>',
      '</ul>',
      '</li>',
      '<li>Publish</li>',
      '</ol>\n',
    ].join('\n'));
  });

  test('cutting a range over list levels joins both ends as Backspace does', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'package.json', offset: 4 }, { text: 'Write the changelog', offset: 3 });

    await pressPrimaryShortcut(page, 'X');

    expect(await readOutline(page))
      .toEqual(['1. Prepare the build', '  - Update the version', '    - packte the changelog', '1. Publish']);
  });

  test('pressing Delete over a range between two items of the same nested list merges them as before', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'package.json', offset: 4 }, { text: 'CHANGELOG', offset: 4 });

    await page.keyboard.press('Delete');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - Update the version',
      '    - packGELOG',
      '  - Write the changelog',
      '1. Publish',
    ]);
  });

  test('deleting all the text of both items of a nested list and typing leaves one item holding the character', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'package.json', offset: 0 }, { text: 'CHANGELOG', offset: 9 });

    await page.keyboard.press('Delete');
    await page.keyboard.type('X');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - Update the version',
      '    - X',
      '  - Write the changelog',
      '1. Publish',
    ]);
  });

  test('pressing Shift+End and Delete in the line of an item with a nested list deletes only the rest of the line', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'Update the version', offset: 6 }, { text: 'Update the version', offset: 6 });

    await page.keyboard.press('Shift+End');
    await page.keyboard.press('Delete');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - Update',
      '    - package.json',
      '    - CHANGELOG',
      '  - Write the changelog',
      '1. Publish',
    ]);
  });

  test('pressing Enter over a range between two items of the same list splits the joined line at that level', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'Update the version', offset: 6 }, { text: 'Write the changelog', offset: 5 });

    await page.keyboard.press('Enter');

    expect(await readOutline(page))
      .toEqual(['1. Prepare the build', '  - Update', '  - the changelog', '1. Publish']);
  });

  test('selecting all and pressing Delete leaves one empty paragraph', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await focusEditor(page);
    await selectAll(page);

    await page.keyboard.press('Delete');

    expect(await readBodyHtml(page)).toBe('\n<p><br></p>\n');
  });

  test('selecting all and typing leaves one item holding the character', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await focusEditor(page);
    await selectAll(page);

    await page.keyboard.type('X');

    expect(await readOutline(page)).toEqual(['1. X']);
  });
});

test.describe('Enter, Tab and the list buttons on nested lists', () => {
  /**
   * Reads the pressed state of the 2 list buttons.
   *
   * @param page The page to operate on.
   * @returns The pressed state of bulleted list and numbered list.
   */
  async function readListPressed(page: Page): Promise<(string | null)[]> {
    await settleFollow(page);
    return [await readPressed(page, TOOLBAR_SLOT.bulletList), await readPressed(page, TOOLBAR_SLOT.orderedList)];
  }

  /**
   * Places the caret in the first text of the editor root that starts with the given text.
   *
   * @param page The page to operate on.
   * @param text The text at the start of the line.
   * @param offset The offset within the text.
   */
  async function placeCaretAtText(page: Page, text: string, offset: number): Promise<void> {
    await selectBetweenTexts(page, { text, offset }, { text, offset });
  }

  test('pressing Enter again and again in an empty nested item takes it one level out each time, and at the top it becomes a paragraph that takes what is typed', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await placeCaretAtText(page, 'CHANGELOG', 9);

    for (let count = 0; count < 4; count += 1) {
      await page.keyboard.press('Enter');
    }
    await page.keyboard.type('X');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - Update the version',
      '    - package.json',
      '    - CHANGELOG',
      'X',
      '- Write the changelog',
      '1. Publish',
    ]);
    expect(await readSavedBody(page)).not.toMatch(LINE_LESS_ITEM);
  });

  test('typing into the empty line of an item that has taken the following items as its nested list saves no line break before the nested list', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await placeCaretAtText(page, 'CHANGELOG', 9);

    await page.keyboard.press('Enter');
    await page.keyboard.type('X');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Y');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Z');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - Update the version',
      '    - package.json',
      '    - CHANGELOG',
      '    - X',
      '  - Y',
      '1. Z',
      '  - Write the changelog',
      '1. Publish',
    ]);
    expect(await readSavedBody(page)).toMatch(/<li>Z\n<ul>/u);
  });

  test('pressing Tab in an item after an item whose nested list is of another kind moves it to the end of that list, taking its kind', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await placeCaretAtText(page, 'Publish', 3);

    await page.keyboard.press('Tab');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - Update the version',
      '    - package.json',
      '    - CHANGELOG',
      '  - Write the changelog',
      '  - Publish',
    ]);
  });

  test('pressing Tab in a bulleted item after an item whose nested list is numbered moves it into that list', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ol><li>x</li></ol></li><li>b</li></ul>\n');
    await placeCaretAtText(page, 'b', 1);

    await page.keyboard.press('Tab');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a<ol><li>x</li>\n<li>b</li></ol></li></ul>\n');
  });

  test('pressing Tab over a range from a third-level item into a second-level item moves both one level deeper', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'CHANGELOG', offset: 2 }, { text: 'Write the changelog', offset: 5 });

    await page.keyboard.press('Tab');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - Update the version',
      '    - package.json',
      '      - CHANGELOG',
      '    - Write the changelog',
      '1. Publish',
    ]);
    expect(await readSavedBody(page)).not.toMatch(LINE_LESS_ITEM);
  });

  test('pressing Tab over a range from the first item of a nested list changes nothing, as no selected group has an item before it', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'Update the version', offset: 2 }, { text: 'Write the changelog', offset: 5 });

    await page.keyboard.press('Tab');

    expect(await readOutline(page)).toEqual(NESTED_OUTLINE);
  });

  test('pressing Shift+Tab over a range from a third-level item into a second-level item moves every selected item one level out', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'package.json', offset: 2 }, { text: 'Write the changelog', offset: 5 });

    await page.keyboard.press('Shift+Tab');

    expect(await readOutline(page)).toEqual([
      '1. Prepare the build',
      '  - Update the version',
      '  - package.json',
      '  - CHANGELOG',
      '1. Write the changelog',
      '1. Publish',
    ]);
    expect(await readSavedBody(page)).not.toMatch(LINE_LESS_ITEM);
  });

  test('selecting all and pressing Tab changes nothing, and Shift+Tab then moves everything one level out', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await focusEditor(page);
    await selectAll(page);

    await page.keyboard.press('Tab');
    const afterTab = await readOutline(page);
    await page.keyboard.press('Shift+Tab');

    expect([afterTab, await readOutline(page)]).toEqual([
      NESTED_OUTLINE,
      ['Prepare the build', '- Update the version', '  - package.json', '  - CHANGELOG', '- Write the changelog', 'Publish'],
    ]);
  });

  const levelSwitches = [
    {
      name: 'a third-level item',
      text: 'package.json',
      outline: ['1. Prepare the build', '  - Update the version', '    1. package.json', '    1. CHANGELOG', '  - Write the changelog', '1. Publish'],
    },
    {
      name: 'a second-level item',
      text: 'Write the changelog',
      outline: ['1. Prepare the build', '  1. Update the version', '    - package.json', '    - CHANGELOG', '  1. Write the changelog', '1. Publish'],
    },
  ];
  for (const given of levelSwitches) {
    test(`pressing numbered list with the caret in a nested item switches only the list of that item: ${given.name}`, async ({ page }) => {
      await openEditor(page, NESTED_LISTS);
      await placeCaretAtText(page, given.text, 3);

      await pressToolbarItem(page, TOOLBAR_SLOT.orderedList);

      expect(await readOutline(page)).toEqual(given.outline);
    });
  }

  const operationsAtLineEnd = [
    {
      name: 'Tab',
      body: NESTED_LISTS,
      text: 'Write the changelog',
      operate: async (page: Page): Promise<void> => page.keyboard.press('Tab'),
      outline: ['1. Prepare the build', '  - Update the version', '    - package.json', '    - CHANGELOG', '    - Write the changelogX', '1. Publish'],
    },
    {
      name: 'Tab, with another list after the item',
      body: '\n<ul>\n<li>alpha</li>\n<li>beta</li>\n</ul>\n<ol>\n<li>gamma</li>\n</ol>\n',
      text: 'beta',
      operate: async (page: Page): Promise<void> => page.keyboard.press('Tab'),
      outline: ['- alpha', '  - betaX', '1. gamma'],
    },
    {
      name: 'Tab, with a space between the formatted words of the item before',
      body: '\n<ul>\n<li><b>alpha</b> <i>beta</i></li>\n<li>gamma</li>\n<li>delta</li>\n</ul>\n',
      text: 'gamma',
      operate: async (page: Page): Promise<void> => page.keyboard.press('Tab'),
      outline: ['- alpha beta', '  - gammaX', '- delta'],
    },
    {
      name: 'Shift+Tab',
      body: NESTED_LISTS,
      text: 'CHANGELOG',
      operate: async (page: Page): Promise<void> => page.keyboard.press('Shift+Tab'),
      outline: ['1. Prepare the build', '  - Update the version', '    - package.json', '  - CHANGELOGX', '  - Write the changelog', '1. Publish'],
    },
    {
      name: 'the button of the other list kind',
      body: NESTED_LISTS,
      text: 'Write the changelog',
      operate: async (page: Page): Promise<void> => pressToolbarItem(page, TOOLBAR_SLOT.orderedList),
      outline: ['1. Prepare the build', '  1. Update the version', '    - package.json', '    - CHANGELOG', '  1. Write the changelogX', '1. Publish'],
    },
    {
      name: 'the button of its own list kind',
      body: NESTED_LISTS,
      text: 'CHANGELOG',
      operate: async (page: Page): Promise<void> => pressToolbarItem(page, TOOLBAR_SLOT.bulletList),
      outline: ['1. Prepare the build', '  - Update the version', '    - package.json', '    CHANGELOGX', '  - Write the changelog', '1. Publish'],
    },
    {
      name: 'Shift+Tab in a top-level item, which becomes a paragraph',
      body: '\n<ul>\n<li>alpha</li>\n<li>beta</li>\n</ul>\n',
      text: 'alpha',
      operate: async (page: Page): Promise<void> => page.keyboard.press('Shift+Tab'),
      outline: ['alphaX', '- beta'],
    },
    {
      name: 'the button of its own list kind in a top-level item, which becomes a paragraph',
      body: '\n<ul>\n<li>alpha</li>\n<li>beta</li>\n</ul>\n',
      text: 'alpha',
      operate: async (page: Page): Promise<void> => pressToolbarItem(page, TOOLBAR_SLOT.bulletList),
      outline: ['alphaX', '- beta'],
    },
  ];
  for (const given of operationsAtLineEnd) {
    test(`typing goes on at the end of the same line after an operation with the caret at the end of an item: ${given.name}`, async ({ page }) => {
      await openEditor(page, given.body);
      await placeCaretAtText(page, given.text, given.text.length);

      await given.operate(page);
      await page.keyboard.type('X');

      expect(await readOutline(page)).toEqual(given.outline);
    });
  }

  const nestedUnwraps = [
    {
      name: 'the first item',
      text: 'package.json',
      outline: ['1. Prepare the build', '  - Update the version', '    package.json', '    - CHANGELOG', '  - Write the changelog', '1. Publish'],
    },
    {
      name: 'the last item',
      text: 'CHANGELOG',
      outline: ['1. Prepare the build', '  - Update the version', '    - package.json', '    CHANGELOG', '  - Write the changelog', '1. Publish'],
    },
  ];
  for (const given of nestedUnwraps) {
    test(`pressing bulleted list in a nested bulleted item turns it into a paragraph of its parent item and clears the pressed state: ${given.name}`, async ({ page }) => {
      await openEditor(page, NESTED_LISTS);
      await placeCaretAtText(page, given.text, 3);

      await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

      expect([await readOutline(page), await readListPressed(page)]).toEqual([given.outline, ['false', 'false']]);
    });
  }

  const pressedTwice = [
    {
      name: 'the first item of the nested list',
      prepare: async (page: Page): Promise<void> => placeCaretAtText(page, 'package.json', 3),
      outline: NESTED_OUTLINE,
    },
    {
      name: 'an empty item at the end of the nested list',
      prepare: async (page: Page): Promise<void> => {
        await placeCaretAtText(page, 'CHANGELOG', 9);
        await page.keyboard.press('Enter');
      },
      outline: [...NESTED_OUTLINE.slice(0, 4), '    -', ...NESTED_OUTLINE.slice(4)],
    },
  ];
  for (const given of pressedTwice) {
    test(`pressing bulleted list twice in a nested bulleted item puts the marker back: ${given.name}`, async ({ page }) => {
      await openEditor(page, NESTED_LISTS);
      await given.prepare(page);

      await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);
      await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

      expect([await readOutline(page), await readListPressed(page)]).toEqual([given.outline, ['true', 'false']]);
    });
  }

  test('pressing bulleted list twice in an item with a nested list takes its marker off and puts it back, its nested items staying one level up', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await placeCaretAtText(page, 'Update the version', 3);

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);
    const first = [await readOutline(page), await readListPressed(page)];
    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect([first, [await readOutline(page), await readListPressed(page)]]).toEqual([
      [
        ['1. Prepare the build', '  Update the version', '  - package.json', '  - CHANGELOG', '  - Write the changelog', '1. Publish'],
        ['false', 'false'],
      ],
      [
        ['1. Prepare the build', '  - Update the version', '  - package.json', '  - CHANGELOG', '  - Write the changelog', '1. Publish'],
        ['true', 'false'],
      ],
    ]);
  });

  test('pressing numbered list in a top-level item with a nested list turns it into a paragraph, and the nested list moves one level up', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await placeCaretAtText(page, 'Prepare the build', 3);

    await pressToolbarItem(page, TOOLBAR_SLOT.orderedList);

    expect(await readOutline(page))
      .toEqual(['Prepare the build', '- Update the version', '  - package.json', '  - CHANGELOG', '- Write the changelog', '1. Publish']);
  });

  test('selecting all and pressing bulleted list twice turns every list bulleted, then takes every marker off', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await focusEditor(page);
    await selectAll(page);

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);
    const first = [await readOutline(page), await readListPressed(page)];
    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect([first, await readOutline(page)]).toEqual([
      [
        ['- Prepare the build', '  - Update the version', '    - package.json', '    - CHANGELOG', '  - Write the changelog', '- Publish'],
        ['true', 'false'],
      ],
      ['Prepare the build', 'Update the version', 'package.json', 'CHANGELOG', 'Write the changelog', 'Publish'],
    ]);
  });

  const numberedEverywhere = [
    '1. Prepare the build',
    '  1. Update the version',
    '    1. package.json',
    '    1. CHANGELOG',
    '  1. Write the changelog',
    '1. Publish',
  ];

  test('selecting all and pressing numbered list turns every list numbered, even when the outermost one already is', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await focusEditor(page);
    await selectAll(page);

    await pressToolbarItem(page, TOOLBAR_SLOT.orderedList);

    expect([await readOutline(page), await readListPressed(page)]).toEqual([numberedEverywhere, ['false', 'true']]);
  });

  test('pressing numbered list over a range from a third-level item to a top-level item turns the lists of every selected item numbered', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'package.json', offset: 2 }, { text: 'Publish', offset: 3 });

    await pressToolbarItem(page, TOOLBAR_SLOT.orderedList);

    expect(await readOutline(page)).toEqual(numberedEverywhere);
  });

  test('with the caret on the line of an item at each level, only the button of the kind of that item\'s list is pressed', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    const pressed: (string | null)[][] = [];

    for (const text of ['Prepare the build', 'Update the version', 'package.json']) {
      await placeCaretAtText(page, text, 3);
      pressed.push(await readListPressed(page));
    }

    expect(pressed).toEqual([['false', 'true'], ['true', 'false'], ['true', 'false']]);
  });
});

test.describe('clicking on the line of an item with a nested list', () => {
  const clickedDocuments = [
    {
      name: 'one tag per line',
      body: NESTED_LISTS,
      lines: ['Prepare the build', 'Update the version'],
      outline: ['1. Prepare the buildX', '  - Update the versionX', '    - package.json', '    - CHANGELOG', '  - Write the changelog', '1. Publish'],
    },
    {
      name: 'compact',
      body: '\n<ul><li>A<ul><li>B<ul><li>C</li></ul></li></ul></li></ul>\n',
      lines: ['A', 'B'],
      outline: ['- AX', '  - BX', '    - C'],
    },
    {
      name: 'indented',
      body: [
        '\n<ul>',
        '  <li>A',
        '    <ul>',
        '      <li>B',
        '        <ul>',
        '          <li>C</li>',
        '        </ul>',
        '      </li>',
        '    </ul>',
        '  </li>',
        '</ul>\n',
      ].join('\n'),
      lines: ['A', 'B'],
      outline: ['- AX', '  - BX', '    - C'],
    },
  ];
  for (const given of clickedDocuments) {
    for (const gap of [15, 300]) {
      test(`clicking ${gap}px to the right of the text and typing puts the character at the end of the line: ${given.name}`, async ({ page }) => {
        await openEditor(page, given.body);

        for (const line of given.lines) {
          await clickRightOfLine(page, line, gap);
          await page.keyboard.type('X');
        }

        expect(await readOutline(page)).toEqual(given.outline);
      });
    }
  }
});

test.describe('copying and pasting nested lists', () => {
  test('copying an item together with its nested items and pasting it into an empty paragraph puts it in as an item with its nested items', async ({ page }) => {
    await openEditor(page, `${NESTED_LISTS}<p><br></p>\n`);
    await selectBetweenTexts(page, { text: 'Update the version', offset: 0 }, { text: 'CHANGELOG', offset: 9 });
    await pressPrimaryShortcut(page, 'C');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} > p`);

    await pressPrimaryShortcut(page, 'V');

    expect(await readOutline(page))
      .toEqual([...NESTED_OUTLINE, '- Update the version', '  - package.json', '  - CHANGELOG']);
    expect(await readSavedBody(page)).not.toMatch(LINE_LESS_ITEM);
  });

  test('cutting a range over list levels and pasting it back at the same place restores the items', async ({ page }) => {
    await openEditor(page, NESTED_LISTS);
    await selectBetweenTexts(page, { text: 'package.json', offset: 4 }, { text: 'Write the changelog', offset: 3 });
    await pressPrimaryShortcut(page, 'X');
    const cut = await readOutline(page);

    await pressPrimaryShortcut(page, 'V');
    await page.keyboard.type('X');

    expect([cut, await readOutline(page)]).toEqual([
      ['1. Prepare the build', '  - Update the version', '    - packte the changelog', '1. Publish'],
      [...NESTED_OUTLINE.slice(0, 4), '  - WriXte the changelog', '1. Publish'],
    ]);
    expect(await readSavedBody(page)).not.toMatch(LINE_LESS_ITEM);
  });
});

test.describe('inserting a horizontal rule or collapsible section from a list item', () => {
  test('pressing horizontal rule in a middle item of a numbered list splits the list, puts a horizontal rule and paragraph in between, and the tail continues the numbering', async ({ page }) => {
    await openEditor(page, '\n<ol>\n<li>a</li>\n<li>b</li>\n<li>c</li>\n</ol>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li:nth-child(2)`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.horizontalRule);

    expect(await readBodyHtml(page))
      .toBe('\n<ol>\n<li>a</li>\n<li>b</li>\n</ol>\n<hr>\n<p><br></p>\n<ol start="3">\n<li>c</li></ol>\n');
  });

  test('pressing collapsible section in an item splits the list, puts the collapsible section in between, and moves the caret to the title', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li><li>b</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.details);

    expect([await readBodyHtml(page), await isCaretInside(page, `${EDITOR_ROOT} summary`)]).toEqual([
      '\n<ul><li>a</li></ul>\n<details open="">\n<summary><br></summary>\n<p><br></p>\n</details>\n<ul><li>b</li></ul>\n',
      true,
    ]);
  });

  test('inserting a horizontal rule from an empty item removes that item, and it is not counted in the numbering', async ({ page }) => {
    await openEditor(page, '\n<ol><li>a</li><li><br></li><li>c</li></ol>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} li:nth-child(2)`);

    await pressToolbarItem(page, TOOLBAR_SLOT.horizontalRule);

    expect(await readBodyHtml(page))
      .toBe('\n<ol><li>a</li></ol>\n<hr>\n<p><br></p>\n<ol start="2"><li>c</li></ol>\n');
  });

  test('inserting a collapsible section from a list whose only item is empty leaves no list behind', async ({ page }) => {
    await openEditor(page, '\n<p>x</p>\n<ul><li><br></li></ul>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} li`);

    await pressToolbarItem(page, TOOLBAR_SLOT.details);

    expect(await readBodyHtml(page)).toBe(
      '\n<p>x</p>\n<details open="">\n<summary><br></summary>\n<p><br></p>\n</details>\n<p><br></p>\n',
    );
  });

  test('inserting a horizontal rule from an item whose line is a paragraph splits the list instead of going inside the item', async ({ page }) => {
    await openEditor(page, '\n<ul><li><p>a</p></li><li><p>b</p></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.horizontalRule);

    expect(await readBodyHtml(page))
      .toBe('\n<ul><li><p>a</p></li></ul>\n<hr>\n<p><br></p>\n<ul><li><p>b</p></li></ul>\n');
  });

  test('inserting a horizontal rule from a paragraph inside an item that is not its line goes inside the item without splitting the list', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<p>b</p></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.horizontalRule);

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a<p>b</p>\n<hr>\n<p><br></p></li></ul>\n');
  });

  test('inserting a horizontal rule from a nested item splits only the nested list and puts the horizontal rule inside the parent item', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<ul><li>b</li><li>c</li></ul></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li li`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.horizontalRule);

    expect(await readBodyHtml(page))
      .toBe('\n<ul><li>a<ul><li>b</li></ul>\n<hr>\n<p><br></p>\n<ul><li>c</li></ul></li></ul>\n');
  });
});

test.describe('following the pressed state', () => {
  test('moving the caret into a bulleted list item presses only bulleted list, and into a numbered list item presses only numbered list', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li></ul>\n<ol><li>b</li></ol>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} ul > li`, 1);
    await settleFollow(page);
    const inBullet = [await readPressed(page, TOOLBAR_SLOT.bulletList), await readPressed(page, TOOLBAR_SLOT.orderedList)];

    await placeCaret(page, { selector: `${EDITOR_ROOT} ol > li`, childIndex: 0, offset: 1 });
    await settleFollow(page);

    expect([inBullet, [await readPressed(page, TOOLBAR_SLOT.bulletList), await readPressed(page, TOOLBAR_SLOT.orderedList)]])
      .toEqual([['true', 'false'], ['false', 'true']]);
  });

  test('moving the caret into a paragraph and into a cell inside an item leaves neither pressed', async ({ page }) => {
    await openEditor(page, '\n<p>p</p>\n<ul><li>a<table><tbody><tr><td>c</td></tr></tbody></table></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 1);
    await settleFollow(page);
    const inParagraph = [
      await readPressed(page, TOOLBAR_SLOT.bulletList),
      await readPressed(page, TOOLBAR_SLOT.orderedList),
    ];

    await placeCaret(page, { selector: `${EDITOR_ROOT} td`, childIndex: 0, offset: 1 });
    await settleFollow(page);

    expect([inParagraph, [await readPressed(page, TOOLBAR_SLOT.bulletList), await readPressed(page, TOOLBAR_SLOT.orderedList)]])
      .toEqual([['false', 'false'], ['false', 'false']]);
  });

  test('turning an item back into a paragraph with Shift+Tab clears the pressed state', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 1);
    await settleFollow(page);
    const before = await readPressed(page, TOOLBAR_SLOT.bulletList);

    await page.keyboard.press('Shift+Tab');
    await settleFollow(page);

    expect([before, await readPressed(page, TOOLBAR_SLOT.bulletList)]).toEqual(['true', 'false']);
  });
});

test.describe('markdown-style autoformat', () => {
  test('typing "- " at the start of a paragraph removes the marker and turns it into a bulleted list item', async ({ page }) => {
    await openEditor(page, '\n<p>abcd</p>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 0);

    await page.keyboard.type('- ');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>abcd</li></ul>\n');
  });

  test('typing "* " and "1. " at the start of paragraphs turns them into a bulleted list item and a numbered list item respectively', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n<p>cd</p>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 0);
    await page.keyboard.type('* ');

    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 0 });
    await page.keyboard.type('1. ');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>ab</li></ul>\n<ol><li>cd</li></ol>\n');
  });

  test('typing "- " at the start of the second line of a blockquote turns that line into a bulleted list item inside the blockquote', async ({ page }) => {
    await openEditor(page, '\n<blockquote>ab<br>cd<br>ef</blockquote>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} blockquote`, childIndex: 2, offset: 0 });

    await page.keyboard.type('- ');

    expect(await readBodyHtml(page)).toBe('\n<blockquote><p>ab</p>\n<ul><li>cd</li></ul>\n<p>ef</p></blockquote>\n');
  });

  test('typing "- " in an item\'s own content or in the paragraph of an item whose line is a paragraph leaves it as plain text', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a</li><li><p>b</p></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li`, 0);
    await page.keyboard.type('- ');

    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 0 });
    await page.keyboard.type('- ');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>- a</li><li><p>- b</p></li></ul>\n');
  });

  test('typing "- " in a paragraph inside an item that is not its line creates a nested list at that position', async ({ page }) => {
    await openEditor(page, '\n<ul><li>a<p>b</p></li></ul>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} p`, 0);

    await page.keyboard.type('- ');

    expect(await readBodyHtml(page)).toBe('\n<ul><li>a<ul><li>b</li></ul></li></ul>\n');
  });
});

test.describe('lists in the body of a collapsible section', () => {
  test('pressing bulleted list in a paragraph in the body of a collapsible section creates a list in the body', async ({ page }) => {
    await openEditor(page, '\n<details open="">\n<summary>t</summary>\n<p>b</p>\n</details>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} details > p`, 1);

    await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

    expect(await readBodyHtml(page)).toBe('\n<details open="">\n<summary>t</summary>\n<ul><li>b</li></ul>\n</details>\n');
  });

  test('pressing Tab in the second item of a list in the body of a collapsible section nests it', async ({ page }) => {
    await openEditor(page, '\n<details open="">\n<summary>t</summary>\n<ul><li>a</li><li>b</li></ul>\n</details>\n');
    await placeCaretInText(page, `${EDITOR_ROOT} li:nth-child(2)`, 1);

    await page.keyboard.press('Tab');

    expect(await readBodyHtml(page))
      .toBe('\n<details open="">\n<summary>t</summary>\n<ul><li>a\n<ul><li>b</li></ul></li></ul>\n</details>\n');
  });

  test('pressing Enter in an empty item in the body of a collapsible section turns it into a paragraph in the body', async ({ page }) => {
    await openEditor(page, '\n<details open="">\n<summary>t</summary>\n<ul><li><br></li></ul>\n</details>\n');
    await placeCaretAtElementStart(page, `${EDITOR_ROOT} li`);

    await page.keyboard.press('Enter');

    expect(await readBodyHtml(page)).toBe('\n<details open="">\n<summary>t</summary>\n<p><br></p>\n</details>\n');
  });
});
