import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, effect, getCurrentScope, signal } from '@estjs/signals';
import { onDestroy, onMount, provide } from '../src/scope';
import {
  type Scope,
  createScope,
  disposeScope,
  getActiveScope,
  runWithScope,
  setActiveScope,
} from '../src/scope';
import { createApp } from '../src/renderer';
import { createComponent } from '../src/component';
import { child, memoEffect, next, template } from '../src/dom';
import { insert } from '../src/insert';
import { patchAttr } from '../src/patch';
describe('scope effectScope bridge', () => {
  afterEach(() => {
    setActiveScope(null);
  });

  it('activates the scope effectScope during runWithScope and restores the previous scope afterwards', () => {
    const parent = createScope(null);
    const child = createScope(parent);

    setActiveScope(parent);

    expect(getCurrentScope()).toBe(parent.effectScope);

    runWithScope(child, () => {
      expect(getActiveScope()).toBe(child);
      expect(getCurrentScope()).toBe(child.effectScope);
    });

    expect(getActiveScope()).toBe(parent);
    expect(getCurrentScope()).toBe(parent.effectScope);

    disposeScope(child);
    disposeScope(parent);
  });

  it('stops child-scope effects and computed values without stopping parent-scope effects', () => {
    const parent = createScope(null);
    const child = createScope(parent);
    const count = signal(0);
    let parentRuns = 0;
    let childRuns = 0;
    let childComputedRuns = 0;

    runWithScope(parent, () => {
      effect(() => {
        parentRuns++;
        count.value;
      });
    });

    runWithScope(child, () => {
      const doubled = computed(() => {
        childComputedRuns++;
        return count.value * 2;
      });

      effect(() => {
        childRuns++;
        doubled.value;
      });
    });

    expect(parentRuns).toBe(1);
    expect(childRuns).toBe(1);
    expect(childComputedRuns).toBe(1);

    count.value = 1;
    expect(parentRuns).toBe(2);
    expect(childRuns).toBe(2);

    disposeScope(child);
    count.value = 2;

    expect(parentRuns).toBe(3);
    expect(childRuns).toBe(2);

    disposeScope(parent);
    count.value = 3;

    expect(parentRuns).toBe(3);
    expect(childRuns).toBe(2);
    expect(childComputedRuns).toBeGreaterThan(0);
  });

  it('parent link is severed after disposal completes (SCOPE-01)', () => {
    const parent = createScope(null);
    let scopedChild!: Scope;
    runWithScope(parent, () => {
      scopedChild = createScope();
    });
    disposeScope(scopedChild);
    expect(scopedChild.parent).toBeNull();
    expect(scopedChild.isDestroyed).toBe(true);
    disposeScope(parent);
  });

  it('disposes the whole scope tree even when reactive cleanup throws', () => {
    const parent = createScope(null);
    const failing = createScope(parent);
    const sibling = createScope(parent);
    const failure = new Error('child cleanup failed');
    const parentDestroyed = vi.fn();
    const siblingDestroyed = vi.fn();

    runWithScope(parent, () => {
      onDestroy(parentDestroyed);
      effect(() => () => {
        throw new Error('parent cleanup failed');
      });
    });
    runWithScope(failing, () => {
      provide('value', 1);
      effect(() => () => {
        throw failure;
      });
    });
    runWithScope(sibling, () => onDestroy(siblingDestroyed));

    expect(() => disposeScope(parent)).toThrow(failure);
    expect(siblingDestroyed).toHaveBeenCalledOnce();
    expect(parentDestroyed).toHaveBeenCalledOnce();
    expect(failing.parent).toBeNull();
    expect(failing.provides).toBeNull();
    expect(sibling.parent).toBeNull();
    expect((parent as any).children ?? []).toHaveLength(0);
    expect(parent.effectScope.active).toBe(false);
    expect(() => disposeScope(parent)).not.toThrow();
  });

  it('syncs setActiveScope with the active effectScope for direct stack manipulation', () => {
    const scope = createScope(null);
    const count = signal(0);
    let runs = 0;

    setActiveScope(scope);

    expect(getCurrentScope()).toBe(scope.effectScope);

    effect(() => {
      runs++;
      count.value;
    });

    setActiveScope(null);

    expect(runs).toBe(1);
    expect(getCurrentScope()).toBeUndefined();

    count.value = 1;
    expect(runs).toBe(2);

    disposeScope(scope);
    count.value = 2;

    expect(runs).toBe(2);
  });
  it('does not re-trigger after the child scope is disposed', () => {
    const heroBranchTemplate = template(
      '<div class="mx-auto h-270px flex justify-center"><img class="w-full"></div>',
    );
    const heroTemplate = template('<div class="mx-auto px-10 pb-16 pt-20"><!></div>');
    const appTemplate = template(
      '<main><button>toggle hero</button><button>toggle hero image</button><!></main>',
    );

    let effectRuns = 0;
    let srcPatches = 0;
    let altPatches = 0;
    let childScope: Scope | null = null;

    const HomeHero = (props: { hero: { image: { src: string; alt: string } } }) => {
      childScope = getActiveScope();

      effect(() => {
        effectRuns++;
        props.hero.image;
      });

      const root = heroTemplate() as HTMLDivElement;
      const anchor = child(root) as Node;

      insert(
        root,
        () =>
          props.hero.image &&
          (() => {
            const branch = heroBranchTemplate() as HTMLDivElement;
            const image = child(branch) as HTMLImageElement;

            memoEffect((prev: { src?: string }) => {
              const nextSrc = props.hero.image.src;
              if (nextSrc !== prev.src) {
                srcPatches++;
                patchAttr(image, 'src', prev.src, (prev.src = nextSrc));
              }
              return prev;
            }, {});

            memoEffect((prev: { alt?: string }) => {
              const nextAlt = props.hero.image.alt;
              if (nextAlt !== prev.alt) {
                altPatches++;
                patchAttr(image, 'alt', prev.alt, (prev.alt = nextAlt));
              }
              return prev;
            }, {});

            return branch;
          })(),
        anchor,
      );

      return root;
    };
    const $flag = signal(false);
    const $hero = signal({ image: { src: 'url1', alt: 'hero' } });

    const App = () => {
      return (() => {
        const root = appTemplate() as HTMLElement;
        const firstButton = child(root);
        const secondButton = next(firstButton, 1);
        const anchor = next(secondButton, 1) as Node;

        insert(
          root,
          () =>
            $flag.value &&
            createComponent(HomeHero, {
              get hero() {
                return $hero.value;
              },
            }),
          anchor,
        );

        return root;
      })();
    };

    const container = document.createElement('div');
    document.body.appendChild(container);

    const app = createApp(App, container);

    try {
      expect(app).toBeTruthy();
      expect(container.querySelector('img')).toBeNull();
      expect(effectRuns).toBe(0);
      expect(srcPatches).toBe(0);
      expect(altPatches).toBe(0);

      $flag.value = true;

      expect(childScope).not.toBeNull();
      expect(effectRuns).toBe(1);
      expect(srcPatches).toBe(1);
      expect(altPatches).toBe(1);
      expect(container.querySelector('img')?.getAttribute('src')).toBe('url1');
      expect(container.querySelector('img')?.getAttribute('alt')).toBe('hero');

      $flag.value = false;

      expect(container.querySelector('img')).toBeNull();

      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };

      expect(effectRuns).toBe(1);
      expect(srcPatches).toBe(1);
      expect(altPatches).toBe(1);
      expect(container.querySelector('img')).toBeNull();

      $flag.value = true;

      expect(effectRuns).toBe(2);
      expect(srcPatches).toBe(2);
      expect(altPatches).toBe(2);

      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };

      expect(effectRuns).toBe(7);
      expect(srcPatches).toBe(7);
      expect(altPatches).toBe(7);

      $flag.value = false;

      expect(container.querySelector('img')).toBeNull();

      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };
      $hero.value.image = { src: 'url2', alt: 'hero222' };

      expect(effectRuns).toBe(7);
      expect(srcPatches).toBe(7);
      expect(altPatches).toBe(7);
    } finally {
      app?.unmount();
    }
  });

  it('warns when lifecycle hooks are registered outside a scope and handles mounted-scope errors', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      onMount(() => {});
      onDestroy(() => {});
      expect(errSpy).toHaveBeenCalledTimes(2);

      const scope = createScope(null);
      scope.isMounted = true;
      runWithScope(scope, () => {
        onMount(() => {
          throw new Error('sync mount boom');
        });
        onMount(() => Promise.reject(new Error('async mount boom')));
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(errSpy.mock.calls.length).toBeGreaterThanOrEqual(4);
      disposeScope(scope);
    } finally {
      errSpy.mockRestore();
    }
  });
});
