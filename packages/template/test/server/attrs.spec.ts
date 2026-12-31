import { describe, expect, it } from 'vitest';
import { inheritAttrs, ssrAttr, ssrSpread, trackSSRProps } from '../../src/server/attrs';

describe('sSR attribute serialization', () => {
  it('escapes values and serializes boolean attributes', () => {
    expect(ssrAttr('title', '<a&b>')).toBe(' title="&lt;a&amp;b&gt;"');
    expect(ssrAttr('disabled', true)).toBe(' disabled');
    expect(ssrAttr('disabled', '')).toBe(' disabled');
    expect(ssrAttr('disabled', false)).toBe('');
    expect(ssrAttr('disabled', 0)).toBe('');
    expect(ssrAttr('title', null)).toBe('');
  });

  it('drops inline event handlers and unsafe props in ssrAttr and ssrSpread', () => {
    expect(ssrAttr('onclick', 'alert(1)')).toBe('');
    expect(ssrAttr('ONCLICK', 'alert(1)')).toBe('');
    expect(ssrAttr('innerHTML', '<b>x</b>')).toBe('');
    expect(ssrAttr('srcdoc', '<script>x</script>')).toBe('');
    expect(
      ssrSpread({
        id: 'ok',
        onclick: 'alert(1)',
        ONLOAD: 'alert(2)',
        innerHTML: '<b>x</b>',
        srcdoc: 'bad',
        tabIndex: 0,
      }),
    ).toBe(' id="ok" tabindex="0"');
  });

  it('does not corrupt quoted attribute values when merging inherited attrs', () => {
    expect(
      inheritAttrs('<div data-info=\'class="fake"\' class="real"></div>', {
        class: 'extra',
      }),
    ).toBe('<div data-info=\'class="fake"\' class="real extra"></div>');
  });

  it('restores inherited attrs after a leading comment', () => {
    expect(inheritAttrs('<!-- comment --><div></div>', { id: 'x' })).toBe(
      '<!-- comment --><div id="x"></div>',
    );
  });
});

describe('inheritAttrs root detection and merging', () => {
  it('preserves markup without one unambiguous root element', () => {
    for (const markup of ['', 'text', '<div></div><span></span>', '<div></div>tail', '<div>']) {
      expect(inheritAttrs(markup, { id: 'x' })).toBe(markup);
    }
  });

  it('supports self-closing and void roots with trailing trivia only', () => {
    expect(inheritAttrs(' <img src="x"/> <!-- end -->', { alt: 'photo' })).toBe(
      ' <img src="x" alt="photo"/> <!-- end -->',
    );
    expect(inheritAttrs('<input>', { disabled: true })).toBe('<input disabled>');
    expect(inheritAttrs('<input><span></span>', { disabled: true })).toBe('<input><span></span>');
  });

  it('merges normalized aliases into existing root attributes', () => {
    expect(
      inheritAttrs('<button class="base" style="color:red" tabindex="0" id="old"></button>', {
        className: 'active',
        style: { backgroundColor: 'blue' },
        tabIndex: 2,
        id: 'new',
        title: 'say "hi"',
      }),
    ).toBe(
      '<button class="base active" style="color:red;background-color:blue" tabindex="2" id="new" title="say &quot;hi&quot;"></button>',
    );
  });

  it('recognizes nested same-name roots and raw-text elements', () => {
    expect(inheritAttrs('<div><div>inner</div></div>', { id: 'outer' })).toBe(
      '<div id="outer"><div>inner</div></div>',
    );
    expect(inheritAttrs('<script>"<div>not a root</div>"</script>', { id: 'script' })).toBe(
      '<script id="script">"<div>not a root</div>"</script>',
    );
  });
});

describe('trackSSRProps', () => {
  it('collects unconsumed fallthrough attributes and excludes internal or consumed props', () => {
    const component = () => null;
    const marker = Symbol('marker');
    const props = {
      'id': 'root',
      'class': 'used',
      'style': 'color:red',
      'aria-label': 'label',
      'data-kind': 'test',
      'title': 'title',
      'onClick': () => {},
      'ref': {},
      'children': 'child',
      'value': 'not a fallthrough prop',
      [marker]: 'symbol',
    };
    const tracked = trackSSRProps(component, props);

    expect(tracked.props.class).toBe('used');
    const collected = tracked.collect();
    expect(collected).toEqual({
      'id': 'root',
      'style': 'color:red',
      'aria-label': 'label',
      'data-kind': 'test',
    });
    expect(Object.getPrototypeOf(collected)).toBeNull();
  });

  it('does not collect props when inheritAttrs is disabled or props are not plain objects', () => {
    const component = Object.assign(() => null, { inheritAttrs: false });
    expect(trackSSRProps(component, { id: 'x' }).collect()).toBeNull();
    expect(trackSSRProps(() => null, [] as never).collect()).toBeNull();
    expect(trackSSRProps(() => null, null as never).collect()).toBeNull();
  });

  it('merges fallthrough class, style, single-quoted, and unquoted attrs in inheritAttrs', () => {
    expect(
      inheritAttrs('<div class=\'base\' style="color:red;" data-own=1>ok</div>', {
        'class': 'extra',
        'style': 'padding:4px',
        'data-own': 'override',
        'id': 'root',
      }),
    ).toBe(
      '<div class="base extra" style="color:red;padding:4px" data-own="override" id="root">ok</div>',
    );
  });

  it('handles raw-text roots, comments, nested raw-text tags, and malformed markup in inheritAttrs', () => {
    const attrs = { id: 'x' };
    expect(inheritAttrs('<style>a{color:red}</style>', attrs)).toBe(
      '<style id="x">a{color:red}</style>',
    );
    expect(inheritAttrs('<div><!-- comment --><script>1<2</script></div>', attrs)).toBe(
      '<div id="x"><!-- comment --><script>1<2</script></div>',
    );
    expect(inheritAttrs('<div unclosed', attrs)).toBe('<div unclosed');
    expect(inheritAttrs('</div>', attrs)).toBe('</div>');
    expect(inheritAttrs('<style>unclosed', attrs)).toBe('<style>unclosed');
    expect(inheritAttrs('<div><!-- unclosed', attrs)).toBe('<div><!-- unclosed');
    expect(inheritAttrs('<div>no-close', attrs)).toBe('<div>no-close');
  });
});
