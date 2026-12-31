import { describe, expect, it } from 'vitest';

import { findTrailingBreak, removeEditingArtifacts } from '../../webview/document/editing-artifact';

function clean(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  removeEditingArtifacts(template.content);
  return template.innerHTML;
}

function findTrailingBreakId(html: string): string | undefined {
  const template = document.createElement('template');
  template.innerHTML = html;
  const element = template.content.firstElementChild;
  return element === null ? undefined : findTrailingBreak(element)?.id;
}

describe('removing editing artifacts', () => {
  it('drops a trailing br that comes after content', () => {
    expect(clean('<p>a<br></p>')).toBe('<p>a</p>');
  });

  it('keeps a trailing br that comes after a block element', () => {
    expect(clean('<p>a</p><br>')).toBe('<p>a</p><br>');
  });

  it.each([
    '<p><span>a</span><br></p>',
    '<p><img src="a.png"><br></p>',
    '<p><comment>a</comment><br></p>',
  ])('drops a trailing br that comes after an inline element: %s', (html) => {
    expect(clean(html)).not.toContain('<br>');
  });

  it('drops a br after content in a list item when only nested lists follow it, keeping the newline before them', () => {
    expect(clean('<ul><li>a<br>\n<ul><li>b</li></ul>\n<ol><li>c</li></ol></li></ul>'))
      .toBe('<ul><li>a\n<ul><li>b</li></ul>\n<ol><li>c</li></ol></li></ul>');
  });

  it.each([
    '<ul><li><br>\n<ul><li>b</li></ul></li></ul>',
    '<ul><li>a<br>\n<ul><li>b</li></ul>\n<p>c</p></li></ul>',
    '<div>a<br><ul><li>b</li></ul></div>',
  ])('keeps a br before a nested list when it holds an empty line, something else follows the list, or it is not in an item: %s', (html) => {
    expect(clean(html)).toBe(html);
  });

  it.each([
    '<p><strong>a<br></strong>b</p>',
    '<p><em><strong>a<br></strong></em>\n<!--c-->b</p>',
    '<p><span style="color: red">a<br></span><img src="a.png"></p>',
    '<p><comment>a<strong>b<br></strong><comment-body>n</comment-body></comment>c</p>',
    '<code>a<br></code>b<p>c</p>',
  ])('keeps a br at the end of an inline element when displayed content follows the element in the same block: %s', (html) => {
    expect(clean(html)).toBe(html);
  });

  it.each([
    ['<p><em><strong>a<br></strong></em></p>', '<p><em><strong>a</strong></em></p>'],
    ['<p><strong>a<br></strong>\n<!--c--></p>\n<p>b</p>', '<p><strong>a</strong>\n<!--c--></p>\n<p>b</p>'],
    [
      '<p><comment>a<strong>b<br></strong><comment-body>n</comment-body></comment></p>',
      '<p><comment>a<strong>b</strong><comment-body>n</comment-body></comment></p>',
    ],
    ['<strong>a<br></strong><p>b</p>', '<strong>a</strong><p>b</p>'],
    ['<ul><li><strong>a<br></strong><ul><li>b</li></ul></li></ul>', '<ul><li><strong>a</strong><ul><li>b</li></ul></li></ul>'],
  ])('drops a br at the end of an inline element when only whitespace, an HTML comment, entries or another block follow the element: %s', (html, expected) => {
    expect(clean(html)).toBe(expected);
  });

  it.each([
    '<p><strong>a<br></strong><br></p>',
    '<p><comment>a<br><comment-body>n</comment-body></comment><br></p>',
  ])('keeps a trailing br right after an inline element that ends with a br, because it holds an empty line: %s', (html) => {
    expect(clean(html)).toBe(html);
  });

  it.each([
    ['<p>a<br><a id="x"></a></p>', '<p>a<a id="x"></a></p>'],
    ['<p>a<br><a name="x"></a></p>', '<p>a<a name="x"></a></p>'],
    ['<p><strong>a<br></strong><span id="x"></span></p>', '<p><strong>a</strong><span id="x"></span></p>'],
    ['<p>a<br><a id="x">\n<!--c--></a></p>', '<p>a<a id="x">\n<!--c--></a></p>'],
    [
      '<ul><li>a<br><a id="x"></a><ul><li>b</li></ul></li></ul>',
      '<ul><li>a<a id="x"></a><ul><li>b</li></ul></li></ul>',
    ],
  ])('drops a trailing br that only a bookmark follows, because a bookmark shows nothing: %s', (html, expected) => {
    expect(clean(html)).toBe(expected);
  });

  it.each([
    '<p><a id="x"></a><br></p>',
    '<h2><span id="x"></span><br></h2>',
    '<h2><a class="anchor" id="x"></a><br></h2>',
    '<p><strong><a class="anchor" id="x"><!--c--></a></strong><br></p>',
    '<p>a<br><a id="x"></a><br></p>',
    '<p><strong>a<br><a class="anchor" id="x"></a></strong><br></p>',
  ])('keeps the br of an empty line that holds only an inline element without content: %s', (html) => {
    expect(clean(html)).toBe(html);
  });

  it('drops a trailing br after an inline element without content when text comes before the element', () => {
    expect(clean('<p>a<a class="anchor" id="x"></a><br></p>')).toBe('<p>a<a class="anchor" id="x"></a></p>');
  });

  it.each([
    '<p>a<br><a id="x"></a>b</p>',
    '<p><strong>a<br></strong><a id="x"></a>b</p>',
    '<p>a<br><span class="icon"></span></p>',
    '<p>a<br><code id="x"></code></p>',
  ])('keeps a br when text, or an empty element that a style may draw, follows it: %s', (html) => {
    expect(clean(html)).toBe(html);
  });

  it('keeps a br when an NBSP follows it, because the NBSP is displayed content', () => {
    expect(clean('<p>a<br>&nbsp;</p>')).toBe('<p>a<br>&nbsp;</p>');
  });

  it('keeps the placeholder br of an empty block', () => {
    expect(clean('<p><br></p>')).toBe('<p><br></p>');
  });

  it('keeps a trailing br that is preceded by another br', () => {
    expect(clean('<p>a<br><br></p>')).toBe('<p>a<br><br></p>');
  });

  it('keeps the placeholder br of an empty block that has only a comment before it', () => {
    expect(clean('<p><!--c--><br></p>')).toBe('<p><!--c--><br></p>');
  });

  it('drops a trailing br without counting a comment after it as displayed content', () => {
    expect(clean('<p>a<br><!--c--></p>')).toBe('<p>a<!--c--></p>');
  });

  it('drops an empty inline element that has no attributes', () => {
    expect(clean('<p>a<span></span></p>')).toBe('<p>a</p>');
  });

  it('keeps an empty inline element that has an attribute', () => {
    expect(clean('<p>a<span id="x"></span></p>')).toBe('<p>a<span id="x"></span></p>');
  });

  it('drops nested empty inline elements up to the outermost one', () => {
    expect(clean('<p>a<span><em></em></span></p>')).toBe('<p>a</p>');
  });

  it('keeps an empty block element', () => {
    expect(clean('<div></div>')).toBe('<div></div>');
  });

  it('keeps the br and the empty inline elements under pre', () => {
    expect(clean('<pre>a<br><span></span></pre>')).toBe('<pre>a<br><span></span></pre>');
  });

  it('keeps the empty inline elements under table', () => {
    expect(clean('<table><tbody><tr><td><span></span></td></tr></tbody></table>'))
      .toBe('<table><tbody><tr><td><span></span></td></tr></tbody></table>');
  });

  it('does not drop img and hr for having no content', () => {
    expect(clean('<p><img src="a.png"></p><hr>')).toBe('<p><img src="a.png"></p><hr>');
  });

  it('does not change the line count across the removal', () => {
    const html = '<p>a<span></span><br></p>\n<p>b</p>\n';

    expect(clean(html).split('\n')).toHaveLength(html.split('\n').length);
  });
});

describe('finding the br that an element ends with', () => {
  it.each([
    '<p>a<br id="end"></p>',
    '<p>a<br id="first"><br id="end"></p>',
    '<p><strong>a<br id="end"></strong></p>',
    '<p>a<br id="end"> <!--c--><a name="x"></a><span class="y"></span></p>',
  ])('finds the last br when nothing is displayed after it, at any depth: %s', (html) => {
    expect(findTrailingBreakId(html)).toBe('end');
  });

  it.each([
    '<p>a</p>',
    '<p>a<br>b</p>',
    '<p>a<br>&nbsp;</p>',
    '<p>a<br><img src="a.png"></p>',
    '<p>a<br><svg></svg></p>',
  ])('finds none when the element ends with anything else, an unknown element included: %s', (html) => {
    expect(findTrailingBreakId(html)).toBeUndefined();
  });
});
