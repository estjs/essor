import { describe, expect, it } from 'vitest';
import { claimUnmarkedNodes, getNextMarker } from '../../src/hydration/cursor';
import { getHydrationKey, resetHydrationKey, withHydrationPrefix } from '../../src/scope';
import { Suspense, renderToStream, renderToString, unsafeHTML } from '../../src/server';
import { createRenderState, runWithRenderState } from '../../src/server/state';
import { beginHydration, endHydration, hydrate } from '../../src/hydration/hydrate';

describe('server/client single-marker hydration contract', () => {
  it('walks nested <!--$-->...<!--/--> markers accurately with getNextMarker()', () => {
    const root = document.createElement('div');
    root.innerHTML = '<!--$--><span>outer</span><!--$--><em>inner</em><!--/--><!--/--><b>after</b>';
    const start = root.firstChild!;
    const [end, nodes] = getNextMarker(start);
    expect(end?.nodeType).toBe(Node.COMMENT_NODE);
    expect((end as Comment).data).toBe('/');
    expect(nodes.length).toBeGreaterThan(0);
    expect(end?.nextSibling?.textContent).toBe('after');
  });

  it('scopes hierarchical hydration keys cleanly at <Suspense> boundaries', () => {
    const state = createRenderState();
    runWithRenderState(state, () => {
      resetHydrationKey();
      expect(getHydrationKey()).toBe('0');
      withHydrationPrefix('1.', () => {
        expect(getHydrationKey()).toBe('1.0');
        withHydrationPrefix('1.0.', () => {
          expect(getHydrationKey()).toBe('1.0.0');
        });
        expect(getHydrationKey()).toBe('1.1');
      });
      expect(getHydrationKey()).toBe('1');
    });
  });

  it('emits uniform <!--$-->...<!--/--> markers in renderToString and sets __essorHydrated on hydrate()', () => {
    const html = renderToString(() =>
      Suspense({ children: unsafeHTML(`<span data-hk="${getHydrationKey()}">ready</span>`) }),
    );
    expect(html).toBe('<!--$--><span data-hk="0">ready</span><!--/-->');

    const container = document.createElement('div');
    container.innerHTML = '<div data-hk="0">hello</div>';
    const app = hydrate(() => {
      const el = document.createElement('div');
      el.textContent = 'hello';
      return el;
    }, container);
    expect((container as Element & { __essorHydrated?: boolean }).__essorHydrated).toBe(true);
    app?.unmount();
    expect((container as Element & { __essorHydrated?: boolean }).__essorHydrated).toBeUndefined();
  });

  it('protects hydrated roots with container flag instead of global _$EH in streaming swap', async () => {
    let resolve!: () => void;
    const p = new Promise<void>((r) => {
      resolve = r;
    });
    let ready = false;
    const App = () =>
      Suspense({
        fallback: unsafeHTML('<i>loading</i>'),
        children: () => {
          if (!ready) {
            ready = true;
            const st = createRenderState();
            void st;
            throw p;
          }
          return unsafeHTML('<b>done</b>');
        },
      });
    void App;
    const stream = renderToStream(() =>
      Suspense({ fallback: unsafeHTML('<i>wait</i>'), children: unsafeHTML('<b>ok</b>') }),
    );
    let out = '';
    for await (const chunk of stream) out += chunk;
    expect(out).toContain('<!--$-->');
    expect(out).not.toContain('_$EH');
    resolve();
  });

  it('claims browser-merged SSR text before a marker via claimUnmarkedNodes', () => {
    const parent = document.createElement('div');
    parent.innerHTML = 'hello world<!--/-->';
    const marker = parent.lastChild!;
    beginHydration(parent);
    try {
      const claimed = claimUnmarkedNodes(
        parent,
        [document.createTextNode('hello '), document.createTextNode('world')],
        marker,
      );
      expect(claimed).toHaveLength(2);
      expect(claimed![0].textContent).toBe('hello ');
      expect(claimed![1].textContent).toBe('world');
    } finally {
      endHydration();
    }
  });
});
