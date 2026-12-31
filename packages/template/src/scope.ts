/**
 * Reactive ownership scopes (`ScopeNode`), lifecycle hooks (`onMount`,
 * `onDestroy`), dependency injection (`provide`/`inject`), and
 * deterministic hydration key sequencing (`getHydrationKey`/`resetHydrationKey`).
 */

import { error, isFunction, isPromise } from '@estjs/shared';
import { EffectScope, getCurrentScope, setCurrentScope } from '@estjs/signals';

export type LifecycleHook = (() => void | Promise<void>) | (() => () => void);

/** Typed symbol key for `provide()` and `inject()`. */
// eslint-disable-next-line @typescript-eslint/no-wrapper-object-types
export interface InjectionKey<T> extends Symbol {
  readonly __type?: T;
}

export interface Scope {
  readonly id: number;
  readonly effectScope: EffectScope;
  parent: Scope | null;
  provides: Map<InjectionKey<unknown> | string | number | symbol, unknown> | null;
  cleanup: Array<() => void> | null;
  onMount: Array<LifecycleHook> | null;
  onDestroy: Array<LifecycleHook> | null;
  isMounted: boolean;
  isDestroyed: boolean;
  mountsHeld: boolean;
}

export interface ActiveScopeContext {
  scope: Scope | null;
}

type ActiveScopeContextProvider = () => ActiveScopeContext | undefined;

let activeScopeProvider: ActiveScopeContextProvider | undefined;
let activeScope: Scope | null = null;
let scopeId = 0;

const lateMounts = new Set<ScopeNode>();
let updateDepth = 0;
let flushScheduled = false;

export class ScopeNode extends EffectScope implements Scope {
  readonly id: number;
  provides: Map<InjectionKey<unknown> | string | number | symbol, unknown> | null = null;
  cleanup: Array<() => void> | null = null;
  onMount: Array<LifecycleHook> | null = null;
  onDestroy: Array<LifecycleHook> | null = null;
  isMounted = false;
  isDestroyed = false;
  private _ownMountsHeld = false;

  constructor(parent: ScopeNode | null) {
    super(parent === null, parent ?? undefined);
    this.id = __DEV__ ? ++scopeId : 0;
  }

  get parent(): ScopeNode | null {
    return this.owner as ScopeNode | null;
  }

  get effectScope(): EffectScope {
    return this;
  }

  get mountsHeld(): boolean {
    return this._ownMountsHeld || (this.parent !== null && this.parent.mountsHeld);
  }

  set mountsHeld(value: boolean) {
    this._ownMountsHeld = value;
  }

  override run<T>(fn: () => T): T | undefined {
    if (!this.active) return super.run(fn);
    const previousScope = getActiveScope();
    const previousEffectScope = getCurrentScope();
    setActiveScope(this);
    try {
      return super.run(fn);
    } finally {
      setActiveScope(previousScope);
      setCurrentScope(previousEffectScope);
    }
  }
}

export function setActiveScopeProvider(provider: ActiveScopeContextProvider | undefined): void {
  activeScopeProvider = provider;
}

export function getActiveScope(): Scope | null {
  if (activeScopeProvider !== undefined) {
    const context = activeScopeProvider();
    if (context) return context.scope;
  }
  return activeScope;
}

export function setActiveScope(scope: Scope | null): void {
  if (activeScopeProvider !== undefined) {
    const context = activeScopeProvider();
    if (context) {
      context.scope = scope;
      setCurrentScope(scope ? scope.effectScope : undefined);
      return;
    }
  }
  activeScope = scope;
  setCurrentScope(scope ? scope.effectScope : undefined);
}

export function createScope(parent: Scope | null = getActiveScope()): Scope {
  return new ScopeNode(parent as ScopeNode | null);
}

export function runWithScope<T>(scope: Scope, fn: () => T): T {
  return scope.effectScope.run(fn) as T;
}

export function disposeScope(scope: Scope): void {
  if (!scope || scope.isDestroyed) return;
  const node = scope as ScopeNode;
  node.isDestroyed = true;
  lateMounts.delete(node);
  let failure: { error: unknown } | undefined;

  // Snapshot child scopes and detach them from `node` before recursing so each
  // child's `stop()` skips O(n) `owner.remove(child)` while leaving `node`'s own
  // effects intact until `onDestroy`/`cleanup` finish.
  const children = node.children;
  if (children && children.length > 0) {
    const childScopes: ScopeNode[] = [];
    const remaining: NonNullable<ScopeNode['children']> = [];
    for (const child of children) {
      if (child instanceof ScopeNode) {
        childScopes.push(child);
      } else {
        remaining.push(child);
      }
    }
    node.children = remaining.length > 0 ? remaining : undefined;
    for (const childScope of childScopes) {
      try {
        disposeScope(childScope);
      } catch (error_) {
        failure ??= { error: error_ };
      }
    }
  }

  const prevScope = getActiveScope();
  setActiveScope(node);
  const destroyHooks = node.onDestroy;
  if (destroyHooks) {
    node.onDestroy = null;
    for (const destroyHook of destroyHooks) {
      try {
        destroyHook();
      } catch (error_) {
        if (__DEV__) error(`Scope(${node.id}): Error in destroy hook:`, error_);
      }
    }
  }
  const cleanups = node.cleanup;
  if (cleanups) {
    node.cleanup = null;
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch (error_) {
        if (__DEV__) error(`Scope(${node.id}): Error in cleanup:`, error_);
      }
    }
  }
  setActiveScope(prevScope);

  try {
    node.stop();
  } catch (error_) {
    failure ??= { error: error_ };
  }
  node.mountsHeld = false;
  if (node.provides) {
    node.provides.clear();
    node.provides = null;
  }
  node.onMount = null;
  if (failure) throw failure.error;
}

export function onCleanup(fn: () => void): void {
  const scope = getActiveScope();
  if (!scope) {
    if (__DEV__) error('onCleanup() must be called within a scope');
    return;
  }
  (scope.cleanup ??= []).push(fn);
}

// ── Dependency injection ────────────────────────────────────

export function provide<T>(key: InjectionKey<T> | string | number, value: T): void {
  const scope = getActiveScope();
  if (!scope) {
    if (__DEV__) error('provide() must be called within a scope');
    return;
  }
  (scope.provides ??= new Map()).set(key, value);
}

export function inject<T>(key: InjectionKey<T> | string | number): T | undefined;
export function inject<T>(key: InjectionKey<T> | string | number, defaultValue: T): T;
export function inject<T, Default = T>(
  key: InjectionKey<T> | string | number,
  defaultValue?: Default,
): T | Default | undefined {
  const scope = getActiveScope();
  if (!scope) {
    if (__DEV__) error('inject() must be called within a scope');
    return defaultValue as T;
  }
  let current: Scope | null = scope;
  while (current) {
    if (current.provides && current.provides.has(key)) {
      return current.provides.get(key) as T;
    }
    current = current.parent;
  }
  return defaultValue as T;
}

// ── Hydration key sequence ──────────────────────────────────

export interface HydrationKeyContext {
  hydrationPrefix: string;
  hydrationKey: number;
}

export type HydrationKeyProvider = () => HydrationKeyContext | undefined;

let hydrationKeyProvider: HydrationKeyProvider | undefined;
const clientHydrationCtx: HydrationKeyContext = { hydrationPrefix: '', hydrationKey: 0 };

export function setHydrationKeyProvider(provider: HydrationKeyProvider | undefined): void {
  hydrationKeyProvider = provider;
}

export function getHydrationKey(): string {
  const ctx = hydrationKeyProvider?.() ?? clientHydrationCtx;
  return `${ctx.hydrationPrefix}${ctx.hydrationKey++}`;
}

export function resetHydrationKey(): void {
  const ctx = hydrationKeyProvider?.() ?? clientHydrationCtx;
  ctx.hydrationPrefix = '';
  ctx.hydrationKey = 0;
}

export function withHydrationPrefix<T>(prefix: string, fn: () => T): T {
  const ctx = hydrationKeyProvider?.() ?? clientHydrationCtx;
  const prevPrefix = ctx.hydrationPrefix;
  const prevKey = ctx.hydrationKey;
  ctx.hydrationPrefix = prefix;
  ctx.hydrationKey = 0;
  try {
    return fn();
  } finally {
    ctx.hydrationPrefix = prevPrefix;
    ctx.hydrationKey = prevKey;
  }
}

// ── Lifecycle hooks ─────────────────────────────────────────

function registerHook(
  scope: Scope,
  key: 'onMount' | 'onDestroy',
  hook: LifecycleHook,
): void {
  (scope[key] ??= []).push(hook);
}

function executeHooks(
  hooks: LifecycleHook[],
  scopeIdValue: number,
  phase: 'mount' | 'destroy',
): void | Promise<void> {
  const len = hooks.length;
  if (len === 0) return;
  let pending: Promise<void>[] | undefined;

  for (let i = 0; i < len; i++) {
    try {
      const result = hooks[i]();
      if (isFunction(result)) {
        onCleanup(result as () => void);
      } else if (isPromise(result)) {
        const safe = result.catch((error_) => {
          if (__DEV__) error(`Scope(${scopeIdValue}): Async ${phase} hook rejected:`, error_);
        });
        (pending ??= []).push(safe);
      }
    } catch (error_) {
      if (__DEV__) error(`Scope(${scopeIdValue}): Error in ${phase} hook:`, error_);
    }
  }
  if (pending) return Promise.all(pending).then(() => {});
}

export function onMount(hook: LifecycleHook): void {
  const scope = getActiveScope();
  if (!scope) {
    if (__DEV__) error('onMount() must be called within a scope');
    return;
  }
  if (scope.isMounted && !scope.mountsHeld) {
    try {
      const result = hook();
      if (isFunction(result)) onCleanup(result as () => void);
      else if (isPromise(result)) {
        result.catch((error_) => {
          if (__DEV__) error(`Scope(${scope.id}): Async mount hook rejected:`, error_);
        });
      }
    } catch (error_) {
      if (__DEV__) error(`Scope(${scope.id}): Error in mount hook:`, error_);
    }
    return;
  }
  registerHook(scope, 'onMount', hook);
  const node = scope as ScopeNode;
  if (!node.isMounted && !node.mountsHeld && hasMountedAncestor(node)) {
    lateMounts.add(node);
    if (updateDepth === 0) queueFlush();
  }
}

export function onDestroy(hook: LifecycleHook): void {
  const scope = getActiveScope();
  if (!scope) {
    if (__DEV__) error('onDestroy() must be called within a scope');
    return;
  }
  registerHook(scope, 'onDestroy', hook);
}

export function triggerMountHooks(scope: Scope): void | Promise<void> {
  if (scope.isDestroyed || scope.mountsHeld) return;
  const node = scope as ScopeNode;
  if (updateDepth > 0 && hasMountedAncestor(node)) {
    lateMounts.add(node);
    return;
  }

  let pending: Promise<void>[] | undefined;
  const children = node.children;
  if (children && children.length > 0) {
    const childScopes: ScopeNode[] = [];
    for (const child of children) {
      if (child instanceof ScopeNode) childScopes.push(child);
    }
    for (const childScope of childScopes) {
      const result = triggerMountHooks(childScope);
      if (result) (pending ??= []).push(result);
    }
  }

  if (node.isDestroyed || node.mountsHeld || node.isMounted) {
    if (pending) return Promise.all(pending).then(() => {});
    return;
  }

  node.isMounted = true;
  const mountHooks = node.onMount;
  if (mountHooks?.length) {
    const result = runWithScope(node, () => executeHooks(mountHooks, node.id, 'mount'));
    if (result) (pending ??= []).push(result);
    mountHooks.length = 0;
  }
  if (pending) return Promise.all(pending).then(() => {});
}

export function holdMounts(scope: Scope): void {
  if (scope.isDestroyed) return;
  scope.mountsHeld = true;
}

export function releaseMounts(scope: Scope): void {
  if (scope.isDestroyed) return;
  scope.mountsHeld = false;
  triggerMountHooks(scope);
}

function hasMountedAncestor(scope: ScopeNode): boolean {
  for (let parent = scope.parent; parent; parent = parent.parent) {
    if (parent.isMounted) return true;
  }
  return false;
}

function queueFlush(): void {
  if (flushScheduled) return;
  flushScheduled = true;
  queueMicrotask(flushLateMounts);
}

function flushLateMounts(): void {
  flushScheduled = false;
  if (updateDepth > 0 || lateMounts.size === 0) return;
  const pending = [...lateMounts];
  lateMounts.clear();
  for (const scope of pending) {
    if (!scope.isDestroyed && !scope.isMounted && !scope.mountsHeld && hasMountedAncestor(scope)) {
      triggerMountHooks(scope);
    }
  }
  if (lateMounts.size > 0) queueFlush();
}

export function withDomUpdate<T>(fn: () => T): T {
  updateDepth++;
  try {
    return fn();
  } finally {
    updateDepth--;
    if (updateDepth === 0 && lateMounts.size > 0) flushLateMounts();
  }
}
