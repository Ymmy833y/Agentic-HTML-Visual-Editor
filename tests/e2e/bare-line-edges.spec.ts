import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { DOCUMENT_APPLY_KIND, HOST_TO_VIEW_MESSAGE_TYPE, VIEW_TO_HOST_MESSAGE_TYPE } from '../../common/index';
import type { EditTransaction } from '../../common/index';
import { ACTION_DIALOG_ELEMENT_ID } from '../../webview/ui/action-dialog';
import { ALERT_MESSAGE_KEY } from '../../webview/ui/alert-items';
import { BLOCK_KIND_MESSAGE_KEY, BLOCK_TYPE_MENU_CLASS } from '../../webview/ui/block-type-menu';
import { OVERLAY_ELEMENT_ID } from '../../webview/ui/overlay-presenter';
import { TOOLBAR_ELEMENT_ID } from '../../webview/ui/toolbar';
import { TOOLBAR_SLOT } from '../../webview/ui/toolbar-slots';
import type { ToolbarSlot } from '../../webview/ui/toolbar-slots';
import { EDITOR_ROOT, focusEditor, openEditor, paste, placeCaret, tripleClickLine } from './helpers/editing';
import { getOutboundMessages, sendToWebview } from './helpers/page';

// A line of text directly in the body, with a paragraph on each side.
const BODY = '<p>ab</p>cd<p>ef</p>';
// An image given a size, so the layout does not change even if it fails to load.
const IMAGE = '<img src="sample.png" alt="s" width="16" height="16">';
const IMAGE_BODY = `<p>ab</p>${IMAGE}<p>ef</p>`;
const TEXT_AND_IMAGE_BODY = `<p>ab</p>cd${IMAGE}<p>ef</p>`;

const LINK_URL = 'https://example.test/';
const LINK = `<a href="${LINK_URL}">${LINK_URL}</a>`;
const INSERTED_IMAGE = '<img src="other.png">';
// The sample source the insert dialog of a diagram starts with, as written in HTML.
const DIAGRAM = '<pre class="mermaid">graph TD\n  A --&gt; B</pre>';

const TOOLBAR = `#${TOOLBAR_ELEMENT_ID}`;
const DIALOG = `#${ACTION_DIALOG_ELEMENT_ID}`;
const HEADING_ITEM = `.${BLOCK_TYPE_MENU_CLASS} button[aria-label="${BLOCK_KIND_MESSAGE_KEY.heading2}"]`;
const NOTE_ALERT_ITEM = `.${BLOCK_TYPE_MENU_CLASS} button[aria-label="${ALERT_MESSAGE_KEY.note}"]`;

// The items that insert a block after the line with one press, and what each puts there.
const INSERT_ITEMS = [
  { name: 'a horizontal rule', slot: TOOLBAR_SLOT.horizontalRule, inserted: '\n<hr>\n<p><br></p>' },
  {
    name: 'a details section',
    slot: TOOLBAR_SLOT.details,
    inserted: '\n<details open="">\n<summary><br></summary>\n<p><br></p>\n</details>',
  },
];

// The whole document is two lines, and the body is on the second one.
const BODY_LINE = { start: 1, count: 1 };

// Permissions are granted so paste can be verified through the real clipboard.
test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

/**
 * Moves the caret from the first paragraph to an edge of the line below it, with the keys a person uses.
 *
 * @param page The target page.
 * @param key `Home` for the start of the line, `End` for its end.
 */
async function placeCaretAtLineEdge(page: Page, key: string): Promise<void> {
  await focusEditor(page);
  await placeCaret(page, { selector: `${EDITOR_ROOT} > p`, childIndex: 0, offset: 0 });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press(key);
}

/**
 * Selects the whole line below the first paragraph, with the keys a person uses.
 *
 * @param page The target page.
 */
async function selectLine(page: Page): Promise<void> {
  await placeCaretAtLineEdge(page, 'Home');
  await page.keyboard.press('Shift+End');
}

/**
 * Selects from the end of the line below the first paragraph past the first letter of the paragraph after it, with the
 * keys a person uses.
 *
 * @param page The target page.
 */
async function selectIntoNextParagraph(page: Page): Promise<void> {
  await placeCaretAtLineEdge(page, 'End');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
}

/**
 * Takes the view through a save, as the host drives it, and waits until input is accepted again.
 *
 * @param page The target page.
 */
async function save(page: Page): Promise<void> {
  await sendToWebview(page, { type: HOST_TO_VIEW_MESSAGE_TYPE.requestBodyOutput, requestId: 'save' });
  await sendToWebview(page, { type: HOST_TO_VIEW_MESSAGE_TYPE.saveCommitted });
  await expect(page.locator(`#${OVERLAY_ELEMENT_ID}`)).toHaveCount(0);
}

/**
 * Undoes the last edit, as the host drives it, and waits until input is accepted again.
 *
 * @param page The target page.
 */
async function undo(page: Page): Promise<void> {
  await sendToWebview(page, { type: HOST_TO_VIEW_MESSAGE_TYPE.requestEditTransactionFlush, requestId: 'flush' });
  await expect.poll(() => readSentTypes(page)).toContain(VIEW_TO_HOST_MESSAGE_TYPE.editTransactionFlushResult);
  const transaction = (await readTransactions(page)).at(-1);
  await sendToWebview(page, {
    type: HOST_TO_VIEW_MESSAGE_TYPE.replaceDocument,
    requestId: 'undo',
    kind: DOCUMENT_APPLY_KIND.editHistory,
    text: transaction?.before.text,
    targetText: transaction?.before.text,
    targetSelection: transaction?.before.selection,
    editRange: BODY_LINE,
  });
  await expect.poll(() => readSentTypes(page)).toContain(VIEW_TO_HOST_MESSAGE_TYPE.documentReplaced);
  await sendToWebview(page, { type: HOST_TO_VIEW_MESSAGE_TYPE.saveReleased, resendUnsavedContent: false });
  await expect(page.locator(`#${OVERLAY_ELEMENT_ID}`)).toHaveCount(0);
}

/**
 * Reads the types of the messages sent to the host, in the order they were sent.
 *
 * @param page The target page.
 * @returns The message types.
 */
async function readSentTypes(page: Page): Promise<string[]> {
  const messages = await getOutboundMessages(page);
  return messages.map((message) => String(Reflect.get(Object(message), 'type')));
}

/**
 * Reads the edit transactions sent to the host, in the order they were sent.
 *
 * @param page The target page.
 * @returns The edit transactions.
 */
async function readTransactions(page: Page): Promise<EditTransaction[]> {
  const messages = await getOutboundMessages(page);
  return messages.flatMap((message) => (
    typeof message === 'object'
      && message !== null
      && 'type' in message
      && message.type === VIEW_TO_HOST_MESSAGE_TYPE.editTransaction
      && 'transaction' in message
      // Already narrowed by type and shape; messages of this type carry only an edit transaction.
      ? [message.transaction as EditTransaction]
      : []
  ));
}

/**
 * Presses a toolbar item with the mouse.
 *
 * @param page The target page.
 * @param slot The slot of the item.
 */
async function pressToolbarItem(page: Page, slot: ToolbarSlot): Promise<void> {
  await page.locator(`${TOOLBAR} [data-slot="${slot}"] > button`).click();
}

/**
 * Turns the line of the caret into a heading from the block type menu.
 *
 * @param page The target page.
 */
async function chooseHeading(page: Page): Promise<void> {
  await pressToolbarItem(page, TOOLBAR_SLOT.blockType);
  await page.locator(HEADING_ITEM).click();
}

/**
 * Turns the line of the caret into a note alert from the block type menu.
 *
 * @param page The target page.
 */
async function chooseNoteAlert(page: Page): Promise<void> {
  await pressToolbarItem(page, TOOLBAR_SLOT.blockType);
  await page.locator(NOTE_ALERT_ITEM).click();
}

/**
 * Inserts an image from the image dialog.
 *
 * @param page The target page.
 */
async function insertImage(page: Page): Promise<void> {
  await pressToolbarItem(page, TOOLBAR_SLOT.image);
  await page.getByLabel('imageDialog.source', { exact: true }).fill('other.png');
  await page.keyboard.press('Enter');
  await expect(page.locator(DIALOG)).toHaveCount(0);
}

/**
 * Inserts a link from the link dialog.
 *
 * @param page The target page.
 */
async function insertLink(page: Page): Promise<void> {
  await pressToolbarItem(page, TOOLBAR_SLOT.link);
  await page.locator(`${DIALOG} input`).fill(LINK_URL);
  await page.keyboard.press('Enter');
  await expect(page.locator(DIALOG)).toHaveCount(0);
}

/**
 * Inserts a table of one cell from the table picker.
 *
 * @param page The target page.
 */
async function insertTable(page: Page): Promise<void> {
  await pressToolbarItem(page, TOOLBAR_SLOT.table);
  await page.locator(`${TOOLBAR} [role="grid"] [role="gridcell"] >> nth=0`).click();
}

/**
 * Reads the body as it would be written to the file.
 *
 * @param page The target page.
 * @returns The body output.
 */
async function readBodyOutput(page: Page): Promise<string | undefined> {
  return page.evaluate(() => window.__serializationProbe?.()?.body);
}

/**
 * Reads the names of the blocks in the body.
 *
 * @param page The target page.
 * @returns The element names, in document order.
 */
async function readBlockNames(page: Page): Promise<string[]> {
  return page.locator(`${EDITOR_ROOT} > *`).evaluateAll((elements) => elements.map((element) => element.localName));
}

test.describe('the edges of a bare line after a save', () => {
  for (const { place, key, expected } of [
    { place: 'start', key: 'Home', expected: '<p>ab</p>\n\n<p><br></p>\n<p>xcd</p><p>ef</p>' },
    { place: 'end', key: 'End', expected: '<p>ab</p>\n<p>cd</p>\n<p>x</p><p>ef</p>' },
  ]) {
    test(`Enter at the ${place} of the line splits it there`, async ({ page }) => {
      await openEditor(page, BODY);
      await placeCaretAtLineEdge(page, key);
      await save(page);

      await page.keyboard.press('Enter');
      await page.keyboard.type('x');

      expect(await readBodyOutput(page)).toBe(expected);
    });
  }

  test('Enter at the end of a line that a line break ends splits it there', async ({ page }) => {
    await openEditor(page, '<p>ab</p>cd<br>gh<p>ef</p>');
    await placeCaretAtLineEdge(page, 'End');
    await save(page);

    await page.keyboard.press('Enter');
    await page.keyboard.type('x');

    expect(await readBodyOutput(page)).toBe('<p>ab</p>\n<p>cd</p>\n<p>x<br>gh</p><p>ef</p>');
  });

  for (const { place, key, expected } of [
    { place: 'start', key: 'Home', expected: '<p>ab</p>\n<p>xcd</p><p>ef</p>' },
    { place: 'end', key: 'End', expected: '<p>ab</p>\n<p>cdx</p><p>ef</p>' },
  ]) {
    test(`text pasted at the ${place} of the line goes into the line there`, async ({ page }) => {
      await openEditor(page, BODY);
      await placeCaretAtLineEdge(page, key);
      await save(page);

      await paste(page, { 'text/plain': 'x' });

      await expect.poll(() => readBodyOutput(page)).toBe(expected);
    });
  }

  for (const { place, key } of [{ place: 'start', key: 'Home' }, { place: 'end', key: 'End' }]) {
    test(`choosing a heading at the ${place} of the line turns the line into the heading`, async ({ page }) => {
      await openEditor(page, BODY);
      await placeCaretAtLineEdge(page, key);
      await save(page);

      await chooseHeading(page);

      expect(await readBodyOutput(page)).toBe('<p>ab</p>\n<h2>cd</h2><p>ef</p>');
    });

    test(`pressing bulleted list at the ${place} of the line turns the line into an item`, async ({ page }) => {
      await openEditor(page, BODY);
      await placeCaretAtLineEdge(page, key);
      await save(page);

      await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

      expect(await readBodyOutput(page)).toBe('<p>ab</p>\n<ul><li>cd</li></ul><p>ef</p>');
    });

    test(`choosing the note alert at the ${place} of the line turns the line into the alert`, async ({ page }) => {
      await openEditor(page, BODY);
      await placeCaretAtLineEdge(page, key);
      await save(page);

      await chooseNoteAlert(page);

      expect(await readBodyOutput(page)).toBe('<p>ab</p>\n<blockquote data-alert="note">cd</blockquote><p>ef</p>');
    });

    test(`pressing code block at the ${place} of the line turns the line into a code block`, async ({ page }) => {
      await openEditor(page, BODY);
      await placeCaretAtLineEdge(page, key);
      await save(page);

      await pressToolbarItem(page, TOOLBAR_SLOT.codeBlock);

      expect(await readBodyOutput(page)).toBe('<p>ab</p>\n<pre><code>cd</code></pre><p>ef</p>');
    });

    for (const { name, slot, inserted } of INSERT_ITEMS) {
      test(`${name} inserted at the ${place} of the line goes right after the line`, async ({ page }) => {
        await openEditor(page, BODY);
        await placeCaretAtLineEdge(page, key);
        await save(page);

        await pressToolbarItem(page, slot);

        expect(await readBodyOutput(page)).toBe(`<p>ab</p>\n<p>cd</p>${inserted}<p>ef</p>`);
      });
    }

    test(`a diagram inserted at the ${place} of the line goes right after the line`, async ({ page }) => {
      await openEditor(page, BODY);
      await placeCaretAtLineEdge(page, key);
      await save(page);

      await pressToolbarItem(page, TOOLBAR_SLOT.diagram);
      await page.getByRole('button', { name: 'diagramDialog.insert' }).click();

      await expect(page.locator(DIALOG)).toHaveCount(0);
      expect(await readBodyOutput(page)).toBe(`<p>ab</p>\n<p>cd</p>\n${DIAGRAM}<p>ef</p>`);
    });

    test(`a table inserted at the ${place} of the line goes right after the line`, async ({ page }) => {
      await openEditor(page, BODY);
      await placeCaretAtLineEdge(page, key);
      await save(page);

      await insertTable(page);

      expect([await readBlockNames(page), await page.locator(`${EDITOR_ROOT} > p`).allTextContents()])
        .toEqual([['p', 'p', 'table', 'p'], ['ab', 'cd', 'ef']]);
    });
  }
});

test.describe('images and links at the edges of a bare line', () => {
  for (const { when, prepare } of [
    { when: 'before a save', prepare: async (): Promise<void> => Promise.resolve() },
    { when: 'after a save', prepare: save },
  ]) {
    for (const { place, key, expected } of [
      { place: 'start', key: 'Home', expected: (inserted: string) => `<p>ab</p>\n<p>${inserted}cd</p><p>ef</p>` },
      { place: 'end', key: 'End', expected: (inserted: string) => `<p>ab</p>\n<p>cd${inserted}</p><p>ef</p>` },
    ]) {
      test(`an image inserted at the ${place} of the line ${when} goes in at the caret`, async ({ page }) => {
        await openEditor(page, BODY);
        await placeCaretAtLineEdge(page, key);
        await prepare(page);

        await insertImage(page);

        expect(await readBodyOutput(page)).toBe(expected(INSERTED_IMAGE));
      });

      test(`a link inserted at the ${place} of the line ${when} goes in at the caret`, async ({ page }) => {
        await openEditor(page, BODY);
        await placeCaretAtLineEdge(page, key);
        await prepare(page);

        await insertLink(page);

        expect(await readBodyOutput(page)).toBe(expected(LINK));
      });
    }
  }
});

test.describe('the edges of a bare line after undo and from the keyboard', () => {
  test('choosing a heading at the end of the line after undoing the text typed there turns the line into the heading', async ({ page }) => {
    await openEditor(page, BODY);
    await placeCaretAtLineEdge(page, 'End');
    await page.keyboard.type('x');
    await undo(page);

    await chooseHeading(page);

    expect(await readBodyOutput(page)).toBe('<p>ab</p>\n<h2>cd</h2><p>ef</p>');
  });

  test('running bulleted list with Enter on the toolbar turns the line whose end holds the caret into an item', async ({ page }) => {
    await openEditor(page, BODY);
    await placeCaretAtLineEdge(page, 'End');
    await page.keyboard.press('Alt+F10');

    await page.locator(`${TOOLBAR} [data-slot="${TOOLBAR_SLOT.bulletList}"] > button`).press('Enter');

    expect(await readBodyOutput(page)).toBe('<p>ab</p>\n<ul><li>cd</li></ul><p>ef</p>');
  });
});

test.describe('a whole bare line selected', () => {
  test('Delete after a save empties the line', async ({ page }) => {
    await openEditor(page, BODY);
    await selectLine(page);
    await save(page);

    await page.keyboard.press('Delete');

    expect(await readBodyOutput(page)).toBe('<p>ab</p>\n<p><br></p><p>ef</p>');
  });

  test('a comment can be added to the line after a save', async ({ page }) => {
    await openEditor(page, BODY);
    await selectLine(page);
    await save(page);

    await pressToolbarItem(page, TOOLBAR_SLOT.comment);

    await expect(page.locator(`${EDITOR_ROOT} > p > comment`)).toHaveText(['cd']);
  });

  test('Delete after triple-clicking the line removes that line only', async ({ page }) => {
    await openEditor(page, BODY);
    await tripleClickLine(page, 'cd');

    await page.keyboard.press('Delete');

    expect(await readBodyOutput(page)).toBe('<p>ab</p><p>ef</p>');
  });
});

test.describe('a selection from the end of a bare line into the next paragraph', () => {
  test('choosing a heading after a save turns both lines into headings', async ({ page }) => {
    await openEditor(page, BODY);
    await selectIntoNextParagraph(page);
    await save(page);

    await chooseHeading(page);

    expect(await readBodyOutput(page)).toBe('<p>ab</p>\n<h2>cd</h2><h2>ef</h2>');
  });

  test('a horizontal rule inserted after a save goes right after the bare line', async ({ page }) => {
    await openEditor(page, BODY);
    await selectIntoNextParagraph(page);
    await save(page);

    await pressToolbarItem(page, TOOLBAR_SLOT.horizontalRule);

    expect(await readBodyOutput(page)).toBe('<p>ab</p>\n<p>cd</p>\n<hr>\n<p><br></p><p>ef</p>');
  });
});

test.describe('next to an image on a bare line', () => {
  for (const { place, key, expected } of [
    { place: 'before', key: 'Home', expected: `<p>ab</p>\n\n<p><br></p>\n<p>x${IMAGE}</p><p>ef</p>` },
    { place: 'after', key: 'End', expected: `<p>ab</p>\n<p>${IMAGE}</p>\n<p>x</p><p>ef</p>` },
  ]) {
    test(`Enter right ${place} the image splits the line there`, async ({ page }) => {
      await openEditor(page, IMAGE_BODY);
      await placeCaretAtLineEdge(page, key);

      await page.keyboard.press('Enter');
      await page.keyboard.type('x');

      expect(await readBodyOutput(page)).toBe(expected);
    });
  }

  for (const { place, key, expected } of [
    { place: 'before', key: 'Home', expected: `<p>ab</p>\n<p>x${IMAGE}</p><p>ef</p>` },
    { place: 'after', key: 'End', expected: `<p>ab</p>\n<p>${IMAGE}x</p><p>ef</p>` },
  ]) {
    test(`text pasted right ${place} the image goes into the line there`, async ({ page }) => {
      await openEditor(page, IMAGE_BODY);
      await placeCaretAtLineEdge(page, key);

      await paste(page, { 'text/plain': 'x' });

      await expect.poll(() => readBodyOutput(page)).toBe(expected);
    });
  }

  for (const { place, key } of [{ place: 'before', key: 'Home' }, { place: 'after', key: 'End' }]) {
    test(`choosing a heading right ${place} the image turns the line into the heading`, async ({ page }) => {
      await openEditor(page, IMAGE_BODY);
      await placeCaretAtLineEdge(page, key);

      await chooseHeading(page);

      expect(await readBodyOutput(page)).toBe(`<p>ab</p>\n<h2>${IMAGE}</h2><p>ef</p>`);
    });

    test(`pressing bulleted list right ${place} the image turns the line into an item`, async ({ page }) => {
      await openEditor(page, IMAGE_BODY);
      await placeCaretAtLineEdge(page, key);

      await pressToolbarItem(page, TOOLBAR_SLOT.bulletList);

      expect(await readBodyOutput(page)).toBe(`<p>ab</p>\n<ul><li>${IMAGE}</li></ul><p>ef</p>`);
    });

    test(`choosing the note alert right ${place} the image turns the line into the alert`, async ({ page }) => {
      await openEditor(page, IMAGE_BODY);
      await placeCaretAtLineEdge(page, key);

      await chooseNoteAlert(page);

      expect(await readBodyOutput(page)).toBe(`<p>ab</p>\n<blockquote data-alert="note">${IMAGE}</blockquote><p>ef</p>`);
    });

    for (const { name, slot, inserted } of INSERT_ITEMS) {
      test(`${name} inserted right ${place} the image goes right after the line`, async ({ page }) => {
        await openEditor(page, IMAGE_BODY);
        await placeCaretAtLineEdge(page, key);

        await pressToolbarItem(page, slot);

        expect(await readBodyOutput(page)).toBe(`<p>ab</p>\n<p>${IMAGE}</p>${inserted}<p>ef</p>`);
      });
    }

    test(`a table inserted right ${place} the image goes right after the line`, async ({ page }) => {
      await openEditor(page, IMAGE_BODY);
      await placeCaretAtLineEdge(page, key);

      await insertTable(page);

      expect([await readBlockNames(page), await page.locator(`${EDITOR_ROOT} > p > img`).count()])
        .toEqual([['p', 'p', 'table', 'p'], 1]);
    });
  }

  test('Enter after an image that ends a line of text splits the line there', async ({ page }) => {
    await openEditor(page, TEXT_AND_IMAGE_BODY);
    await placeCaretAtLineEdge(page, 'End');

    await page.keyboard.press('Enter');
    await page.keyboard.type('x');

    expect(await readBodyOutput(page)).toBe(`<p>ab</p>\n<p>cd${IMAGE}</p>\n<p>x</p><p>ef</p>`);
  });

  test('choosing a heading after an image that ends a line of text turns the whole line into the heading', async ({ page }) => {
    await openEditor(page, TEXT_AND_IMAGE_BODY);
    await placeCaretAtLineEdge(page, 'End');

    await chooseHeading(page);

    expect(await readBodyOutput(page)).toBe(`<p>ab</p>\n<h2>cd${IMAGE}</h2><p>ef</p>`);
  });
});
