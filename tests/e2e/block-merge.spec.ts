import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import {
  EDITOR_ROOT,
  deleteWordBackward,
  dispatchBeforeInput,
  focusEditor,
  installReceiver,
  openEditor,
  placeCaret,
  pressPrimaryShortcut,
  readBodyHtml,
  readRecord,
  selectAll,
} from './helpers/editing';

/**
 * Selects characters from the caret on by pressing Shift+→ once per character.
 *
 * @param page The target page.
 * @param count The number of characters.
 */
async function selectForward(page: Page, count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await page.keyboard.press('Shift+ArrowRight');
  }
}

/**
 * Reads the height of an element.
 *
 * @param page The target page.
 * @param selector The element, below the editor root. The first one is read.
 * @returns The height, in CSS pixels.
 */
async function readHeight(page: Page, selector: string): Promise<number> {
  return page.locator(`${EDITOR_ROOT} ${selector}`).first().evaluate((element) => element.getBoundingClientRect().height);
}

test.describe('block merge', () => {
  test('merges at the start of the second paragraph without inserting a span', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n<p>cd</p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p:nth-of-type(2)`, childIndex: 0, offset: 0 });

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<p>abcd</p>\n');
  });

  test('inserts text typed at the post-merge caret into the merge point', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n<p>cd</p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p:nth-of-type(2)`, childIndex: 0, offset: 0 });
    await page.keyboard.press('Backspace');

    await page.keyboard.type('X');

    await expect(page.locator(`${EDITOR_ROOT} p`)).toHaveText('abXcd');
  });

  test('merges with the next paragraph when Delete is pressed at the end of the first', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n<p>cd</p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p:nth-of-type(1)`, childIndex: 0, offset: 2 });

    await page.keyboard.press('Delete');

    expect(await readBodyHtml(page)).toBe('\n<p>abcd</p>\n');
  });

  test('removes only an empty paragraph after a heading when Backspace is pressed', async ({ page }) => {
    await openEditor(page, '\n<h2>ab</h2>\n<p><br></p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 0 });

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<h2>ab</h2>\n');
  });

  test('performs the same merge for backward word deletion at the second paragraph start', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n<p>cd</p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p:nth-of-type(2)`, childIndex: 0, offset: 0 });

    await deleteWordBackward(page);

    expect(await readBodyHtml(page)).toBe('\n<p>abcd</p>\n');
  });

  test('Backspace at the start of a paragraph right after a list moves the paragraph content to the end of the last item and notifies one edit', async ({ page }) => {
    await openEditor(page, '\n<ul><li>ab</li></ul>\n<p>cd</p>\n');
    await installReceiver(page);
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 0 });

    await page.keyboard.press('Backspace');

    expect([await readBodyHtml(page), (await readRecord(page)).kinds])
      .toEqual(['\n<ul><li>abcd</li></ul>\n', ['deleteContentBackward']]);
  });

  test('does not delete pre content at the start of the following paragraph', async ({ page }) => {
    const body = '\n<pre>ab</pre>\n<p>cd</p>\n';
    await openEditor(page, body);
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 0 });

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe(body);
  });

  test('suppresses backward line deletion at the start of a block', async ({ page }) => {
    const body = '\n<p>ab</p>\n<p>cd</p>\n';
    await openEditor(page, body);
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p:nth-of-type(2)`, childIndex: 0, offset: 0 });

    const prevented = await dispatchBeforeInput(page, 'deleteHardLineBackward');

    expect(prevented).toBe(true);
    expect(await readBodyHtml(page)).toBe(body);
  });

  test('preserves a heading when Backspace deletes a selection crossing into a paragraph', async ({ page }) => {
    await openEditor(page, '\n<h2>abc</h2>\n<p>def</p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} h2`, childIndex: 0, offset: 1 });
    for (let index = 0; index < 5; index += 1) {
      await page.keyboard.press('Shift+ArrowRight');
    }

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<h2>af</h2>\n');
  });

  test('leaves both ends separated by a line break when Delete removes a selection crossing into a list', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n<ul><li>def</li></ul>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 1 });
    for (let index = 0; index < 5; index += 1) {
      await page.keyboard.press('Shift+ArrowRight');
    }

    await page.keyboard.press('Delete');

    expect(await readBodyHtml(page)).toBe('\n<p>a</p>\n<ul><li>f</li></ul>\n');
  });

  test('keeps a paragraph whose whole text is selected and deleted as an empty line, and the next character goes into it', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n<p>cd</p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 0 });
    for (let index = 0; index < 2; index += 1) {
      await page.keyboard.press('Shift+ArrowRight');
    }

    await page.keyboard.press('Delete');
    const emptied = await readBodyHtml(page);
    await page.keyboard.type('Z');

    expect([emptied, await readBodyHtml(page)]).toEqual(['\n<p><br></p>\n<p>cd</p>\n', '\n<p>Z</p>\n<p>cd</p>\n']);
  });

  test('keeps a line whose text is all in a format or beside a bookmark as an empty line of the same height when the text is selected and deleted, and saves the next character in it', async ({ page }) => {
    const cases = [
      { body: '\n<p><strong>ab</strong></p>\n<p>cd</p>\n', line: 'p', holder: 'strong', childIndex: 0 },
      { body: '\n<h2><a id="top"></a>ab</h2>\n<p>cd</p>\n', line: 'h2', holder: 'h2', childIndex: 1 },
      { body: '\n<blockquote><a href="#x">ab</a></blockquote>\n<p>cd</p>\n', line: 'blockquote', holder: 'a', childIndex: 0 },
      { body: '\n<ul><li><em>ab</em></li><li>cd</li></ul>\n', line: 'li', holder: 'em', childIndex: 0 },
    ];

    const results: unknown[] = [];
    for (const { body, line, holder, childIndex } of cases) {
      await openEditor(page, body);
      await installReceiver(page);
      await focusEditor(page);
      await placeCaret(page, { selector: `${EDITOR_ROOT} ${holder}`, childIndex, offset: 0 });
      await selectForward(page, 2);
      const height = await readHeight(page, line);

      await page.keyboard.press('Delete');
      const emptied = await readBodyHtml(page);
      const keepsHeight = await readHeight(page, line) === height;
      await page.keyboard.type('Z');
      await page.waitForFunction(() => window.__editingRecord?.bodies.at(-1)?.includes('Z') === true);
      results.push([emptied, keepsHeight, (await readRecord(page)).bodies.at(-1)]);
    }

    expect(results).toEqual([
      ['\n<p><br></p>\n<p>cd</p>\n', true, '\n<p>Z</p>\n<p>cd</p>\n'],
      ['\n<h2><a id="top"></a><br></h2>\n<p>cd</p>\n', true, '\n<h2><a id="top"></a>Z</h2>\n<p>cd</p>\n'],
      ['\n<blockquote><br></blockquote>\n<p>cd</p>\n', true, '\n<blockquote>Z</blockquote>\n<p>cd</p>\n'],
      ['\n<ul><li><br></li><li>cd</li></ul>\n', true, '\n<ul><li>Z</li><li>cd</li></ul>\n'],
    ]);
  });

  test('keeps the last line after a line break as an empty line of the same height when its text is selected and deleted, and the next character goes into it', async ({ page }) => {
    const results: unknown[] = [];
    // The line above has text, or is empty itself.
    for (const { above, childIndex } of [{ above: 'ab<br>', childIndex: 2 }, { above: '<br>', childIndex: 1 }]) {
      await openEditor(page, `\n<p>${above}cd</p>\n<p>ef</p>\n`);
      await focusEditor(page);
      await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex, offset: 0 });
      await selectForward(page, 2);
      const height = await readHeight(page, 'p');

      await page.keyboard.press('Delete');
      const emptied = await readBodyHtml(page);
      const keepsHeight = await readHeight(page, 'p') === height;
      await page.keyboard.type('Z');
      results.push([emptied, keepsHeight, await readBodyHtml(page)]);
    }

    expect(results).toEqual([
      ['\n<p>ab<br><br></p>\n<p>ef</p>\n', true, '\n<p>ab<br>Z</p>\n<p>ef</p>\n'],
      ['\n<p><br><br></p>\n<p>ef</p>\n', true, '\n<p><br>Z</p>\n<p>ef</p>\n'],
    ]);
  });

  test('Delete and Enter give the same result after the last line of a paragraph is selected and deleted as after its characters are deleted one at a time, also when the HTML is indented', async ({ page }) => {
    const readAfter = async (body: string, offset: number, key: string, selecting: boolean): Promise<string> => {
      await openEditor(page, body);
      await focusEditor(page);
      await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 2, offset: selecting ? offset : offset + 2 });
      if (selecting) {
        await selectForward(page, 2);
      } else {
        await page.keyboard.press('Backspace');
      }
      await page.keyboard.press('Backspace');
      await page.keyboard.press(key);
      return readBodyHtml(page);
    };

    const selected: string[] = [];
    const oneAtATime: string[] = [];
    for (const { body, offset } of [
      { body: '\n<p>ab<br>cd</p>\n<p>ef</p>\n', offset: 0 },
      { body: '\n<p>\n  ab<br>\n  cd\n</p>\n<p>ef</p>\n', offset: 3 },
    ]) {
      for (const key of ['Delete', 'Enter']) {
        selected.push(await readAfter(body, offset, key, true));
        oneAtATime.push(await readAfter(body, offset, key, false));
      }
    }

    expect(selected).toEqual(oneAtATime);
    expect(selected).toEqual([
      '\n<p>ab<br>ef</p>\n',
      '\n<p>ab<br><br></p>\n<p><br></p>\n<p>ef</p>\n',
      '\n<p>\n  ab<br>ef</p>\n',
      '\n<p>\n  ab<br><br></p>\n<p><br></p>\n<p>ef</p>\n',
    ]);
  });

  test('leaves one empty paragraph and reports notification and output after selecting all and pressing Backspace', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n<p>cd</p>\n');
    await installReceiver(page);
    await focusEditor(page);
    await selectAll(page);

    await page.keyboard.press('Backspace');

    await page.waitForFunction(() => (window.__editingRecord?.bodies.length ?? 0) > 0);
    const record = await readRecord(page);
    expect(record.kinds).toEqual(['deleteContentBackward']);
    expect(record.bodies).toEqual(['\n<p><br></p>\n']);
  });

  test('deletes only the preceding character when Backspace is pressed within a paragraph', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 2 });

    await page.keyboard.press('Backspace');

    await expect(page.locator(`${EDITOR_ROOT} p`)).toHaveText('ac');
  });

  test('puts only the bold character into the heading when Ctrl+B and typing follow Backspace in the empty paragraph after an empty heading', async ({ page }) => {
    await openEditor(page, '\n<h2><br></h2>\n<p><br></p>\n');
    await focusEditor(page);
    // The fourth child of the editor root is the empty paragraph, so the caret goes to its start.
    await placeCaret(page, { selector: EDITOR_ROOT, childIndex: 3, offset: 0 });
    await page.keyboard.press('Backspace');

    await pressPrimaryShortcut(page, 'B');
    await page.keyboard.type('X');

    expect(await readBodyHtml(page)).toBe('\n<h2><strong>X</strong></h2>\n');
  });

  test('moves the next paragraph into the empty last line when Backspace is pressed at its start after a paragraph that ends with a line break', async ({ page }) => {
    await openEditor(page, '\n<p>ab<br><br></p>\n<p>cd</p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p:nth-of-type(2)`, childIndex: 0, offset: 0 });

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<p>ab<br>cd</p>\n');
  });

  test('moves the next paragraph into the empty last line of a bold paragraph with Delete in that line and with Backspace at the start of the next paragraph', async ({ page }) => {
    const body = '\n<p><strong>ab<br><br></strong></p>\n<p>cd</p>\n';
    await openEditor(page, body);
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 2 });
    await page.keyboard.press('Delete');
    const deleted = await readBodyHtml(page);

    await openEditor(page, body);
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p:nth-of-type(2)`, childIndex: 0, offset: 0 });
    await page.keyboard.press('Backspace');

    expect([deleted, await readBodyHtml(page)])
      .toEqual(['\n<p><strong>ab<br></strong>cd</p>\n', '\n<p><strong>ab<br></strong>cd</p>\n']);
  });

  test('puts the next character into the empty last line of a bold paragraph after Delete is pressed there at the end of the document', async ({ page }) => {
    await openEditor(page, '\n<p><strong>ab<br><br></strong></p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 2 });

    await page.keyboard.press('Delete');
    await page.keyboard.type('Z');

    expect(await readBodyHtml(page)).toBe('\n<p><strong>ab<br>Z</strong></p>\n');
  });

  test('removes only the paragraph when Delete is pressed in a paragraph that is only an empty line inside a format, and the heading after it stays a heading', async ({ page }) => {
    await openEditor(page, '\n<p>ab</p>\n<p><strong><br></strong></p>\n<h2>cd</h2>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p:nth-of-type(2)`, childIndex: 0, offset: 0 });

    await page.keyboard.press('Delete');

    expect(await readBodyHtml(page)).toBe('\n<p>ab</p>\n<h2>cd</h2>\n');
  });

  test('keeps a button that holds only a br when Backspace is pressed at the start of the paragraph after it', async ({ page }) => {
    await openEditor(page, '\n<p><button><br></button></p>\n<p>cd</p>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p:nth-of-type(2)`, childIndex: 0, offset: 0 });

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<p><button><br></button>cd</p>\n');
  });

  test('leaves only one empty paragraph after selecting all of a document starting with a heading and pressing Delete', async ({ page }) => {
    await openEditor(page, '\n<h2>ab</h2>\n<p>cd</p>\n');
    await focusEditor(page);
    await selectAll(page);

    await page.keyboard.press('Delete');

    expect(await readBodyHtml(page)).toBe('\n<p><br></p>\n');
  });

  test('leaves only one empty paragraph after selecting all of a document starting with a code block and pressing Backspace', async ({ page }) => {
    await openEditor(page, '\n<pre><code>ab</code></pre>\n<p>cd</p>\n');
    await focusEditor(page);
    await selectAll(page);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<p><br></p>\n');
  });

  test('leaves no list when Delete removes a selection from the middle of a paragraph to the end of the last item', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n<ul><li>def</li></ul>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 1 });
    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.press('Shift+ArrowRight');
    }

    await page.keyboard.press('Delete');

    expect(await readBodyHtml(page)).toBe('\n<p>a</p>\n');
  });

  test('leaves no code block when Delete removes a selection from the middle of a paragraph to the end of the code block', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n<pre><code>def</code></pre>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 1 });
    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.press('Shift+ArrowRight');
    }

    await page.keyboard.press('Delete');

    expect(await readBodyHtml(page)).toBe('\n<p>a</p>\n');
  });

  test('leaves only one empty paragraph after selecting all of a document starting with a code block whose code has a class and pressing Backspace', async ({ page }) => {
    await openEditor(page, '\n<pre><code class="language-js">ab</code></pre>\n<p>cd</p>\n');
    await focusEditor(page);
    await selectAll(page);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<p><br></p>\n');
  });

  test('leaves no code block when Delete removes a selection from the middle of a paragraph to the end of a code block whose code has a class', async ({ page }) => {
    await openEditor(page, '\n<p>abc</p>\n<pre><code class="language-js">def</code></pre>\n');
    await focusEditor(page);
    await placeCaret(page, { selector: `${EDITOR_ROOT} p`, childIndex: 0, offset: 1 });
    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.press('Shift+ArrowRight');
    }

    await page.keyboard.press('Delete');

    expect(await readBodyHtml(page)).toBe('\n<p>a</p>\n');
  });

  test('leaves only one empty paragraph after selecting all of a document starting with a heading whose text is a link and pressing Backspace', async ({ page }) => {
    await openEditor(page, '\n<h2><a href="#x">ab</a></h2>\n<p>cd</p>\n');
    await focusEditor(page);
    await selectAll(page);

    await page.keyboard.press('Backspace');

    expect(await readBodyHtml(page)).toBe('\n<p><br></p>\n');
  });
});
