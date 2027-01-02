import { expect, test } from '@playwright/test';

import { EDITOR_ROOT_ELEMENT_ID } from '../../common/index';
import { EDITOR_ROOT, focusEditor, openEditor, placeCaret, readTextBox } from './helpers/editing';
import { PROBE_BUNDLE_PATH, openWebviewHost, sendToWebview } from './helpers/page';

const AUTHORING_GUIDE_BODY = [
  '<h1>Design notes</h1>',
  '<p>This is the body.</p>',
  '<blockquote data-alert="important"><p>Take note</p></blockquote>',
  '<details><summary>Details</summary><p>Content</p></details>',
  '<table><tbody><tr><th>Item</th><td>Value</td></tr></tbody></table>',
].join('\n');

function initialize(body: string): Record<string, unknown> {
  return {
    type: 'initialize',
    text: `<!DOCTYPE html>\n<html><body>${body}</body></html>`,
    documentUri: '',
    resourceRootUri: '',
  };
}

test.describe('serialization', () => {
  test('mounts a body in the authoring guide format with content matching the input', async ({ page }) => {
    await openWebviewHost(page);

    await sendToWebview(page, initialize(AUTHORING_GUIDE_BODY));

    await expect(page.locator(`#${EDITOR_ROOT_ELEMENT_ID}`)).toHaveJSProperty(
      'innerHTML',
      AUTHORING_GUIDE_BODY,
    );
  });

  test('builds an output matching the input after mounting a body in the authoring guide format', async ({ page }) => {
    await openWebviewHost(page, PROBE_BUNDLE_PATH);

    await sendToWebview(page, initialize(AUTHORING_GUIDE_BODY));

    // Look at the serialized current form. With no edit, the output body simply
    // returns the disk body, so it cannot show what the browser's serializer
    // produced.
    const current = await page.evaluate(() => window.__serializationProbe?.()?.current);
    expect(current).toBe(AUTHORING_GUIDE_BODY);
  });

  test('does not expose the original attribute names after mounting a body with dangerous attributes', async ({ page }) => {
    await openWebviewHost(page);

    await sendToWebview(
      page,
      initialize('<p onclick="alert(1)">a</p><a href="javascript:alert(2)">b</a>'),
    );

    await expect(page.locator(`#${EDITOR_ROOT_ELEMENT_ID} [onclick]`)).toHaveCount(0);
    await expect(page.locator(`#${EDITOR_ROOT_ELEMENT_ID} [href]`)).toHaveCount(0);
  });

  for (const { format, word } of [
    { format: 'bold', word: '<strong>ab</strong>' },
    { format: 'italics', word: '<em>ab</em>' },
    { format: 'underline', word: '<span style="text-decoration: underline">ab</span>' },
    { format: 'strikethrough', word: '<s>ab</s>' },
    { format: 'a text color', word: '<span style="color: red">ab</span>' },
    { format: 'inline code', word: '<code>ab</code>' },
  ]) {
    test(`keeps a line break entered right after a word in ${format} when the saved body is opened again`, async ({ page }) => {
      await openEditor(page, `<p>${word}cd</p>`);
      await focusEditor(page);
      await placeCaret(page, { selector: `${EDITOR_ROOT} > p > *`, childIndex: 0, offset: 2 });
      await page.keyboard.press('Shift+Enter');

      const saved = await page.evaluate(() => window.__serializationProbe?.()?.body);
      await openEditor(page, saved ?? '');

      const [first, second] = [await readTextBox(page, 'ab'), await readTextBox(page, 'cd')];
      expect(second.top).toBeGreaterThan(first.bottom);
    });
  }

  for (const { block, body } of [
    { block: 'paragraph', body: '<p><a id="x"></a>ab</p>' },
    { block: 'heading', body: '<h2><a class="anchor" id="x"></a>ab</h2>' },
  ]) {
    test(`keeps the height and the bookmark of a ${block} emptied of its text when the saved body is opened again`, async ({ page }) => {
      await openEditor(page, body);
      const emptied = page.locator(`${EDITOR_ROOT} > *`);
      const height = (await emptied.boundingBox())?.height;
      await focusEditor(page);
      await placeCaret(page, { selector: `${EDITOR_ROOT} > *`, childIndex: 1, offset: 2 });
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');

      const saved = await page.evaluate(() => window.__serializationProbe?.()?.body);
      await openEditor(page, saved ?? '');

      await expect(emptied).toHaveText('');
      expect((await emptied.boundingBox())?.height).toBe(height);
      await expect(emptied.locator('#x')).toHaveCount(1);
    });
  }

  test('joins the next paragraph on the same line when a line typed between bold text and a bookmark was deleted before the save', async ({ page }) => {
    await openEditor(page, '<p><strong>ab</strong><a id="x"></a></p><p>cd</p>');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} strong`, childIndex: 0, offset: 2 });
    for (const key of ['Shift+Enter', 'e', 'Backspace', 'Backspace']) {
      await page.keyboard.press(key);
    }

    const saved = await page.evaluate(() => window.__serializationProbe?.()?.body);
    await openEditor(page, saved ?? '');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} > p:last-child`, childIndex: 0, offset: 0 });
    await page.keyboard.press('Backspace');

    const [first, second] = [await readTextBox(page, 'ab'), await readTextBox(page, 'cd')];
    expect(second.left).toBe(first.right);
    expect(second.top).toBeLessThan(first.bottom);
  });
});
