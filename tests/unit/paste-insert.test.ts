import { describe, expect, it } from 'vitest';

import { parseInertFragment } from '../../webview/document/inert-fragment';
import { insertBlock } from '../../webview/editing/block';
import { convertToInlineCode, insertPasteFragment, normalizePasteBlocks } from '../../webview/editing/paste-insert';
import type { PasteInsertPorts } from '../../webview/editing/paste-insert';
import { createRange, mountRoot, readChildText, readElement } from './helpers/format-dom';

// Ports that split where the caret is and insert blocks as the editing session does.
const PORTS: PasteInsertPorts = {
  prepareSplit: (_block, range) => ({ kind: 'split', boundary: { container: range.startContainer, offset: range.startOffset } }),
  insertBlock,
  documentUri: '',
  resourceRootUri: '',
};

/**
 * Converts a fragment to HTML. Does not change the fragment.
 *
 * @param fragment The fragment.
 * @returns The HTML of the fragment's contents.
 */
function serialize(fragment: DocumentFragment): string {
  const container = fragment.ownerDocument.createElement('div');
  container.append(fragment.cloneNode(true));
  return container.innerHTML;
}

/**
 * Turns body HTML into an inert fragment, normalizes its blocks, and converts it back to HTML.
 *
 * @param html The body HTML.
 * @returns The HTML of the normalized fragment.
 */
function normalize(html: string): string {
  const fragment = parseInertFragment(html, document);
  normalizePasteBlocks(fragment);
  return serialize(fragment);
}

/**
 * Pastes items into the item with the id `t`, at a position in the text that is its first child.
 *
 * @param body The body HTML.
 * @param offset The position of the caret in the text.
 * @param html The pasted HTML.
 * @returns The HTML of the editor root, and the text of the line holding the caret with `|` at the caret.
 */
function pasteItems(body: string, offset: number, html: string): [string, string] {
  const root = mountRoot(body);
  const item = readElement(root, '#t');
  const text = readChildText(item, 0);

  insertPasteFragment(parseInertFragment(html, document), { kind: 'listItem', item }, createRange(text, offset, text, offset), root, PORTS);

  const caret = window.getSelection()?.getRangeAt(0);
  const node = caret?.startContainer;
  const holder = (node instanceof Element ? node : node?.parentElement)?.closest('li');
  if (caret === undefined || holder === null || holder === undefined) {
    return [root.innerHTML, ''];
  }
  const before = document.createRange();
  before.setStart(holder, 0);
  before.setEnd(caret.startContainer, caret.startOffset);
  const nested = [...holder.children].find((child) => child.localName === 'ul' || child.localName === 'ol');
  const lineEnd = document.createRange();
  lineEnd.setStart(holder, 0);
  if (nested === undefined) {
    lineEnd.setEnd(holder, holder.childNodes.length);
  } else {
    lineEnd.setEndBefore(nested);
  }
  const line = lineEnd.toString().trimEnd();
  const split = before.toString().length;
  return [root.innerHTML, `${line.slice(0, split)}|${line.slice(split)}`];
}

/**
 * Turns body HTML into an inert fragment, converts it to inline code, and converts it back to HTML.
 *
 * @param html The body HTML.
 * @returns The HTML of the converted fragment.
 */
function toInlineCode(html: string): string {
  const fragment = parseInertFragment(html, document);
  convertToInlineCode(fragment);
  return serialize(fragment);
}

describe('normalizing blocks', () => {
  it('top-level a<p>b</p>c wraps a and c each in a paragraph and drops whitespace-only runs', () => {
    expect(normalize('a<p>b</p>c<hr>\n ')).toBe('<p>a</p><p>b</p><p>c</p><hr>');
  });

  it('a top-level run of li is wrapped in ul', () => {
    expect(normalize('<li>a</li>\n<li>b</li>')).toBe('<ul>\n<li>a</li>\n<li>b</li>\n</ul>');
  });

  it('an indented list gets one line break before each li and at the end of ul', () => {
    expect(normalize('<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>')).toBe('<ul>\n<li>a</li>\n<li>b</li>\n</ul>');
  });

  it('whitespace inside pre and among tr children is unchanged', () => {
    expect(normalize('<pre>  a\n  <b>b</b>\n</pre><table><tbody><tr> <td>x</td> </tr></tbody></table>'))
      .toBe('<pre>  a\n  <b>b</b>\n</pre><table>\n<tbody>\n<tr> <td>x</td> </tr>\n</tbody>\n</table>');
  });

  it('a top-level font is wrapped in a paragraph together with the surrounding inline content', () => {
    expect(normalize('a<font color="#ff0000">b</font>c<p>d</p>')).toBe('<p>a<font color="#ff0000">b</font>c</p><p>d</p>');
  });

  it('a paragraph containing ruby gets no line breaks inside ruby', () => {
    const html = '<p>a<ruby>kan<rp>(</rp><rt>ji</rt><rp>)</rp></ruby>b</p>';

    expect(normalize(html)).toBe(html);
  });
});

describe('pasting items into the middle of an item line', () => {
  it('joins the first item to the text before the caret and the text after the caret to the last item', () => {
    expect(pasteItems('<ul><li id="t">ax</li></ul>', 1, '<ul><li>b</li><li>c</li></ul>'))
      .toEqual(['<ul><li id="t">ab</li>\n<li>cx</li></ul>', 'c|x']);
  });

  it('puts each line at its level from the first line, so a cut over list levels pasted back restores the items', () => {
    const body = '<ol><li>Prepare<ul><li>Update<ul><li id="t">packte the changelog</li></ul></li></ul></li><li>Publish</li></ol>';
    const copied = '<ul><li><ul><li>age.json</li><li>CHANGELOG</li></ul></li><li>Wri</li></ul>';

    expect(pasteItems(body, 4, copied)).toEqual([
      '<ol><li>Prepare<ul><li>Update<ul><li id="t">package.json</li>\n<li>CHANGELOG</li></ul></li>\n'
        + '<li>Write the changelog</li></ul></li><li>Publish</li></ol>',
      'Wri|te the changelog',
    ]);
  });

  it('moves the items after the caret below the last line when a line climbs above the level of the caret', () => {
    const body = '<ul><li>A<ul><li id="t">bx</li><li>C</li></ul></li><li>D</li></ul>';

    expect(pasteItems(body, 1, '<ul><li><ul><li>p</li></ul></li><li>q</li></ul>')).toEqual([
      '<ul><li>A<ul><li id="t">bp</li></ul></li>\n<li>qx\n<ul><li>C</li></ul></li>\n<li>D</li></ul>',
      'q|x',
    ]);
  });

  it('puts a line no deeper than one level below the line before it', () => {
    expect(pasteItems('<ul><li id="t">ax</li></ul>', 1, '<ul><li>p<ul><li><ul><li>r</li></ul></li></ul></li></ul>'))
      .toEqual(['<ul><li id="t">ap\n<ul>\n<li>rx</li></ul></li></ul>', 'r|x']);
  });

  it('joins the text after the caret to an empty last item without its placeholder', () => {
    expect(pasteItems('<ul><li id="t">ax</li></ul>', 1, '<ul><li>b</li><li><br></li></ul>'))
      .toEqual(['<ul><li id="t">ab</li>\n<li>x</li></ul>', '|x']);
  });

  it('splits the item as before when a pasted item holds anything but nested lists after its line', () => {
    const [html] = pasteItems('<ul><li id="t">ax</li></ul>', 1, '<ul><li>b<ul><li>c</li></ul><p>d</p></li></ul>');

    expect(html).toBe('<ul><li id="t">a</li>\n<li>b\n<ul>\n<li>c</li>\n</ul>\n<p>d</p>\n</li>\n<li>x</li></ul>');
  });
});

describe('converting to inline code', () => {
  it('<pre><code>x</code></pre> becomes that code, and a pre without code ending in a line break becomes a new code without the line break', () => {
    expect([toInlineCode('<pre><code class="k">x</code></pre>'), toInlineCode('\n<pre>a <b>b</b>\n</pre>\n')])
      .toEqual(['<code class="k">x</code>', '<code>a <b>b</b></code>']);
  });
});
