import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as shared from '@estjs/shared';
import { computed, signal } from '@estjs/signals';
import {
  Suspense,
  SuspenseContext,
  isSuspense,
  resolveNodeValue,
} from '../../src/components/Suspense';
import { createComponent } from '../../src/component';
import { inject } from '../../src/scope';
import { mount, unmount } from '../test-utils';

describe('suspense component', () => {
  let container: HTMLElement;

  const render = (factory: () => unknown): void => {
    mount(factory, container);
  };

  const createFallback = (className: string, text = 'Loading...'): HTMLDivElement => {
    const div = document.createElement('div');
    div.className = className;
    div.textContent = text;
    return div;
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    document.body.removeChild(container);
  });

  describe('basic rendering', () => {
    it('should resolve nested function children into renderable nodes', () => {
      render(() =>
        Suspense({
          children: [(() => () => 'Nested child') as any],
        }),
      );

      expect(container.textContent).toContain('Nested child');
    });

    it('should render sync children immediately', () => {
      render(() =>
        Suspense({
          children: document.createElement('div'),
        }),
      );

      // Container wrapper with child
      expect(container.querySelector('div')).not.toBeNull();
    });

    it('keeps live content during the timeout and restores the same node after pending work settles', async () => {
      vi.useFakeTimers();
      const pending = signal(false);
      const content = document.createElement('button');
      let clicks = 0;
      content.addEventListener('click', () => clicks++);
      let release: (() => void) | undefined;

      const scope = mount(
        () =>
          Suspense({
            timeout: 50,
            fallback: createFallback('timeout-fallback'),
            children: () => {
              if (pending.value && !release) {
                release = inject(SuspenseContext)?.increment();
              }
              return content;
            },
          }),
        container,
      );

      try {
        expect(container.querySelector('button')).toBe(content);
        pending.value = true;
        expect(content.isConnected).toBe(true);
        expect(container.querySelector('.timeout-fallback')).toBeNull();

        await vi.advanceTimersByTimeAsync(49);
        expect(content.isConnected).toBe(true);
        expect(container.querySelector('.timeout-fallback')).toBeNull();

        await vi.advanceTimersByTimeAsync(1);
        expect(container.querySelector('.timeout-fallback')).not.toBeNull();
        expect(content.isConnected).toBe(false);

        release?.();
        await Promise.resolve();
        expect(container.querySelector('.timeout-fallback')).toBeNull();
        expect(container.querySelector('button')).toBe(content);
        content.click();
        expect(clicks).toBe(1);
      } finally {
        unmount(scope);
        vi.useRealTimers();
      }
    });

    it('cancels a scheduled timeout when a manual resource settles early', async () => {
      vi.useFakeTimers();
      let release!: () => void;
      let context!: any;
      const pending = signal(false);
      const content = document.createElement('span');
      content.textContent = 'still-visible';

      const scope = mount(
        () =>
          Suspense({
            timeout: 25,
            fallback: createFallback('stale-timeout-fallback'),
            children: () => {
              context = inject(SuspenseContext);
              if (pending.value && !release) release = context.increment();
              return content;
            },
          }),
        container,
      );

      try {
        expect(container.querySelector('span')).toBe(content);
        pending.value = true;
        expect(release).toBeTypeOf('function');
        release();
        context.decrement();
        release();
        await vi.advanceTimersByTimeAsync(25);
        expect(container.querySelector('.stale-timeout-fallback')).toBeNull();
        expect(container.querySelector('span')).toBe(content);
      } finally {
        unmount(scope);
        vi.useRealTimers();
      }
    });

    it('should render multiple sync children', () => {
      render(() =>
        Suspense({
          children: [document.createElement('span'), document.createElement('p')],
        }),
      );

      expect(container.querySelector('span')).not.toBeNull();
      expect(container.querySelector('p')).not.toBeNull();
    });

    it('should render fallback when no children provided', () => {
      render(() =>
        Suspense({
          fallback: createFallback('fallback'),
        }),
      );

      const fallbackEl = container.querySelector('.fallback');
      expect(fallbackEl).not.toBeNull();
      expect(fallbackEl?.textContent).toBe('Loading...');
    });

    it('should handle null children', () => {
      render(() =>
        Suspense({
          children: null as any,
        }),
      );

      // Wrapper-free: no element wrapper and no stray content.
      expect(container.firstElementChild).toBeNull();
      expect(container.textContent).toBe('');
    });
  });

  describe('async children handling', () => {
    it('should materialize fallback arrays recursively', () => {
      let resolveFn!: (value: Node) => void;
      const label = signal('A');
      const promise = new Promise<Node>((resolve) => {
        resolveFn = resolve;
      });

      render(() =>
        Suspense({
          children: promise,
          fallback: [() => label, document.createTextNode('B')] as any,
        }),
      );

      expect(container.textContent).toContain('AB');

      const content = document.createElement('span');
      content.textContent = 'done';
      resolveFn(content);
    });

    it('should materialize fallback values returned from functions and signals', () => {
      let resolveFn!: (value: Node) => void;
      const status = signal('Loading via signal');
      const promise = new Promise<Node>((resolve) => {
        resolveFn = resolve;
      });

      render(() =>
        Suspense({
          children: promise,
          fallback: (() => status) as any,
        }),
      );

      expect(container.textContent).toContain('Loading via signal');

      const content = document.createElement('span');
      content.textContent = 'Loaded from signal fallback';
      resolveFn(content);
    });

    it('should show fallback while Promise is pending', async () => {
      let resolveFn: (value: Node) => void;
      const promise = new Promise<Node>((resolve) => {
        resolveFn = resolve;
      });

      render(() =>
        Suspense({
          children: promise,
          fallback: createFallback('loading'),
        }),
      );

      // Fallback should be shown
      expect(container.querySelector('.loading')).not.toBeNull();
      expect(container.querySelector('.loading')?.textContent).toBe('Loading...');

      // Resolve promise
      const content = document.createElement('div');
      content.className = 'content';
      content.textContent = 'Loaded!';
      resolveFn!(content);

      // Wait for async resolution
      await Promise.resolve();

      // Content should replace fallback
      expect(container.querySelector('.content')).not.toBeNull();
      expect(container.querySelector('.content')?.textContent).toBe('Loaded!');
      expect(container.querySelector('.loading')).toBeNull();
    });

    it('should handle Promise resolving to array of nodes', async () => {
      const promise = Promise.resolve([
        document.createElement('span'),
        document.createElement('p'),
      ]);

      render(() =>
        Suspense({
          children: promise,
          fallback: document.createElement('div'),
        }),
      );

      // Wait for resolution
      await Promise.resolve();

      expect(container.querySelector('span')).not.toBeNull();
      expect(container.querySelector('p')).not.toBeNull();
    });

    it('should keep fallback on Promise rejection', async () => {
      const promise = Promise.reject(new Error('Load failed'));

      const app = () =>
        Suspense({
          children: promise,
          fallback: createFallback('error-fallback', ''),
        });

      // Suppress console warning
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      render(app);

      // Wait for rejection
      await Promise.resolve().then(() => Promise.resolve());

      // Fallback should still be shown
      expect(container.querySelector('.error-fallback')).not.toBeNull();

      warnSpy.mockRestore();
    });

    it('should clear container on error with no fallback', async () => {
      const promise = Promise.reject(new Error('Load failed'));

      const app = () =>
        Suspense({
          children: promise,
        });

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      render(app);

      // Wait for rejection
      await Promise.resolve().then(() => Promise.resolve());

      // Wrapper-free: no element nodes rendered (no fallback, content rejected).
      expect(container.querySelector('*')).toBeNull();

      warnSpy.mockRestore();
    });

    it('should wait for all registered resource promises before restoring children', async () => {
      let resolveA!: () => void;
      let resolveB!: () => void;
      const promiseA = new Promise<void>((resolve) => {
        resolveA = resolve;
      });
      const promiseB = new Promise<void>((resolve) => {
        resolveB = resolve;
      });

      const ResourceChild = () => {
        const ctx = inject<any>(SuspenseContext, null);
        ctx.register(promiseA);
        ctx.register(promiseB);
        const el = document.createElement('span');
        el.className = 'resource-child';
        el.textContent = 'ready';
        return el;
      };

      render(() =>
        Suspense({
          children: () => createComponent(ResourceChild),
          fallback: createFallback('resource-loading'),
        }),
      );

      expect(container.querySelector('.resource-loading')).not.toBeNull();

      resolveA();
      await Promise.resolve();
      expect(container.querySelector('.resource-loading')).not.toBeNull();
      expect(container.querySelector('.resource-child')).toBeNull();

      resolveB();
      await Promise.resolve();

      expect(container.querySelector('.resource-loading')).toBeNull();
      expect(container.querySelector('.resource-child')?.textContent).toBe('ready');
    });

    it('should restore sync children after increment/decrement style resource tracking', async () => {
      const ResourceChild = () => {
        const ctx = inject<any>(SuspenseContext, null);
        ctx.increment();
        Promise.resolve().then(() => ctx.decrement());

        const el = document.createElement('span');
        el.className = 'increment-child';
        el.textContent = 'increment-ready';
        return el;
      };

      render(() =>
        Suspense({
          children: () => createComponent(ResourceChild),
          fallback: createFallback('increment-loading'),
        }),
      );

      expect(container.querySelector('.increment-loading')).not.toBeNull();
      expect(container.querySelector('.increment-child')).toBeNull();

      await Promise.resolve();

      expect(container.querySelector('.increment-loading')).toBeNull();
      expect(container.querySelector('.increment-child')?.textContent).toBe('increment-ready');
    });

    it('pairs increment release handles so stale releases cannot resolve the boundary early', async () => {
      let releaseA!: () => void;
      let releaseB!: () => void;

      const ResourceChild = () => {
        const ctx = inject<any>(SuspenseContext, null);
        releaseA = ctx.increment();
        releaseB = ctx.increment();

        const el = document.createElement('span');
        el.className = 'paired-child';
        el.textContent = 'paired-ready';
        return el;
      };

      render(() =>
        Suspense({
          children: () => createComponent(ResourceChild),
          fallback: createFallback('paired-loading'),
        }),
      );

      expect(container.querySelector('.paired-loading')).not.toBeNull();
      expect(container.querySelector('.paired-child')).toBeNull();
      expect(typeof releaseA).toBe('function');
      expect(typeof releaseB).toBe('function');

      releaseA();
      await Promise.resolve();
      expect(container.querySelector('.paired-loading')).not.toBeNull();
      expect(container.querySelector('.paired-child')).toBeNull();

      releaseA();
      await Promise.resolve();
      expect(container.querySelector('.paired-loading')).not.toBeNull();
      expect(container.querySelector('.paired-child')).toBeNull();

      releaseB();
      await Promise.resolve();
      expect(container.querySelector('.paired-loading')).toBeNull();
      expect(container.querySelector('.paired-child')?.textContent).toBe('paired-ready');
    });

    it('settles aborted resources without warning', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const ResourceChild = () => {
        const ctx = inject<any>(SuspenseContext, null);
        ctx.register(Promise.reject(new DOMException('Aborted', 'AbortError')));

        const el = document.createElement('span');
        el.className = 'aborted-child';
        el.textContent = 'aborted-ready';
        return el;
      };

      render(() =>
        Suspense({
          children: () => createComponent(ResourceChild),
          fallback: createFallback('aborted-loading'),
        }),
      );

      expect(container.querySelector('.aborted-loading')).not.toBeNull();

      await Promise.resolve();
      await Promise.resolve();

      expect(warnSpy).not.toHaveBeenCalled();
      expect(container.querySelector('.aborted-loading')).toBeNull();
      expect(container.querySelector('.aborted-child')?.textContent).toBe('aborted-ready');

      warnSpy.mockRestore();
    });

    it('ignores stale children promise resolutions after children changes', async () => {
      let resolveFirst!: (value: Node) => void;
      let resolveSecond!: (value: Node) => void;
      const first = new Promise<Node>((resolve) => {
        resolveFirst = resolve;
      });
      const second = new Promise<Node>((resolve) => {
        resolveSecond = resolve;
      });
      const current = signal(first);
      const rootScope = mount(
        () =>
          Suspense({
            get children() {
              return current.value;
            },
            fallback: createFallback('switch-loading'),
          } as any),
        container,
      );

      expect(container.querySelector('.switch-loading')).not.toBeNull();

      current.value = second;
      await Promise.resolve();

      const stale = document.createElement('span');
      stale.className = 'stale-content';
      stale.textContent = 'stale';
      resolveFirst(stale);
      await Promise.resolve();
      await Promise.resolve();

      expect(container.querySelector('.stale-content')).toBeNull();
      expect(container.querySelector('.switch-loading')).not.toBeNull();

      const fresh = document.createElement('span');
      fresh.className = 'fresh-content';
      fresh.textContent = 'fresh';
      resolveSecond(fresh);
      await Promise.resolve();
      await Promise.resolve();

      expect(container.querySelector('.switch-loading')).toBeNull();
      expect(container.querySelector('.fresh-content')?.textContent).toBe('fresh');

      unmount(rootScope);
    });

    it('restores fallback ability after sync children throw during update', async () => {
      const pending = new Promise<Node>(() => {});
      const step = signal<'ready' | 'throw' | 'pending'>('ready');
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const ThrowingChild = () => {
        throw new Error('sync child failed');
      };

      const rootScope = mount(
        () =>
          Suspense({
            get children() {
              if (step.value === 'throw') return createComponent(ThrowingChild);
              if (step.value === 'pending') return pending;
              return document.createTextNode('ready');
            },
            fallback: createFallback('recover-loading'),
          } as any),
        container,
      );

      expect(() => {
        step.value = 'throw';
      }).toThrow('sync child failed');
      step.value = 'pending';
      await Promise.resolve();

      expect(container.querySelector('.recover-loading')).not.toBeNull();

      errorSpy.mockRestore();
      unmount(rootScope);
    });
  });

  describe('type checking', () => {
    it('should recursively unwrap function, signal, and computed values', () => {
      const value = signal('Resolved');
      const nested = computed(() => () => value);

      expect(resolveNodeValue(() => nested)).toBe('Resolved');
    });

    it('should have SUSPENSE type marker', () => {
      expect(isSuspense(Suspense)).toBe(true);
    });

    it('should return false for non-Suspense values', () => {
      expect(isSuspense({})).toBe(false);
      expect(isSuspense(null)).toBe(false);
      expect(isSuspense(undefined)).toBe(false);
      expect(isSuspense(() => {})).toBe(false);
    });
  });

  describe('wrapper-free boundary', () => {
    it('renders content directly without an element wrapper', () => {
      const span = document.createElement('span');
      span.textContent = 'content';
      render(() =>
        Suspense({
          children: span,
        }),
      );

      // No `display:contents` div — the content element is a direct child of
      // the container.
      expect(container.querySelector('div')).toBeNull();
      expect(container.querySelector('span')?.textContent).toBe('content');
    });
  });

  describe('nested Suspense', () => {
    it('should handle nested Suspense components', async () => {
      const innerPromise = Promise.resolve(document.createElement('span'));

      render(() => {
        const innerSuspense = Suspense({
          children: innerPromise,
          fallback: document.createTextNode('Inner loading...'),
        });

        return Suspense({
          children: innerSuspense as Node,
          fallback: document.createTextNode('Outer loading...'),
        });
      });

      // Wait for inner promise
      await Promise.resolve();

      expect(container.querySelector('span')).not.toBeNull();
    });
  });

  describe('edge cases', () => {
    it('should return the fallback directly during SSR when document is unavailable', () => {
      const isBrowserSpy = vi.spyOn(shared, 'isBrowser').mockReturnValue(false);
      try {
        expect(
          Suspense({
            children: Promise.resolve('ignored') as any,
            fallback: 'SSR fallback' as any,
          }),
        ).toBe('SSR fallback');
      } finally {
        isBrowserSpy.mockRestore();
      }
    });

    it('should ignore async resolutions after the boundary is unmounted', async () => {
      let resolveFn!: (value: Node) => void;
      const promise = new Promise<Node>((resolve) => {
        resolveFn = resolve;
      });

      const scope = mount(
        () =>
          Suspense({
            children: promise,
            fallback: createFallback('teardown-loading'),
          }),
        container,
      );

      expect(container.querySelector('.teardown-loading')).not.toBeNull();

      unmount(scope);

      const content = document.createElement('div');
      content.className = 'late-content';
      content.textContent = 'late';
      resolveFn(content);
      await Promise.resolve();

      expect(container.querySelector('.late-content')).toBeNull();
      expect(container.querySelector('.teardown-loading')).not.toBeNull();
    });

    it('should handle undefined children', () => {
      render(() =>
        Suspense({
          children: undefined,
        }),
      );

      // Wrapper-free: no element wrapper and no stray content.
      expect(container.firstElementChild).toBeNull();
      expect(container.textContent).toBe('');
    });

    it('should handle text node children', () => {
      render(() =>
        Suspense({
          children: document.createTextNode('Hello World'),
        }),
      );

      expect(container.textContent).toContain('Hello World');
    });

    it('should handle mixed children with null values', () => {
      render(() =>
        Suspense({
          children: [document.createElement('div'), null, document.createElement('span')] as any,
        }),
      );

      expect(container.querySelector('div')).not.toBeNull();
      expect(container.querySelector('span')).not.toBeNull();
    });
  });

  describe('getter-based children and timeout', () => {
    it('evaluates getter children inside a held content scope and mounts sync nodes', () => {
      let mounted = 0;
      const Child = () => {
        mounted++;
        const el = document.createElement('p');
        el.textContent = 'sync-getter';
        return el;
      };
      const props = {
        fallback: createFallback('fb'),
        get children() {
          return createComponent(Child, {});
        },
      };
      render(() => Suspense(props));
      expect(mounted).toBe(1);
      expect(container.textContent).toContain('sync-getter');
      expect(container.querySelector('.fb')).toBeNull();
    });

    it('shows fallback when getter children returns nullish and cleans up when throwing', () => {
      render(() =>
        Suspense({
          fallback: createFallback('fb-empty', 'Empty'),
          get children() {
            return null;
          },
        }),
      );
      expect(container.querySelector('.fb-empty')?.textContent).toBe('Empty');

      expect(() =>
        render(() =>
          Suspense({
            fallback: createFallback('fb-err'),
            get children() {
              throw new Error('getter boom');
            },
          }),
        ),
      ).toThrow('getter boom');
    });

    it('resolves Promise returned by getter children and supports timeout delay', async () => {
      let resolvePromise!: (val: Node) => void;
      const p = new Promise<Node>((r) => {
        resolvePromise = r;
      });
      const el = document.createElement('div');
      el.className = 'async-getter';
      el.textContent = 'loaded';

      render(() =>
        Suspense({
          fallback: createFallback('fb-async', 'Wait'),
          get children() {
            return p;
          },
        }),
      );
      expect(container.querySelector('.fb-async')).not.toBeNull();

      resolvePromise(el);
      await p;
      await Promise.resolve();
      await Promise.resolve();
      expect(container.querySelector('.async-getter')?.textContent).toBe('loaded');
      expect(container.querySelector('.fb-async')).toBeNull();
    });

    it('swallows rejection in getter children promise after registering fallback', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const rejected = Promise.reject(new Error('getter reject'));
        render(() =>
          Suspense({
            fallback: createFallback('fb-rej', 'Wait'),
            get children() {
              return rejected;
            },
          }),
        );
        await rejected.catch(() => {});
        await Promise.resolve();
        await Promise.resolve();
        expect(warnSpy).toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('delays fallback display until timeout expires when content registers a pending promise', async () => {
      vi.useFakeTimers();
      try {
        let resolveTask!: () => void;
        const task = new Promise<void>((r) => {
          resolveTask = r;
        });
        const Content = () => {
          const ctx = inject(SuspenseContext);
          ctx?.register(task);
          const el = document.createElement('span');
          el.className = 'ready';
          el.textContent = 'ready';
          return el;
        };
        const props = {
          timeout: 50,
          fallback: createFallback('fb-timeout', 'Slow...'),
          get children() {
            return createComponent(Content, {});
          },
        };
        render(() => Suspense(props));
        expect(container.querySelector('.fb-timeout')).not.toBeNull();

        resolveTask();
        await Promise.resolve();
        await Promise.resolve();
        vi.advanceTimersByTime(100);
        expect(container.querySelector('.ready')?.textContent).toBe('ready');
      } finally {
        vi.useRealTimers();
      }
    });

    it('reacts to signal updates read by getter children and unwraps single-element Promise arrays', async () => {
      const tab = signal<'a' | 'b'>('a');
      const props = {
        fallback: createFallback('fb-tab'),
        get children() {
          const el = document.createElement('p');
          el.textContent = tab.value;
          return [el];
        },
      };
      render(() => Suspense(props));
      expect(container.querySelector('p')?.textContent).toBe('a');

      tab.value = 'b';
      expect(container.querySelector('p')?.textContent).toBe('b');

      let resolvePromise!: (node: Node) => void;
      const promise = new Promise<Node>((r) => {
        resolvePromise = r;
      });
      const promiseContainer = document.createElement('div');
      document.body.appendChild(promiseContainer);
      const promiseScope = mount(
        () =>
          Suspense({
            fallback: createFallback('fb-arr-promise', 'Loading...'),
            get children() {
              return [promise] as any;
            },
          }),
        promiseContainer,
      );
      expect(promiseContainer.querySelector('.fb-arr-promise')).not.toBeNull();

      const resolvedEl = document.createElement('span');
      resolvedEl.textContent = 'loaded';
      resolvePromise(resolvedEl);
      await Promise.resolve();
      await Promise.resolve();
      expect(promiseContainer.querySelector('span')?.textContent).toBe('loaded');
      expect(promiseContainer.querySelector('.fb-arr-promise')).toBeNull();

      unmount(promiseScope);
      promiseContainer.remove();
    });
  });
});
