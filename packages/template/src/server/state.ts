/**
 * Per-request SSR state (`RenderState`, `SSRContext`) isolated via Node's
 * `AsyncLocalStorage` (resolved lazily through `process.getBuiltinModule` so
 * edge/browser bundlers never see a static `node:async_hooks` import).
 */

import { type Scope, setActiveScopeProvider, setHydrationKeyProvider } from '../scope';

export const MAX_RENDER_PASSES = 1000;

/** Per-render values collected by server components such as Portal. */
export interface SSRContext {
  teleports: Record<string, string>;
  [key: string]: unknown;
}

export interface DeferredBoundary {
  id: string;
  promises: Promise<unknown>[];
  render: () => string | null;
}

/** State that must remain isolated between synchronous render passes. */
export interface RenderState {
  ssrContext: SSRContext | null;
  scope: Scope | null;
  hydrationPrefix: string;
  hydrationKey: number;
  selectValue: unknown;
  depth: number;
  pending: Promise<unknown>[];
  lazyFailures: Map<Function, unknown> | null;
  streaming?: {
    nextId: number;
    deferred: DeferredBoundary[];
    renderFallback?: boolean;
  };
}

type AsyncLocalStorageLike<T> = {
  getStore(): T | undefined;
  run<R>(store: T, callback: () => R): R;
};

type NodeProcessLike = {
  getBuiltinModule?: (id: string) => {
    AsyncLocalStorage?: new <T>() => AsyncLocalStorageLike<T>;
  };
};

/**
 * Resolve Node's AsyncLocalStorage without making the server entry statically
 * depend on a Node-only import. Hosts without the builtin fall back to a
 * synchronous active slot.
 */
function createRenderStateStorage(): AsyncLocalStorageLike<RenderState> | undefined {
  const process = (globalThis as typeof globalThis & { process?: NodeProcessLike }).process;
  const getBuiltinModule = process?.getBuiltinModule;
  if (!getBuiltinModule) return undefined;

  try {
    const asyncHooks = getBuiltinModule.call(process, ['node', 'async_hooks'].join(':'));
    const AsyncLocalStorage = asyncHooks?.AsyncLocalStorage;
    return AsyncLocalStorage ? new AsyncLocalStorage<RenderState>() : undefined;
  } catch {
    return undefined;
  }
}

const renderStateStorage = createRenderStateStorage();
let activeRenderState: RenderState | null = null;
let providersInstalled = false;

function currentRenderState(): RenderState | null {
  return renderStateStorage?.getStore() ?? activeRenderState;
}

function installRequestStateProviders(): void {
  if (providersInstalled) return;
  providersInstalled = true;
  const getState = () => currentRenderState() ?? undefined;
  setActiveScopeProvider(getState);
  setHydrationKeyProvider(getState);
}

export function createSSRContext(): SSRContext {
  return { teleports: Object.create(null) as Record<string, string> };
}

export function createRenderState(ssrContext: SSRContext | null = null): RenderState {
  return {
    ssrContext,
    scope: null,
    hydrationPrefix: '',
    hydrationKey: 0,
    selectValue: undefined,
    depth: 0,
    pending: [],
    lazyFailures: null,
  };
}

export function getRenderState(): RenderState | null {
  return currentRenderState();
}

export function getSSRContext(): SSRContext | null {
  return currentRenderState()?.ssrContext ?? null;
}

/** Read the active `<select bind:value>` model during synchronous SSR setup. */
export function getSSRSelectValue(): unknown {
  return currentRenderState()?.selectValue;
}

/** Render a nested component/For callback with its parent select model installed. */
export function withSSRSelectValue<T>(value: unknown, render: () => T): T {
  const state = currentRenderState();
  if (!state) return render();
  const previous = state.selectValue;
  state.selectValue = value;
  try {
    return render();
  } finally {
    state.selectValue = previous;
  }
}

/** Run one synchronous portion of a render with its request state installed. */
export function runWithRenderState<T>(state: RenderState, fn: () => T): T {
  installRequestStateProviders();
  if (renderStateStorage) return renderStateStorage.run(state, fn);

  const previous = activeRenderState;
  activeRenderState = state;
  try {
    return fn();
  } finally {
    activeRenderState = previous;
  }
}

/** Isolate pending async promises registered during `fn`. */
export function capturePending<T>(
  state: RenderState,
  fn: () => T,
): { result: T; pending: Promise<unknown>[] } {
  const previous = state.pending;
  const pending: Promise<unknown>[] = [];
  state.pending = pending;
  try {
    return { result: fn(), pending };
  } finally {
    state.pending = previous;
  }
}

/** Compatibility helper for callers that only need a scoped SSR context. */
export function runWithSSRContext<T>(context: SSRContext | null, fn: () => T): T {
  return runWithRenderState(createRenderState(context), fn);
}
