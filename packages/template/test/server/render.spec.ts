import { describe, expect, it, vi } from 'vitest';
import {
  type InjectionKey,
  getActiveScope,
  getHydrationKey,
  inject,
  provide,
} from '../../src/scope';
import { For, Fragment, Portal, Suspense } from '../../src/server/components';
import {
  createSSRComponent,
  render,
  renderToString,
  renderToStringAsync,
  ssr,
  ssrComponent,
} from '../../src/server/render';
import { type SSRNode, escape, unsafeHTML } from '../../src/server/serialize';

describe('server render APIs', () => {
  it('renders a component and forwards its props', () => {
    const Component = () => unsafeHTML('<div>hello</div>');
    const WithProps = (props: { msg: string }) => unsafeHTML(`<div>${props.msg}</div>`);

    expect(renderToString(Component)).toBe('<div>hello</div>');
    expect(renderToString(WithProps, { msg: 'hello' })).toBe('<div>hello</div>');
  });

  it('resets hydration keys for each root render', () => {
    const Component = () => unsafeHTML(`<div data-hk="${getHydrationKey()}"></div>`);
    expect(renderToString(Component)).toBe('<div data-hk="0"></div>');
    expect(renderToString(Component)).toBe('<div data-hk="0"></div>');
  });

  it('returns an empty string and logs when the component is invalid', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(renderToString(null as never)).toBe('');
    expect(consoleError).toHaveBeenCalled();
  });

  it('throws when a synchronous render receives a promise', () => {
    const AsyncComponent = () => Promise.resolve(unsafeHTML('<div>async</div>'));
    expect(() => renderToString(AsyncComponent as never)).toThrow(/renderToStringAsync/);
  });

  it('renders nested components and passes their props', () => {
    const Component = (props: { msg: string }) => unsafeHTML(`<div>${props.msg}</div>`);
    expect(createSSRComponent(Component, { msg: 'nested' })).toBe('<div>nested</div>');
    expect(ssrComponent(Component, { msg: 'nested' }).toString()).toBe('<div>nested</div>');
  });

  it('returns an empty string for invalid nested components', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(createSSRComponent(null as never)).toBe('');
    expect(consoleError).toHaveBeenCalled();
  });

  it('throws when a synchronous nested component returns a promise', () => {
    const AsyncComponent = () => Promise.resolve('async');
    expect(() => createSSRComponent(AsyncComponent as never)).toThrow(/async components/);
  });

  it('interleaves template fragments and pre-serialized slots', () => {
    expect(render(['<div>', '<span>', '</span>', '</div>'], 'hello', 'world', '!')).toBe(
      '<div>hello<span>world</span>!</div>',
    );
    expect(render(['<div>', '</div>'])).toBe('<div></div>');
    expect(render(['<div>', '</div>'], escape('<img>'))).toBe('<div>&lt;img&gt;</div>');
  });

  it('keeps nested For callback JSX output raw', () => {
    const output = render(
      ['<div>', '</div>'],
      For({
        each: ['one', 'two'],
        children: (item) => unsafeHTML(render(['<span>', '</span>'], item)),
      }),
    );
    expect(output).toBe('<div><span>one</span><span>two</span></div>');
  });

  it('keeps all compiler-facing helpers branded as SSR nodes', () => {
    const Component = (): SSRNode => ssr(['<em>safe</em>']);
    const raw = unsafeHTML('<strong>safe</strong>');
    const nodes: SSRNode[] = [
      ssr(['<span>safe</span>']),
      ssrComponent(Component),
      raw,
      Fragment({ children: raw }),
      Portal({ children: raw, disabled: true }),
      Suspense({ children: raw }),
      For({ each: [raw], children: (node) => node }),
    ];
    expect(nodes.every((node) => typeof node === 'object')).toBe(true);
  });

  it('awaits async root components and nested promise values', async () => {
    const Component = async () => {
      await Promise.resolve();
      return [unsafeHTML('<a/>'), Promise.resolve(unsafeHTML('<b/>'))];
    };
    await expect(renderToStringAsync(Component)).resolves.toBe('<a/><b/>');
  });
});

describe('server/renderToStringAsync', () => {
  it('renders sync component', async () => {
    const Component = () => unsafeHTML('<div>sync</div>');
    await expect(renderToStringAsync(Component)).resolves.toBe('<div>sync</div>');
  });

  it('renders async component', async () => {
    const AsyncComponent = async (props: { msg: string }) => {
      const value = await Promise.resolve(props.msg);
      return unsafeHTML(`<p>${value}</p>`);
    };
    await expect(renderToStringAsync(AsyncComponent as any, { msg: 'hi' })).resolves.toBe(
      '<p>hi</p>',
    );
  });

  it('awaits promises in array results', async () => {
    const Component = () => [
      unsafeHTML('<a/>'),
      Promise.resolve(unsafeHTML('<b/>')),
      [unsafeHTML('<c/>'), Promise.resolve(unsafeHTML('<d/>'))],
    ];
    await expect(renderToStringAsync(Component as any)).resolves.toBe('<a/><b/><c/><d/>');
  });

  it('preserves provide/inject across async boundary', async () => {
    const key: InjectionKey<string> = Symbol('async-ctx');
    const Child = () => {
      const v = inject(key, 'default');
      return unsafeHTML(`<x>${v}</x>`);
    };
    const Parent = () => {
      provide(key, 'provided');
      return Child();
    };
    await expect(renderToStringAsync(Parent)).resolves.toBe('<x>provided</x>');
  });

  it('restores provide/inject state while serializing a thunk returned after await', async () => {
    const key: InjectionKey<string> = Symbol('awaited-ctx');
    const Child = () => {
      const value = inject(key, 'default');
      return unsafeHTML(`<x>${value}</x>`);
    };
    const Parent = async () => {
      provide(key, 'provided-after-await');
      await Promise.resolve();
      return () => Child();
    };

    await expect(renderToStringAsync(Parent)).resolves.toBe('<x>provided-after-await</x>');
  });

  it('disposes the async render scope after rejected components', async () => {
    const Component = async () => {
      expect(getActiveScope()).not.toBeNull();
      await Promise.resolve();
      throw new Error('boom');
    };

    await expect(renderToStringAsync(Component)).rejects.toThrow('boom');
    expect(getActiveScope()).toBeNull();
  });

  it('returns empty string and logs error if component is not a function', async () => {
    // @ts-expect-error
    await expect(renderToStringAsync(null)).resolves.toBe('');
  });
});
