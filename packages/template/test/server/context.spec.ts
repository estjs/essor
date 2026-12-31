import { afterEach, describe, expect, it, vi } from 'vitest';

type ContextModule = typeof import('../../src/server/state');

async function loadContextWithoutAsyncLocalStorage(
  getBuiltinModule?: (id: string) => { AsyncLocalStorage?: unknown },
): Promise<ContextModule> {
  const originalProcess = globalThis.process;
  vi.resetModules();
  vi.stubGlobal('process', { getBuiltinModule });
  try {
    return await import('../../src/server/state');
  } finally {
    vi.stubGlobal('process', originalProcess);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('sSR render state context', () => {
  it.each([
    ['missing API', undefined],
    ['missing AsyncLocalStorage', () => ({})],
    [
      'throwing builtin lookup',
      () => {
        throw new Error('unavailable');
      },
    ],
  ])('uses and restores the synchronous state when Node storage is %s', async (_label, lookup) => {
    const context = await loadContextWithoutAsyncLocalStorage(lookup);
    const ssrContext = context.createSSRContext();
    const state = context.createRenderState(ssrContext);

    expect(Object.getPrototypeOf(ssrContext.teleports)).toBeNull();
    expect(context.getRenderState()).toBeNull();
    expect(context.getSSRContext()).toBeNull();
    expect(context.getSSRSelectValue()).toBeUndefined();

    expect(context.runWithRenderState(state, () => context.getRenderState())).toBe(state);
    expect(context.getSSRContext()).toBeNull();

    expect(context.runWithSSRContext(ssrContext, () => context.getSSRContext())).toBe(ssrContext);
    expect(context.getRenderState()).toBeNull();
  });

  it('restores nested select values and render state when callbacks return or throw', async () => {
    const context = await loadContextWithoutAsyncLocalStorage(() => ({}));
    const state = context.createRenderState();

    expect(context.withSSRSelectValue('outside', () => 'outside')).toBe('outside');
    expect(context.getSSRSelectValue()).toBeUndefined();

    context.runWithRenderState(state, () => {
      expect(
        context.withSSRSelectValue('parent', () => {
          expect(context.getSSRSelectValue()).toBe('parent');
          return context.withSSRSelectValue('child', () => context.getSSRSelectValue());
        }),
      ).toBe('child');
      expect(context.getSSRSelectValue()).toBeUndefined();

      expect(() =>
        context.withSSRSelectValue('temporary', () => {
          throw new Error('render failed');
        }),
      ).toThrow('render failed');
      expect(context.getSSRSelectValue()).toBeUndefined();
    });

    expect(context.getRenderState()).toBeNull();
    expect(() =>
      context.runWithRenderState(state, () => {
        throw new Error('state failed');
      }),
    ).toThrow('state failed');
    expect(context.getRenderState()).toBeNull();
  });
});
