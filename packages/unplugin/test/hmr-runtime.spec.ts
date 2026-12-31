import { createApp, insert } from 'essor';
import { describe, expect, it, vi } from 'vitest';
import { applyUpdate, createHMRComponent, hmrAccept } from '../src/hmrRuntime';

interface HMRComponent {
  (): Node | string;
  __hmrId?: string;
  __signature?: string;
}

function makeComp(id: string, signature: string, text: string): HMRComponent {
  const component = (() => {
    const node = document.createElement('span');
    node.textContent = text;
    return node;
  }) as HMRComponent;
  component.__hmrId = id;
  component.__signature = signature;
  return component;
}

function mountTracked(component: HMRComponent) {
  const container = document.createElement('div');
  const app = createApp(() => {
    const root = document.createElement('section');
    insert(root, createHMRComponent(component, {}));
    return root;
  }, container);
  return { app, container };
}

describe('hMR runtime', () => {
  it('mounts untracked components through the real Essor app', () => {
    const container = document.createElement('div');
    const app = createApp(() => createHMRComponent(() => 'plain', {}), container);

    expect(container.textContent).toBe('plain');
    app?.unmount();
    expect(container.textContent).toBe('');
  });

  it('updates root implementation once', () => {
    const id = 'root-update-test-id';
    const container = document.createElement('div');
    const app = createApp(createHMRComponent(makeComp(id, 'sig-1', 'v1')), container);
    let renders = 0;
    const updated = (() => {
      renders++;
      return 'v2';
    }) as HMRComponent;
    updated.__hmrId = id;
    updated.__signature = 'sig-2';

    expect(container.textContent).toBe('v1');
    expect(applyUpdate([updated])).toBe(false);
    expect(container.textContent).toBe('v2');
    expect(renders).toBe(1);

    app?.unmount();
  });

  it('replaces live DOM when the component signature changes', () => {
    const id = 'update-test-id';
    const mounted = mountTracked(makeComp(id, 'sig-1', 'v1'));
    expect(mounted.container.textContent).toBe('v1');

    expect(applyUpdate([makeComp(id, 'sig-2', 'v2')])).toBe(false);
    expect(mounted.container.textContent).toBe('v2');

    mounted.app?.unmount();
    expect(mounted.container.textContent).toBe('');
  });

  it('uses the latest registered implementation for an older component reference', () => {
    const id = 'latest-instance-test-id';
    const mounted = mountTracked(makeComp(id, 'sig-1', 'v1'));
    applyUpdate([makeComp(id, 'sig-2', 'v2')]);
    mounted.app?.unmount();

    const next = mountTracked(makeComp(id, 'sig-1', 'stale'));
    expect(next.container.textContent).toBe('v2');
    next.app?.unmount();
  });

  it('does not update a disposed component', () => {
    const id = 'disposed-component-test-id';
    const mounted = mountTracked(makeComp(id, 'sig-1', 'v1'));
    mounted.app?.unmount();

    expect(applyUpdate([makeComp(id, 'sig-2', 'v2')])).toBe(false);
    expect(mounted.container.textContent).toBe('');
  });

  it('ignores empty and non-component registries', () => {
    expect(applyUpdate([])).toBe(false);
    expect(applyUpdate([undefined, null, {}, 1] as any)).toBe(false);
  });

  it('emits updated component ids after a live update', () => {
    const id = 'event-test-id';
    const mounted = mountTracked(makeComp(id, 'sig-1', 'v1'));
    const onUpdate = vi.fn();
    addEventListener('essor:hmr-update', onUpdate);
    try {
      applyUpdate([makeComp(id, 'sig-2', 'v2')]);
    } finally {
      removeEventListener('essor:hmr-update', onUpdate);
      mounted.app?.unmount();
    }

    expect(onUpdate).toHaveBeenCalledOnce();
    expect((onUpdate.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ updatedIds: [id] });
  });

  it('requests a reload when mounting an updated implementation fails', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = 'failed-update-test-id';
    const mounted = mountTracked(makeComp(id, 'sig-1', 'v1'));
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });
    const broken = (() => {
      throw new Error('mount failed');
    }) as HMRComponent;
    broken.__hmrId = id;
    broken.__signature = 'sig-2';

    try {
      expect(hmrAccept('vite', { data: { 'essor-hmr': [] } }, [broken])).toBe(true);
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      mounted.app?.unmount();
      errorSpy.mockRestore();
    }
  });

  it('stores and applies Vite module state', () => {
    const id = 'vite-app-id';
    const first = makeComp(id, 'sig-1', 'v1');
    const next = makeComp(id, 'sig-2', 'v2');
    const mounted = mountTracked(first);
    const hot = { accept: vi.fn(), data: {} as Record<string, unknown> };

    expect(hmrAccept('vite', hot, [first])).toBe(true);
    expect(hot.data['essor-hmr']).toEqual([first]);
    expect(hmrAccept('vite', hot, [next])).toBe(true);
    expect(mounted.container.textContent).toBe('v2');
    expect(hot.accept).not.toHaveBeenCalled();

    mounted.app?.unmount();
  });

  it('registers Webpack acceptance and restores the saved registry', () => {
    const id = 'webpack-app-id';
    const first = makeComp(id, 'sig-1', 'v1');
    const next = makeComp(id, 'sig-2', 'v2');
    const mounted = mountTracked(first);
    const hot = { accept: vi.fn(), dispose: vi.fn(), data: { 'essor-hmr': [first] } };

    expect(hmrAccept('webpack5', hot, [next])).toBe(true);
    expect(hot.accept).toHaveBeenCalledOnce();
    expect(mounted.container.textContent).toBe('v2');
    const data: Record<string, unknown> = {};
    hot.dispose.mock.calls[0]?.[0]?.(data);
    expect(data['essor-hmr']).toEqual([next]);

    mounted.app?.unmount();
  });

  it('accepts standard module callbacks and invalidates missing modules', () => {
    let acceptModule: ((module: any) => void) | undefined;
    const hot = {
      accept: vi.fn((callback) => {
        acceptModule = callback;
      }),
      dispose: vi.fn(),
      invalidate: vi.fn(),
      data: {},
    };
    const id = 'standard-app-id';
    const mounted = mountTracked(makeComp(id, 'sig-1', 'v1'));

    expect(hmrAccept('other', hot, [])).toBe(true);
    acceptModule?.({ __$registry$__: [makeComp(id, 'sig-2', 'v2')] });
    expect(mounted.container.textContent).toBe('v2');
    acceptModule?.(null);
    expect(hot.invalidate).toHaveBeenCalledOnce();

    mounted.app?.unmount();
  });

  it('falls back when a bundler rejects the acceptance callback', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const hot = {
      accept: vi.fn(() => {
        throw new Error('unsupported');
      }),
      dispose: vi.fn(),
    };

    expect(hmrAccept('other', hot, [])).toBe(true);
    expect(hot.accept).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledOnce();

    warnSpy.mockRestore();
  });

  it('returns false without a hot module object or registry', () => {
    expect(hmrAccept('vite', undefined, [])).toBe(false);
    expect(hmrAccept('vite', { data: {} }, undefined)).toBe(false);
  });

  it('extracts HMR components from named exports when __$registry$__ is absent and refreshes unmounted entries', () => {
    let acceptModule: ((mod: any) => void) | undefined;
    const hot = {
      accept: vi.fn((cb: (mod: any) => void) => {
        acceptModule = cb;
      }),
      dispose: vi.fn(),
      invalidate: vi.fn(),
      data: {},
    };
    const id = 'named-export-app';
    const first = mountTracked(makeComp(id, 'sig-1', 'v1'));
    first.app?.unmount();

    const second = mountTracked(makeComp(id, 'sig-2', 'v2'));
    expect(second.container.textContent).toBe('v2');

    expect(hmrAccept('other', hot, [])).toBe(true);
    acceptModule?.({ App: makeComp(id, 'sig-3', 'v3'), helper: () => {} });
    expect(second.container.textContent).toBe('v3');
    second.app?.unmount();
  });
});
