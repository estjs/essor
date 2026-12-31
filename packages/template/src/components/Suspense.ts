import { isArray, isBrowser, isFunction, isPromise, warn } from '@estjs/shared';
import { effect, isSignal, shallowSignal, untrack } from '@estjs/signals';
import {
  createScope,
  disposeScope,
  getActiveScope,
  getHydrationKey,
  holdMounts,
  onCleanup,
  provide,
  releaseMounts,
  runWithScope,
  withHydrationPrefix,
} from '../scope';
import { hydrationBridge } from '../hydration/bridge';
import { flattenNodes } from '../insert';
import { type AnyNode, SUSPENSE_COMPONENT } from '../constants';

export function resolveNodeValue(value: unknown): unknown {
  let current = value;
  while (isFunction(current)) current = (current as Function)();
  if (isSignal(current)) return resolveNodeValue((current as any).value);
  if (isArray(current)) return current.map((item) => resolveNodeValue(item));
  return current;
}

export interface SuspenseProps {
  children?: AnyNode | Promise<AnyNode>;
  fallback?: AnyNode;
  timeout?: number;
}

export const SuspenseContext = Symbol('SuspenseContext');

export interface SuspenseContextType {
  register: (promise: Promise<any>) => () => void;
  increment: () => () => void;
  decrement: () => void;
}

function isAbortError(error: unknown): boolean {
  return (
    !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError'
  );
}

function unwrapSinglePromise(value: unknown): unknown {
  if (isArray(value) && value.length === 1 && isPromise(value[0])) return value[0];
  return value;
}

const enum SuspenseState {
  Idle = 0,
  Fallback = 1,
  Content = 2,
}

/**
 * Classless Suspense boundary returning a Reactive Child thunk for `insert()`.
 * Preserves content nodes and scopes across fallback switches without extra
 * comment anchors or `onUpdate` / `childrenDesc?.get` workarounds.
 */
export function Suspense(props: SuspenseProps): () => AnyNode {
  if (!isBrowser()) {
    return (props.fallback ?? '') as unknown as () => AnyNode;
  }

  const owner = getActiveScope();
  const hydrationBoundaryKey = hydrationBridge.active ? getHydrationKey() : null;
  const withContentPrefix = <T>(fn: () => T): T =>
    hydrationBoundaryKey !== null && hydrationBridge.active
      ? withHydrationPrefix(`${hydrationBoundaryKey}.`, fn)
      : fn();
  const withFallbackPrefix = <T>(fn: () => T): T =>
    hydrationBoundaryKey !== null && hydrationBridge.active
      ? withHydrationPrefix(`${hydrationBoundaryKey}f.`, fn)
      : fn();
  const view = shallowSignal<AnyNode[]>([]);

  let state = SuspenseState.Idle;
  let mounted = true;
  let pending = 0;
  let mounting = false;
  let boundaryVersion = 0;
  let currentChildren: SuspenseProps['children'] | null = null;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  let contentScope: ReturnType<typeof createScope> | null = null;
  let contentNodes: AnyNode[] | null = null;
  let fallbackScope: ReturnType<typeof createScope> | null = null;
  let fallbackNodes: AnyNode[] | null = null;
  let parked = false;

  let resolved: AnyNode | AnyNode[] | null = null;
  let hasResolved = false;

  type PendingRelease = (() => void) & { active: boolean };
  let manualReleases: PendingRelease[] = [];

  const clearFallbackTimer = (): void => {
    if (fallbackTimer !== null) clearTimeout(fallbackTimer);
    fallbackTimer = null;
  };

  const hasFallbackProp = (): boolean => {
    const desc = Object.getOwnPropertyDescriptor(props, 'fallback');
    return !!desc?.get || props.fallback != null;
  };

  const mountFallback = (): void => {
    if (fallbackScope || !hasFallbackProp()) return;
    fallbackScope = createScope(owner);
    fallbackNodes = runWithScope(fallbackScope, () =>
      withFallbackPrefix(() => {
        const fb = props.fallback;
        if (fb == null) return [];
        const val = resolveNodeValue(fb);
        return val == null || val === false ? [] : flattenNodes(val);
      }),
    );
    view.value = fallbackNodes;
  };

  const disposeFallback = (): void => {
    if (fallbackScope) {
      disposeScope(fallbackScope);
      fallbackScope = null;
    }
    fallbackNodes = null;
  };

  const disposeContent = (): void => {
    if (contentScope) {
      disposeScope(contentScope);
      contentScope = null;
    }
    contentNodes = null;
    parked = false;
  };

  const showFallback = (): void => {
    if (state === SuspenseState.Fallback && (parked || fallbackScope || !hasFallbackProp())) {
      return;
    }
    if (mounting) return;

    const timeout = props.timeout ?? 0;
    if (pending > 0 && state === SuspenseState.Content && timeout > 0) {
      if (fallbackTimer === null) {
        const version = boundaryVersion;
        fallbackTimer = setTimeout(() => {
          fallbackTimer = null;
          if (!mounted || version !== boundaryVersion || pending === 0 || parked) return;
          parked = true;
          mountFallback();
          state = SuspenseState.Fallback;
        }, timeout);
      }
      return;
    }

    parked = true;
    mountFallback();
    state = SuspenseState.Fallback;
  };

  const mountContent = (children: AnyNode | AnyNode[]): void => {
    const scope = createScope(owner);
    holdMounts(scope);
    mounting = true;
    contentScope = scope;
    try {
      runWithScope(scope, () => {
        effect(() => {
          runWithScope(scope, () => {
            const val = resolveNodeValue(children);
            contentNodes = val == null || val === false ? [] : flattenNodes(val);
            if (!mounting && !parked && !pending) view.value = contentNodes;
          });
        });
      });
    } catch (error) {
      if (contentScope === scope) contentScope = null;
      contentNodes = null;
      disposeScope(scope);
      pending = 0;
      manualReleases = [];
      boundaryVersion++;
      throw error;
    } finally {
      mounting = false;
    }

    if (pending && !parked) {
      showFallback();
    } else if (!pending) {
      view.value = contentNodes ?? [];
      releaseMounts(scope);
      state = SuspenseState.Content;
    }
  };

  const showContent = (): void => {
    if (pending > 0) return;
    clearFallbackTimer();

    if (isPromise(currentChildren)) {
      if (hasResolved) {
        const nextChildren = resolved;
        resolved = null;
        hasResolved = false;
        disposeFallback();
        disposeContent();
        currentChildren = nextChildren;
        mountContent(nextChildren);
        return;
      }
      if (fallbackScope) state = SuspenseState.Fallback;
      return;
    }

    if (!parked) {
      if (contentScope) releaseMounts(contentScope);
      state = contentScope !== null ? SuspenseState.Content : SuspenseState.Idle;
      return;
    }

    if (contentScope == null) return;
    parked = false;
    disposeFallback();
    view.value = contentNodes ?? [];
    releaseMounts(contentScope);
    state = SuspenseState.Content;
  };

  const addPending = (version = boundaryVersion): PendingRelease => {
    pending++;
    showFallback();

    const release = (() => {
      if (!release.active) return;
      release.active = false;
      if (!mounted || version !== boundaryVersion) return;
      if (--pending === 0) showContent();
    }) as PendingRelease;
    release.active = true;
    return release;
  };

  const settle = (release: PendingRelease) => {
    if (!mounted) return;
    release();
  };

  const dequeueManualRelease = (): PendingRelease | undefined => {
    while (manualReleases.length > 0) {
      const release = manualReleases.shift()!;
      if (release.active) return release;
    }
    return undefined;
  };

  const ctx: SuspenseContextType = {
    register: (promise: Promise<any>) => {
      const release = addPending();
      promise.then(
        () => settle(release),
        (error) => {
          if (__DEV__ && !isAbortError(error)) warn('[Suspense] Resource failed:', error);
          settle(release);
        },
      );
      return release;
    },
    increment: () => {
      const release = addPending();
      manualReleases.push(release);
      return release;
    },
    decrement: () => {
      const release = dequeueManualRelease();
      if (release) settle(release);
    },
  };

  provide(SuspenseContext, ctx);

  effect(() => {
    const scope = createScope(owner);
    holdMounts(scope);
    const version = ++boundaryVersion;
    clearFallbackTimer();
    disposeContent();
    disposeFallback();
    state = SuspenseState.Idle;
    pending = 0;
    resolved = null;
    hasResolved = false;
    manualReleases = [];

    let raw: SuspenseProps['children'];
    try {
      raw = runWithScope(scope, () => withContentPrefix(() => props.children));
    } catch (error) {
      disposeScope(scope);
      throw error;
    }

    untrack(() => {
      const children = unwrapSinglePromise(raw) as SuspenseProps['children'];
      currentChildren = children ?? null;
      if (isPromise(children)) {
        disposeScope(scope);
        children
          .then((value) => {
            if (!mounted || version !== boundaryVersion) return;
            resolved = value as AnyNode | AnyNode[];
            hasResolved = true;
          })
          .catch(() => {});
        ctx.register(children);
        return;
      }
      if (children == null) {
        disposeScope(scope);
        if (hasFallbackProp()) showFallback();
        else view.value = [];
        return;
      }

      mounting = true;
      contentScope = scope;
      try {
        runWithScope(scope, () => {
          effect(() => {
            runWithScope(scope, () => {
              const val = withContentPrefix(() => resolveNodeValue(children));
              contentNodes = val == null || val === false ? [] : flattenNodes(val);
              if (!mounting && !parked && !pending) view.value = contentNodes;
            });
          });
        });
      } catch (error) {
        if (contentScope === scope) contentScope = null;
        contentNodes = null;
        disposeScope(scope);
        pending = 0;
        manualReleases = [];
        boundaryVersion++;
        throw error;
      } finally {
        mounting = false;
      }

      if (pending && !parked) {
        showFallback();
      } else if (!pending) {
        view.value = contentNodes ?? [];
        releaseMounts(scope);
        state = SuspenseState.Content;
      }
    });
  });

  onCleanup(() => {
    mounted = false;
    state = SuspenseState.Idle;
    clearFallbackTimer();
    pending = 0;
    resolved = null;
    disposeContent();
    disposeFallback();
  });

  return () => view.value;
}

/*@__PURE__*/ Object.assign(Suspense, { [SUSPENSE_COMPONENT]: true });

export function isSuspense(node: unknown): boolean {
  return !!node && !!node[SUSPENSE_COMPONENT];
}
