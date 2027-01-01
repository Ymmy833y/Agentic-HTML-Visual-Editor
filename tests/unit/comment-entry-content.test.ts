import { describe, expect, it } from 'vitest';

import { INTERNAL_ATTRIBUTE_NAMESPACE_PREFIX } from '../../webview/document/internal-attribute';
import {
  RENDERING_SOURCE_ATTRIBUTE_NAME,
  RENDERING_SOURCE_ATTRIBUTE_NAMESPACE,
} from '../../webview/document/image-source-resolver';
import {
  copyEntryContent,
  isEntryContentBlank,
  readEntryContentKey,
  readEntrySource,
  toEntryContent,
} from '../../webview/editing/comment-entry-content';
import { createContent, readContentHtml } from './helpers/comment-field';

const IMAGE = '<img src="a.png" alt="">';

/**
 * Creates an entry from the HTML of its content, parsed as a document would be.
 *
 * @param html The content of the entry.
 * @returns The entry.
 */
function createEntry(html: string): Element {
  const entry = document.createElement('comment-body');
  entry.innerHTML = html;
  return entry;
}

/**
 * Copies an entry written as HTML into the shape of a field and returns the copy as HTML.
 *
 * @param html The content of the entry.
 * @returns The HTML of the copy.
 */
function copyHtml(html: string): string {
  return readContentHtml(copyEntryContent(createEntry(html), document));
}

/**
 * Turns the blocks of a field, written as HTML, into the content of an entry and returns it as HTML.
 *
 * @param html The blocks of the field.
 * @returns The HTML of the entry content.
 */
function writeHtml(html: string): string {
  const field = document.createElement('div');
  field.innerHTML = html;
  return readContentHtml(toEntryContent(field, document));
}

describe('Reading the content of an entry', () => {
  it('an entry whose only child besides whitespace is a template is read from the template content, and any other entry from itself', () => {
    const blocks = createEntry('\n<template><ul><li>a</li></ul></template>\n');
    const lines = createEntry('a<template><p>b</p></template>');

    expect([readEntrySource(blocks) instanceof DocumentFragment, readEntrySource(lines) === lines]).toEqual([true, true]);
  });
});

describe('Copying entry content into the shape of a field', () => {
  it('an entry in the line form becomes one paragraph per line, keeping its inline elements and their attributes', () => {
    expect(copyHtml('\n  one <strong>two\nthree</strong><br><span style="color: red">four</span>\n\nfive\n'))
      .toBe('<p>one <strong>two</strong></p><p><strong>three</strong></p><p><span style="color: red">four</span></p>'
        + '<p><br></p><p>five</p>');
  });

  it('the empty line after a line break at the end of bold text becomes an empty paragraph without the bold', () => {
    expect(copyHtml('a\n<strong>b\n</strong>\nc')).toBe('<p>a</p><p><strong>b</strong></p><p><br></p><p>c</p>');
  });

  it('a line that holds only what shows nothing, such as an HTML comment, keeps it and gets a br', () => {
    expect([
      copyHtml('a\n<!--c-->\nb'),
      copyHtml('a\n<strong> </strong>\nb'),
    ]).toEqual(['<p>a</p><p><!--c--><br></p><p>b</p>', '<p>a</p><p><strong> </strong><br></p><p>b</p>']);
  });

  it('a first or last line that holds only an image is a line of its own, also with indentation, in a format, and next to another image', () => {
    expect([
      copyHtml(`${IMAGE}\nab\n${IMAGE}`),
      copyHtml(`\n  ${IMAGE}\n  ab\n  ${IMAGE}\n`),
      copyHtml(`<strong>${IMAGE}\n</strong>ab<em>\n${IMAGE}</em>`),
      copyHtml(`${IMAGE}\n${IMAGE}${IMAGE}\n${IMAGE}`),
    ]).toEqual([
      `<p>${IMAGE}</p><p>ab</p><p>${IMAGE}</p>`,
      `<p>${IMAGE}</p><p>  ab</p><p>  ${IMAGE}</p>`,
      `<p><strong>${IMAGE}</strong></p><p>ab</p><p><em>${IMAGE}</em></p>`,
      `<p>${IMAGE}</p><p>${IMAGE}${IMAGE}</p><p>${IMAGE}</p>`,
    ]);
  });

  it('lines of whitespace before the first and after the last content, an image included, give no paragraph', () => {
    expect([copyHtml('\n\n  \nab\n \n'), copyHtml(`\n \n${IMAGE}\n \n`)]).toEqual(['<p>ab</p>', `<p>${IMAGE}</p>`]);
  });

  it('an entry in the block form gives the blocks of its template, and an inline run between them becomes a paragraph', () => {
    expect(copyHtml('<template>\n<h2>title</h2>\n<ul><li>a</li></ul>\n</template>')).toBe('<h2>title</h2><ul><li>a</li></ul>');
    expect(copyHtml('<h2>title</h2>\n<em>x</em> y\n<hr>')).toBe('<h2>title</h2><p><em>x</em> y</p><hr>');
  });

  it('the whitespace between an image and the text of a run between blocks stays, on either side of the text', () => {
    expect(copyHtml(`<h2>title</h2>\n${IMAGE} x ${IMAGE}\n<hr>`)).toBe(`<h2>title</h2><p>${IMAGE} x ${IMAGE}</p><hr>`);
  });

  it('the copy has no id and its dangerous attributes are quarantined, as when the document is opened', () => {
    const copy = copyEntryContent(createEntry('<template><p id="a" onclick="alert(1)">x</p></template>'), document);
    const paragraph = copy.querySelector('p');

    expect([paragraph?.hasAttribute('id'), paragraph?.hasAttribute('onclick')]).toEqual([false, false]);
  });

  it('an entry of whitespace only gives an empty copy', () => {
    expect(copyHtml('\n  \n')).toBe('');
  });
});

describe('Turning what a field holds into entry content', () => {
  it('paragraphs without attributes are written in the line form, joined by line breaks, with an empty paragraph as an empty line', () => {
    expect(writeHtml('<p>one <strong>two</strong></p>\n<p><br></p><p>three<br>four</p>')).toBe('one <strong>two</strong>\n\nthree\nfour');
  });

  it('the br that ends a paragraph is not written as a line break, because it opens no line', () => {
    expect([
      writeHtml('<p>a</p><p><a name="x"></a><br></p><p>b</p>'),
      writeHtml('<p>a<br><br></p><p>b</p>'),
      writeHtml('<p><strong>a<br></strong><br></p><p>b</p>'),
    ]).toEqual(['a\n<a name="x"></a>\nb', 'a\n\nb', '<strong>a\n</strong>\nb']);
  });

  it('an element that holds nothing but the br that ends a paragraph is not written either', () => {
    expect([
      writeHtml('<p>a</p><p><strong><br></strong></p><p>b</p>'),
      writeHtml('<p>a<br><span style="color: red"><br></span></p><p>b</p>'),
    ]).toEqual(['a\n\nb', 'a\n\nb']);
  });

  it('a source line break inside a paragraph is written as one space together with the indentation around it, in a format too', () => {
    expect(writeHtml('<p>one\n    two <strong>three \n\tfour</strong></p><p>five</p>'))
      .toBe('one two <strong>three four</strong>\nfive');
  });

  it('a source line break at an end of a paragraph or next to a br is not written, as it shows nothing', () => {
    expect([
      writeHtml('<p>\n  one\n</p><p>two\n<br>\nthree</p>'),
      writeHtml('<p>one<br>\n  <em>two</em>\n</p><p>three</p>'),
    ]).toEqual(['one\ntwo\nthree', 'one\n<em>two</em>\nthree']);
  });

  it('a source line break inside a paragraph stays as it is in the block form', () => {
    expect(writeHtml('<h2>title</h2><p>one\n  two</p>')).toBe('<template>\n<h2>title</h2>\n<p>one\n  two</p>\n</template>');
  });

  it('a heading, a list, a table or a paragraph with attributes makes the content one template of blocks, each after a line break', () => {
    const content = toEntryContent(createContent('<h2>title</h2><p style="text-align: center">x</p>'), document);
    const template = content.firstChild;

    expect([content.childNodes.length, template instanceof HTMLTemplateElement]).toEqual([1, true]);
    expect(readContentHtml(content)).toBe('<template>\n<h2>title</h2>\n<p style="text-align: center">x</p>\n</template>');
    expect(writeHtml('<ul><li>a</li></ul>')).toBe('<template>\n<ul><li>a</li></ul>\n</template>');
    expect(writeHtml('<table><tbody><tr><td>a</td></tr></tbody></table>'))
      .toBe('<template>\n<table><tbody><tr><td>a</td></tr></tbody></table>\n</template>');
  });

  it('the content has no internal marks, gives images back the source written, and leaves out editing artifacts', () => {
    const field = document.createElement('div');
    field.innerHTML = '<h2>a<br><strong></strong></h2><p><img src="https://view.example/a.png" alt=""></p>';
    const heading = field.querySelector('h2');
    const image = field.querySelector('img');
    heading?.setAttributeNS(`${INTERNAL_ATTRIBUTE_NAMESPACE_PREFIX}test`, 'data-ahve-test', '');
    image?.setAttributeNS(RENDERING_SOURCE_ATTRIBUTE_NAMESPACE, RENDERING_SOURCE_ATTRIBUTE_NAME, 'a.png');

    expect(readContentHtml(toEntryContent(field, document)))
      .toBe('<template>\n<h2>a</h2>\n<p><img src="a.png" alt=""></p>\n</template>');
  });

  it('copying an entry into a field and writing it back keeps its spelling', () => {
    const lines = 'one <em>two</em>\n\nthree';
    const images = `${IMAGE}\none\n${IMAGE}`;
    const blocks = '<template>\n<h3>x</h3>\n<ol><li>a</li></ol>\n</template>';
    const quarantined = '<template>\n<p onclick="alert(1)">x</p>\n</template>';

    expect([lines, images, blocks, quarantined].map((html) => {
      const copy = copyEntryContent(createEntry(html), document);
      return readContentHtml(toEntryContent(copy, document));
    })).toEqual([lines, images, blocks, quarantined]);
  });

  it('an empty field gives empty content', () => {
    expect(writeHtml('')).toBe('');
  });
});

describe('The spelling contents are compared by', () => {
  it('the same elements and text give the same spelling however the text is split, and the blocks in a template count', () => {
    const split = document.createDocumentFragment();
    split.append('ab', 'c');

    expect([
      readEntryContentKey(split) === readEntryContentKey(createContent('abc')),
      readEntryContentKey(createContent('<strong>abc</strong>')) === readEntryContentKey(createContent('abc')),
      readEntryContentKey(toEntryContent(createContent('<h2>a</h2>'), document))
        === readEntryContentKey(toEntryContent(createContent('<h3>a</h3>'), document)),
    ]).toEqual([true, false, false]);
  });
});

describe('Whether content is blank', () => {
  it('text of whitespace only is blank even inside elements, and any other character is not', () => {
    expect([
      isEntryContentBlank(createContent('<strong> </strong>\n')),
      isEntryContentBlank(createContent('')),
      isEntryContentBlank(createContent('<p><br></p>')),
      isEntryContentBlank(createContent('<code>x</code>')),
    ]).toEqual([true, true, true, false]);
  });

  it('an image, a horizontal rule, a table or a diagram is not blank even without text, inside a template too', () => {
    expect([
      isEntryContentBlank(createContent('<p><img src="a.png" alt=""></p>')),
      isEntryContentBlank(createContent('<hr>')),
      isEntryContentBlank(createContent('<table><tbody><tr><td> </td></tr></tbody></table>')),
      isEntryContentBlank(createContent('<pre class="mermaid"></pre>')),
      isEntryContentBlank(toEntryContent(createContent('<hr>'), document)),
      isEntryContentBlank(toEntryContent(createContent('<h2> </h2>'), document)),
    ]).toEqual([false, false, false, false, false, true]);
  });
});
