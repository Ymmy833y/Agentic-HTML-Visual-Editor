import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import {
  DOCUMENT_APPLY_KIND,
  HISTORY_DIRECTION,
  HOST_TO_VIEW_MESSAGE_TYPE,
  VIEW_TO_HOST_MESSAGE_TYPE,
  findRecordedEditRange,
} from '../../common/index';
import type { EditTransaction } from '../../common/index';
import { ACTION_DIALOG_ELEMENT_ID } from '../../webview/ui/action-dialog';
import { COMMENT_POPUP_ELEMENT_ID } from '../../webview/ui/comment-popup';
import { OVERLAY_ELEMENT_ID } from '../../webview/ui/overlay-presenter';
import { TOOLBAR_ELEMENT_ID } from '../../webview/ui/toolbar';
import { TOOLBAR_SLOT } from '../../webview/ui/toolbar-slots';
import type { ToolbarSlot } from '../../webview/ui/toolbar-slots';
import { EDITOR_ROOT, focusEditor, openEditor, placeCaret, readBodyHtml } from './helpers/editing';
import type { CaretPosition } from './helpers/editing';
import { getOutboundMessages, sendToWebview } from './helpers/page';

const DIALOG = `#${ACTION_DIALOG_ELEMENT_ID}`;
const OVERLAY = `#${OVERLAY_ELEMENT_ID}`;
// No message catalog is embedded, so messages appear as their keys.
const REPLY_FIELD_LABEL = 'commentThread.replyField';
const REPLY_FIELD = `#${COMMENT_POPUP_ELEMENT_ID} [role="textbox"][aria-label="${REPLY_FIELD_LABEL}"]`;

// An entry that holds a list. The list is the content of the template, which does not belong to its child nodes.
const BLOCK_ENTRY = '<comment-body contenteditable="false"><template>\n<ul><li>one</li></ul>\n</template></comment-body>';
// An entry of paragraphs, whose lines are lines of the document too.
const LINE_ENTRY = '<comment-body contenteditable="false">one\ntwo</comment-body>';
const REPLY = '<comment-reply contenteditable="false">three</comment-reply>';
// Replies in the same two forms. The last line of a thread that ends in one of them starts inside the reply.
const BLOCK_REPLY = '<comment-reply contenteditable="false"><template>\n<ul><li>two</li></ul>\n</template></comment-reply>';
const LINE_REPLY = '<comment-reply contenteditable="false">four\nfive</comment-reply>';
// Entries of one line each. A line that holds one starts right before the entry, not inside it.
const SHORT_ENTRY = '<comment-body contenteditable="false">one</comment-body>';
const SHORT_REPLY = '<comment-reply contenteditable="false">two</comment-reply>';

const LINK_URL = 'https://example.test/';

// Between the c and the d after the comment that `commentBody` builds.
const CARET_AFTER_COMMENT: CaretPosition = { selector: `${EDITOR_ROOT} p + p`, childIndex: 1, offset: 1 };

/** A snapshot of the selection after document replacement. */
interface SelectionSnapshot {
  /** The start boundary: text content for text, or the element name and offset for an element. */
  readonly start: string;
  /** Text from the start of the editor root to the start of the selection. */
  readonly prefix: string;
  /** The selected text. */
  readonly selected: string;
}

/**
 * Builds complete document text.
 *
 * @param body The body HTML.
 * @param language The language declaration. Omit it to create a document without one.
 * @returns The complete document text.
 */
function documentText(body: string, language?: string): string {
  const openingTag = language === undefined ? '<html>' : `<html lang="${language}">`;
  return `<!DOCTYPE html>\n${openingTag}<body>${body}</body></html>`;
}

/**
 * Replaces the document while preserving the selection.
 *
 * @param page The target page.
 * @param text The complete text of the new document.
 * @returns `true` if the document was replaced.
 */
async function replaceDocument(page: Page, text: string): Promise<boolean> {
  return page.evaluate(
    (argument) => window.__documentReplacementProbe?.(argument) ?? false,
    text,
  );
}

/**
 * Reads the current selection.
 *
 * @param page The target page.
 * @returns A snapshot of the selection.
 */
async function readSelection(page: Page): Promise<SelectionSnapshot> {
  return page.evaluate((rootSelector) => {
    const root = document.querySelector(rootSelector);
    const range = window.getSelection()?.getRangeAt(0);
    if (root === null || range === undefined) {
      throw new Error('The editor root or selection is missing');
    }

    const container = range.startContainer;
    const name = container instanceof Text
      ? `#text(${container.data})`
      : (container instanceof Element ? container.localName : 'unknown');

    const before = document.createRange();
    before.setStart(root, 0);
    before.setEnd(container, range.startOffset);
    return {
      start: `${name}:${range.startOffset}`,
      prefix: before.toString(),
      selected: range.toString(),
    };
  }, EDITOR_ROOT);
}

/**
 * Builds a body of two paragraphs, the second of which has a comment followed by text.
 *
 * @param entries The entries of the comment.
 * @param rest The text after the comment.
 * @returns The body HTML.
 */
function commentBody(entries: string, rest = 'cd'): string {
  return `\n<p>first</p>\n<p><comment id="c-1">ab${entries}</comment>${rest}</p>\n`;
}

/**
 * Opens a document whose comment has a block entry, and places the caret in the text after the comment.
 *
 * @param page The target page.
 */
async function openWithBlockEntry(page: Page): Promise<void> {
  await openEditor(page, commentBody(BLOCK_ENTRY));
  await focusEditor(page);
  await placeCaret(page, CARET_AFTER_COMMENT);
}

/**
 * Takes the view through a save, as the host drives it, and waits until input is accepted again.
 *
 * @param page The target page.
 */
async function save(page: Page): Promise<void> {
  await sendToWebview(page, { type: HOST_TO_VIEW_MESSAGE_TYPE.requestBodyOutput, requestId: 'save' });
  await sendToWebview(page, { type: HOST_TO_VIEW_MESSAGE_TYPE.saveCommitted });
  await expect(page.locator(OVERLAY)).toHaveCount(0);
}

/**
 * Undoes the only edit made so far, as the host drives it, and waits until input is accepted again.
 *
 * @param page The target page.
 */
async function undo(page: Page): Promise<void> {
  await sendToWebview(page, { type: HOST_TO_VIEW_MESSAGE_TYPE.requestEditTransactionFlush, requestId: 'flush' });
  await expect.poll(() => readMessages(page, VIEW_TO_HOST_MESSAGE_TYPE.editTransactionFlushResult)).toHaveLength(1);
  const [message] = await readMessages(page, VIEW_TO_HOST_MESSAGE_TYPE.editTransaction);
  // Messages of this type carry only an edit transaction.
  const { before, after } = message.transaction as EditTransaction;
  await sendToWebview(page, {
    type: HOST_TO_VIEW_MESSAGE_TYPE.replaceDocument,
    requestId: 'undo',
    kind: DOCUMENT_APPLY_KIND.editHistory,
    text: before.text,
    targetText: before.text,
    targetSelection: before.selection,
    editRange: findRecordedEditRange(before.text, after.text, HISTORY_DIRECTION.undo),
  });
  await expect.poll(() => readMessages(page, VIEW_TO_HOST_MESSAGE_TYPE.documentReplaced)).toHaveLength(1);
  await sendToWebview(page, { type: HOST_TO_VIEW_MESSAGE_TYPE.saveReleased, resendUnsavedContent: false });
  await expect(page.locator(OVERLAY)).toHaveCount(0);
}

/**
 * Reads the messages of one type sent to the host, in the order they were sent.
 *
 * @param page The target page.
 * @param type The message type.
 * @returns The messages.
 */
async function readMessages(page: Page, type: string): Promise<Record<string, unknown>[]> {
  const messages = await getOutboundMessages(page);
  return messages.filter((message): message is Record<string, unknown> => (
    typeof message === 'object' && message !== null && 'type' in message && message.type === type
  ));
}

/**
 * Builds the selector of a toolbar button.
 *
 * @param slot The slot of the item.
 * @returns The selector.
 */
function toolbarButton(slot: ToolbarSlot): string {
  return `#${TOOLBAR_ELEMENT_ID} [data-slot="${slot}"] > button`;
}

/**
 * Inserts something from the dialog of a toolbar item, filling in only the first field.
 *
 * @param page The target page.
 * @param slot The slot of the item that opens the dialog.
 * @param value The value of the first field.
 */
async function insertFromDialog(page: Page, slot: ToolbarSlot, value: string): Promise<void> {
  await page.locator(toolbarButton(slot)).click();
  await page.locator(`${DIALOG} input`).first().fill(value);
  await page.keyboard.press('Enter');
  await expect(page.locator(DIALOG)).toHaveCount(0);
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

test.describe('selection restoration across document replacement', () => {
  test('restores a caret within a paragraph after the same character when a preceding line is added', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n');
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 2 });

    await replaceDocument(page, documentText('\n<p>x</p>\n<p>abc</p>\n'));

    expect((await readSelection(page)).start).toBe('#text(abc):2');
  });

  test('restores both endpoints of a range selection to the same character offsets', async ({ page }) => {
    await openEditor(page, '\n<p>abcdef</p>\n');
    await page.evaluate((selector) => {
      const text = document.querySelector(selector)?.firstChild;
      if (text === null || text === undefined) {
        throw new Error('The test input contains no text node');
      }
      const range = document.createRange();
      range.setStart(text, 1);
      range.setEnd(text, 4);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }, `${EDITOR_ROOT} p`);

    await replaceDocument(page, documentText('\n<p>x</p>\n<p>abcdef</p>\n'));

    expect((await readSelection(page)).selected).toBe('bcd');
  });

  test('restores a caret within an empty block to the same empty block', async ({ page }) => {
    await openEditor(page, '\n<p>a</p>\n<p><br></p>\n');
    await page.evaluate((selector) => {
      const block = document.querySelectorAll(selector)[1];
      const range = document.createRange();
      range.setStart(block, 0);
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }, `${EDITOR_ROOT} p`);

    await replaceDocument(page, documentText('\n<p>x</p>\n<p>a</p>\n<p><br></p>\n'));

    expect((await readSelection(page)).start).toBe('p:0');
  });

  test('restores a caret immediately after an img to the same position', async ({ page }) => {
    await openEditor(page, '\n<p><img src="a.png">b</p>\n');
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 1, offset: 0 });

    await replaceDocument(page, documentText('\n<p>x</p>\n<p><img src="a.png">b</p>\n'));

    expect((await readSelection(page)).start).toBe('p:1');
  });

  test('restores a caret to its original character with an empty inline element and trailing br', async ({ page }) => {
    const body = '\n<p>ab<em></em>cd<br></p>\n';
    await openEditor(page, body);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 2, offset: 1 });

    await replaceDocument(page, documentText(`\n<p>x</p>${body}`));

    expect((await readSelection(page)).start).toBe('#text(cd):1');
  });

  test('restores to the preceding line end when replacement deletes the caret line', async ({ page }) => {
    await openEditor(page, '\n<p>a</p>\n<p>b</p>\n');
    await placeCaret(page, { selector: `${EDITOR_ROOT} p + p`, childIndex: 0, offset: 1 });

    await replaceDocument(page, documentText('\n<p>a</p>\n'));

    expect((await readSelection(page)).prefix).toBe('\na');
  });

  test('places the caret at the editor root start when replacement makes the body empty', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n');
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 2 });

    await replaceDocument(page, documentText(''));

    expect((await readSelection(page)).start).toBe('div:0');
  });

  test('places the caret at the editor root start when the previous selection was outside it', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n');
    await page.evaluate(() => {
      const outside = document.createElement('p');
      outside.textContent = 'outside';
      document.body.append(outside);
      const range = document.createRange();
      range.selectNodeContents(outside);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });

    await replaceDocument(page, documentText('\n<p>x</p>\n<p>abc</p>\n'));

    // Verify that no text precedes the selection, placing it at the editor root start.
    expect((await readSelection(page)).prefix).toBe('');
  });

  test('replaces the editor root content with the new body', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n');

    await replaceDocument(page, documentText('\n<p>def</p>\n'));

    expect(await readBodyHtml(page)).toBe('\n<p>def</p>\n');
  });

  test('continues editing by typing directly in the editor root after replacement', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n');
    await replaceDocument(page, documentText('\n<p>def</p>\n'));
    await page.locator(EDITOR_ROOT).focus();
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 3 });

    await page.keyboard.type('Z');

    expect(await readBodyHtml(page)).toBe('\n<p>defZ</p>\n');
  });

  test('removes lang from the editor root when replacing a declared language with none', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n');
    await replaceDocument(page, documentText('\n<p>abc</p>\n', 'ja'));

    await replaceDocument(page, documentText('\n<p>abc</p>\n'));

    await expect(page.locator(EDITOR_ROOT)).not.toHaveAttribute('lang');
  });

  test('does not change the body when replacement text contains a forbidden tag', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n');
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 2 });

    await replaceDocument(page, documentText('\n<script>a</script>\n'));

    expect(await readBodyHtml(page)).toBe('\n<p>abc</p>\n');
  });

  test('does not change the caret when replacement text contains a forbidden tag', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n');
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 2 });

    await replaceDocument(page, documentText('\n<script>a</script>\n'));

    expect((await readSelection(page)).start).toBe('#text(abc):2');
  });
});

test.describe('selection restoration with a comment entry that holds blocks', () => {
  test('restores a caret after the comment to the same character when a preceding line is added', async ({ page }) => {
    await openWithBlockEntry(page);

    await replaceDocument(page, documentText(`\n<p>x</p>${commentBody(BLOCK_ENTRY)}`));

    expect((await readSelection(page)).start).toBe('#text(cd):1');
  });

  test('puts text typed after a save at the caret', async ({ page }) => {
    await openWithBlockEntry(page);

    await save(page);
    await page.keyboard.type('Z');

    expect(await readBodyOutput(page)).toBe(commentBody(BLOCK_ENTRY, 'cZd'));
  });

  test('puts text typed after an undo where the caret was before the undone edit', async ({ page }) => {
    await openWithBlockEntry(page);
    await page.keyboard.type('X');

    await undo(page);
    await page.keyboard.type('Z');

    expect(await readBodyOutput(page)).toBe(commentBody(BLOCK_ENTRY, 'cZd'));
  });

  for (const { name, slot, value, inserted } of [
    { name: 'an image', slot: TOOLBAR_SLOT.image, value: 'a.png', inserted: '<img src="a.png">' },
    { name: 'a link', slot: TOOLBAR_SLOT.link, value: LINK_URL, inserted: `<a href="${LINK_URL}">${LINK_URL}</a>` },
  ]) {
    test(`inserts ${name} from its dialog at the caret`, async ({ page }) => {
      await openWithBlockEntry(page);

      await insertFromDialog(page, slot, value);

      expect(await readBodyOutput(page)).toBe(commentBody(BLOCK_ENTRY, `c${inserted}d`));
    });
  }

  test('turns the paragraph of the caret into a list when bulleted list is run with Enter on the toolbar', async ({ page }) => {
    await openWithBlockEntry(page);
    await page.keyboard.press('Alt+F10');

    await page.locator(toolbarButton(TOOLBAR_SLOT.bulletList)).press('Enter');

    const names = await page.locator(`${EDITOR_ROOT} > *`)
      .evaluateAll((elements) => elements.map((element) => element.localName));
    expect(names).toEqual(['p', 'ul']);
  });

  test('keeps the caret after the line break before an entry on its own line when saved', async ({ page }) => {
    await openEditor(page, commentBody(`\n${BLOCK_ENTRY}`));
    await focusEditor(page);
    // The line break shows as the space between the annotated text and the text after the comment.
    await placeCaret(page, { selector: `${EDITOR_ROOT} comment`, childIndex: 0, offset: 3 });

    await save(page);

    expect((await readSelection(page)).prefix).toBe('\nfirst\nab\n');
  });

  test('places the caret at the end of the annotated text when replacement moves its line into an entry', async ({ page }) => {
    await openEditor(page, '\n<ul><li>one</li></ul>\n');
    await placeCaret(page, { selector: `${EDITOR_ROOT} li`, childIndex: 0, offset: 1 });

    await replaceDocument(page, documentText(commentBody(BLOCK_ENTRY)));

    expect((await readSelection(page)).start).toBe('#text(ab):2');
  });
});

test.describe('selection restoration when the changed line of the caret starts inside a comment entry', () => {
  for (const { thread, entries } of [
    { thread: 'a body in line form', entries: LINE_ENTRY },
    { thread: 'a body in block form', entries: BLOCK_ENTRY },
    { thread: 'a body and a reply in line form', entries: `${LINE_ENTRY}${LINE_REPLY}` },
    { thread: 'a body and a reply in block form', entries: `${BLOCK_ENTRY}${BLOCK_REPLY}` },
  ]) {
    test(`places the caret at the end of the annotated text when replacement adds a reply to ${thread}`, async ({ page }) => {
      await openEditor(page, commentBody(entries));
      await placeCaret(page, CARET_AFTER_COMMENT);

      await replaceDocument(page, documentText(commentBody(`${entries}${REPLY}`)));

      expect((await readSelection(page)).start).toBe('#text(ab):2');
    });
  }

  test('inserts an image from its dialog before every entry when replacement adds a reply to a body and a reply', async ({ page }) => {
    const entries = `${BLOCK_ENTRY}${BLOCK_REPLY}`;
    await openEditor(page, commentBody(entries));
    await focusEditor(page);
    await placeCaret(page, CARET_AFTER_COMMENT);
    await replaceDocument(page, documentText(commentBody(`${entries}${REPLY}`)));

    await insertFromDialog(page, TOOLBAR_SLOT.image, 'a.png');

    expect(await readBodyOutput(page)).toBe(commentBody(`<img src="a.png">${entries}${REPLY}`));
  });
});

test.describe('selection restoration when the changed line of the caret starts right before or after a comment entry', () => {
  for (const { start, before, after } of [
    {
      start: 'an entry',
      before: commentBody(`\n${SHORT_ENTRY}\n${SHORT_REPLY}`),
      after: commentBody(`\n${SHORT_ENTRY}\n${SHORT_REPLY}\n${REPLY}`),
    },
    {
      start: 'the indentation of an entry',
      before: commentBody(`\n  ${SHORT_ENTRY}\n  ${SHORT_REPLY}`),
      after: commentBody(`\n  ${SHORT_ENTRY}\n  ${SHORT_REPLY}\n  ${REPLY}`),
    },
    {
      start: 'the closing tag of the comment',
      before: commentBody(`\n${SHORT_ENTRY}\n`),
      after: commentBody(`\n${SHORT_ENTRY}\n`, 'cde'),
    },
  ]) {
    test(`places the caret at the end of the annotated text when the line starts with ${start}`, async ({ page }) => {
      await openEditor(page, before);
      await placeCaret(page, CARET_AFTER_COMMENT);

      await replaceDocument(page, documentText(after));

      expect((await readSelection(page)).prefix).toBe('\nfirst\nab');
    });
  }

  test('inserts an image from its dialog before every entry when replacement adds a reply on a line of its own', async ({ page }) => {
    const entries = `\n${SHORT_ENTRY}\n${SHORT_REPLY}`;
    await openEditor(page, commentBody(entries));
    await focusEditor(page);
    await placeCaret(page, CARET_AFTER_COMMENT);
    await replaceDocument(page, documentText(commentBody(`${entries}\n${REPLY}`)));

    await insertFromDialog(page, TOOLBAR_SLOT.image, 'a.png');

    expect(await readBodyOutput(page)).toBe(commentBody(`<img src="a.png">${entries}\n${REPLY}`));
  });

  test('places the caret at the end of the annotated text when a reply added in the popup is undone', async ({ page }) => {
    await openEditor(page, commentBody(`\n${SHORT_ENTRY}\n${SHORT_REPLY}`));
    await page.locator(`${EDITOR_ROOT} comment`).click();
    await page.locator(REPLY_FIELD).click();
    await page.keyboard.type('new');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');

    await undo(page);

    expect((await readSelection(page)).prefix).toBe('\nfirst\nab');
  });
});
