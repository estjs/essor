import { afterEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@estjs/signals';
import { createSSRComponent, renderToString, ssrComponent } from '../../src/server/render';
import {
  For,
  Fragment,
  Portal,
  Show,
  Suspense,
  Transition,
  TransitionGroup,
  lazy,
} from '../../src/server/components';
import {
  createRenderState,
  createSSRContext,
  getSSRSelectValue,
  runWithRenderState,
  runWithSSRContext,
  withSSRSelectValue,
} from '../../src/server/state';
import { unsafeHTML } from '../../src/server/serialize';
import { ssrSelected } from '../../src/server/attrs';

afterEach(() => {
  vi.restoreAllMocks();
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('sSR built-in components', () => {
  it('wraps children as branded SSR nodes and stores Portal content in context', () => {
    expect(String(Fragment({ children: 'plain' }))).toBe('plain');
    expect(String(Transition({ children: 'plain' }))).toBe('plain');

    const context = createSSRContext();
    const portal = runWithSSRContext(context, () => Portal({ children: 'plain', target: '#x' }));
    expect(String(portal)).toBe('<!--teleport-anchor-->');
    expect(context.teleports['#x']).toBe('<!--teleport-start-->plain<!--teleport-end-->');
    expect(String(Portal({ disabled: true, children: 'inline', target: '#x' }))).toBe('inline');

    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const inline = runWithSSRContext(context, () =>
      Portal({ children: 'inline', target: {} as string }),
    );
    expect(String(inline)).toBe('inline');
    expect(warning).toHaveBeenCalled();
  });

  it('renders Show by boolean, function, signal, and array child values', () => {
    expect(String(Show({ when: true, children: () => 'yes' }))).toBe('yes');
    expect(String(Show({ when: false, children: () => 'yes', fallback: 'no' }))).toBe('no');
    expect(String(Show({ when: () => false, children: () => 'yes', fallback: 'no' }))).toBe('no');
    expect(String(Show({ when: signal(false), children: () => 'yes', fallback: 'no' }))).toBe('no');
    expect(String(Show({ when: true, children: ['one', 'two'] }))).toBe('onetwo');
    expect(String(Show({ when: true, children: ['single'] }))).toBe('single');
    expect(String(Show({ when: false, children: () => 'yes', fallback: () => 'lazy no' }))).toBe(
      'lazy no',
    );
    expect(
      String(
        Show({
          when: 'truthy',
          children: (value) => (typeof value === 'function' ? value() : 'wrong'),
        }),
      ),
    ).toBe('truthy');
    expect(String(Show({ when: true, keyed: true, children: (value) => String(value) }))).toBe(
      'true',
    );
  });

  it('renders For over arrays, getters, and signals with an empty fallback', () => {
    expect(String(For({ each: [1, 2], children: (item, index) => `${item}:${index()};` }))).toBe(
      '1:0;2:1;',
    );
    expect(String(For({ each: () => [1], children: (item) => `x${item}` }))).toBe('x1');
    expect(String(For({ each: signal([9]), children: (item) => String(item) }))).toBe('9');
    expect(String(For({ each: [], children: (item) => String(item), fallback: 'empty' }))).toBe(
      'empty',
    );
    expect(String(For({ each: [1], children: 'not a function' } as never))).toBe('');
  });

  it('passes select value through For and nested component SSR output', () => {
    const App = () => {
      const options = withSSRSelectValue('b', () =>
        For({
          each: ['a', 'b'],
          children: (value) =>
            ssrComponent(() => {
              const selected = getSSRSelectValue();
              return unsafeHTML(`<option${ssrSelected(selected, value)}>${value}</option>`);
            }),
        }),
      );
      return unsafeHTML(`<select>${String(options)}</select>`);
    };

    expect(renderToString(App)).toBe(
      '<select><option>a</option><option selected>b</option></select>',
    );
  });

  it('renders synchronous Suspense content and queues non-streaming pending work', () => {
    expect(String(Suspense({ children: null, fallback: 'fallback' }))).toBe('fallback');
    expect(String(Suspense({ children: 'ready', fallback: 'fallback' }))).toBe('ready');

    const state = createRenderState();
    const pending = Promise.resolve();
    const result = runWithRenderState(state, () =>
      Suspense({
        children: () => {
          state.pending.push(pending);
          return 'not ready';
        },
      }),
    );
    expect(String(result)).toBe('<!--$--><!--/-->');
    expect(state.pending).toEqual([pending]);
  });

  it('emits a streaming fallback and retries suspended content with request state', () => {
    const state = createRenderState();
    const pending = Promise.resolve();
    state.streaming = { nextId: 0, deferred: [], renderFallback: true };
    let suspended = true;
    const result = runWithRenderState(state, () =>
      Suspense({
        children: () => {
          if (suspended) {
            suspended = false;
            state.pending.push(pending);
            return '';
          }
          return unsafeHTML('<b>ready</b>');
        },
        fallback: unsafeHTML('<i>loading</i>'),
      }),
    );

    expect(String(result)).toBe('<!--$!s:s0--><i>loading</i><!--/-->');
    expect(state.streaming.deferred).toHaveLength(1);
    expect(state.streaming.deferred[0].render()).toBe('<b>ready</b>');
  });

  it('handles streaming retries, omitted fallbacks, and nullish list sources', () => {
    const state = createRenderState();
    state.streaming = { nextId: 0, deferred: [], renderFallback: false };
    const pending = Promise.resolve();
    const retry = Promise.resolve();
    const result = runWithRenderState(state, () =>
      Suspense({
        children: () => {
          state.pending.push(pending);
          return 'retrying';
        },
        fallback: 'not emitted',
      }),
    );

    expect(String(result)).toBe('<!--$!s:s0--><!--/-->');
    expect(state.streaming.deferred).toHaveLength(1);
    state.pending = [];
    const boundary = state.streaming.deferred[0]!;
    boundary.promises[0] = retry;
    expect(boundary.render()).toBeNull();

    expect(String(For({ each: signal(null as unknown as number[]), children: String }))).toBe('');
    expect(String(For({ each: () => null as unknown as number[], children: String }))).toBe('');
  });

  it('preloads lazy components once and renders the resolved component in an SSR pass', async () => {
    const module = deferred<() => unknown>();
    const loader = vi.fn(() => module.promise);
    const Async = lazy(loader);
    const first = Async.preload();
    expect(Async.preload()).toBe(first);
    module.resolve(() => unsafeHTML('<b>ready</b>'));
    await expect(first).resolves.toBeTypeOf('function');
    expect(loader).toHaveBeenCalledOnce();
    await expect(Async.preload()).resolves.toBeTypeOf('function');

    const NotLoaded = lazy(() => Promise.resolve(() => 'unused'));
    expect(() => NotLoaded({})).toThrow(/SSR render pass/);

    const state = createRenderState();
    const initial = runWithRenderState(state, () => Async({}));
    expect(String(initial)).toBe('<b>ready</b>');
    expect(createSSRComponent(() => initial)).toBe('<b>ready</b>');
  });

  it('records lazy load failures on the request and rethrows them on retry', async () => {
    const failure = new Error('lazy failed');
    const Async = lazy(() => Promise.reject(failure));
    const state = createRenderState();
    const initial = runWithRenderState(state, () => Async({}));
    expect(String(initial)).toBe('');
    await Promise.all(state.pending);
    expect(() => runWithRenderState(state, () => Async({}))).toThrow(failure);
  });

  it('rejects a lazy loader that does not resolve to a component', async () => {
    const Invalid = lazy(() => Promise.resolve({ default: 3 }) as never);
    await expect(Invalid.preload()).rejects.toThrow('lazy() loader must resolve to a component.');
  });
});

describe('server/components/For', () => {
  it('renders an array of items', () => {
    expect(
      String(
        For({
          each: ['a', 'b', 'c'],
          children: (item, i) => unsafeHTML(`<li>${i()}:${item}</li>`),
        }),
      ),
    ).toBe('<li>0:a</li><li>1:b</li><li>2:c</li>');
  });

  it('unwraps signals as input', () => {
    const items = signal([1, 2]);
    expect(
      String(For({ each: items as any, children: (item: number) => unsafeHTML(`<i>${item}</i>`) })),
    ).toBe('<i>1</i><i>2</i>');
  });

  it('unwraps getter functions as input', () => {
    expect(
      String(
        For({
          each: () => ['x'],
          children: (item) => unsafeHTML(`<i>${item}</i>`),
        }),
      ),
    ).toBe('<i>x</i>');
  });

  it('renders fallback when list is empty', () => {
    expect(
      String(
        For({
          each: [],
          children: () => unsafeHTML('<li/>'),
          fallback: unsafeHTML('<empty/>'),
        }),
      ),
    ).toBe('<empty/>');
  });

  it('renders fallback when each is nullish', () => {
    expect(
      String(
        For({
          each: null as any,
          children: () => unsafeHTML('<li/>'),
          fallback: 'none',
        }),
      ),
    ).toBe('none');
  });

  it('returns empty string when no children render fn provided', () => {
    expect(
      String(
        For({
          each: [1],
          children: undefined as any,
        }),
      ),
    ).toBe('');
  });

  it('supports nested arrays returned by render fn', () => {
    expect(
      String(
        For({
          each: ['a', 'b'],
          children: (item) => [unsafeHTML(`<i>${item}`), unsafeHTML(`</i>`)],
        }),
      ),
    ).toBe('<i>a</i><i>b</i>');
  });

  it('renders SSR TransitionGroup with valid custom tag and falls back to div', () => {
    expect(
      String(
        TransitionGroup({
          tag: 'ul',
          each: ['a', 'b'],
          children: (item) => unsafeHTML(`<li>${item}</li>`),
        }),
      ),
    ).toBe('<ul><li>a</li><li>b</li></ul>');

    expect(
      String(
        TransitionGroup({
          tag: 'bad tag!',
          each: ['x'],
          children: (item) => unsafeHTML(`<span>${item}</span>`),
        }),
      ),
    ).toBe('<div><span>x</span></div>');
  });
});
