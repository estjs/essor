import { afterEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@estjs/signals';
import { createApp } from '../src/renderer';
import { createComponent } from '../src/component';
import { insert } from '../src/insert';
import {
  ScopeNode,
  createScope,
  disposeScope,
  getActiveScope,
  holdMounts,
  onCleanup,
  onDestroy,
  onMount,
  releaseMounts,
  runWithScope,
  triggerMountHooks,
} from '../src/scope';
import { resetEnvironment } from './test-utils';

describe('lifecycle hooks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs guard errors when hooks are registered outside a scope', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    onMount(() => {});
    onDestroy(() => {});

    expect(errorSpy).toHaveBeenCalledTimes(2);
    expect(errorSpy.mock.calls[0]?.[0]).toContain('onMount() must be called within a scope');
    expect(errorSpy.mock.calls[1]?.[0]).toContain('onDestroy() must be called within a scope');
  });

  it('runs onMount immediately when the scope is already mounted', () => {
    const scope = createScope(null);
    scope.isMounted = true;
    const hook = vi.fn();

    runWithScope(scope, () => onMount(hook));

    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('holds child mount hooks until their owner releases the hold', () => {
    const owner = createScope(null);
    const child = createScope(owner);
    const mounted = vi.fn();
    runWithScope(child, () => onMount(mounted));

    holdMounts(owner);
    triggerMountHooks(child);
    expect(mounted).not.toHaveBeenCalled();

    releaseMounts(owner);
    expect(mounted).toHaveBeenCalledTimes(1);
    disposeScope(owner);
  });

  it('triggers queued mount hooks, clears them, and marks the scope as mounted', async () => {
    const scope = createScope(null);
    const syncHook = vi.fn();
    const asyncHook = vi.fn(async () => {});

    runWithScope(scope, () => {
      onMount(syncHook);
      onMount(asyncHook);
    });

    await triggerMountHooks(scope);

    expect(syncHook).toHaveBeenCalledTimes(1);
    expect(asyncHook).toHaveBeenCalledTimes(1);
    expect(scope.isMounted).toBe(true);
    expect(scope.onMount).toEqual([]);
  });

  it('reports async mount hook rejections', async () => {
    const scope = createScope(null);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    runWithScope(scope, () => {
      onMount(() => Promise.reject(new Error('boom')));
    });

    await triggerMountHooks(scope);

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[Essor error]: Scope('),
      expect.any(Error),
    );
  });

  it('executes registered destroy hooks during scope disposal', () => {
    const scope = createScope(null);
    const hook = vi.fn();

    runWithScope(scope, () => onDestroy(hook));
    disposeScope(scope);

    expect(hook).toHaveBeenCalledTimes(1);
  });
});

describe('late mount lifecycle properties', () => {
  it('mounts and cleans up dynamic children once across random toggle sequences', () => {
    let state = 0x71f0e2c3;
    const nextInt = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % max;
    };

    for (let run = 0; run < 50; run++) {
      const toggles = Array.from({ length: 1 + nextInt(40) }, () => nextInt(2) === 1);
      resetEnvironment();
      const container = document.createElement('div');
      document.body.appendChild(container);
      const visible = signal(false);
      let mounted = 0;
      let cleaned = 0;
      let attachedAtMount = true;
      let generation = 0;

      let rootScope: ScopeNode | null = null;

      try {
        const app = createApp(() => {
          rootScope = getActiveScope();
          const outlet = document.createElement('section');
          insert(outlet, () => {
            if (!visible.value) return null;
            const currentGeneration = ++generation;
            return createComponent(() => {
              const node = document.createElement('span');
              node.dataset.generation = String(currentGeneration);
              onMount(() => {
                mounted++;
                attachedAtMount &&= node.parentNode === outlet;
                onCleanup(() => cleaned++);
              });
              return node;
            });
          });
          return outlet;
        }, container);

        let active = false;
        let expectedMounts = 0;
        for (const next of toggles) {
          if (next && !active) {
            expectedMounts++;
          }
          visible.value = next;
          active = next;

          const rows = container.querySelectorAll('span');
          expect(rows).toHaveLength(active ? 1 : 0);
          expect(mounted).toBe(expectedMounts);
          expect(cleaned).toBe(expectedMounts - Number(active));
          expect(
            ((rootScope as ScopeNode | null)?.children ?? []).filter(
              (child) => child instanceof ScopeNode,
            ),
          ).toHaveLength(active ? 1 : 0);
        }

        app?.unmount();
        app?.unmount();
        expect(container.childNodes).toHaveLength(0);
        expect(cleaned).toBe(mounted);
        expect(attachedAtMount).toBe(true);
      } finally {
        container.remove();
      }
    }
  });
});
