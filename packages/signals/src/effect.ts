/**
 * Reactive effects (`ReactiveEffect`, `effect`, `stop`), ownership scopes
 * (`EffectScope`, `effectScope`), post-flush microtask scheduling, tracking
 * control (`pauseTracking`/`enableTracking`/`resetTracking`/`untrack`), and
 * cleanup registration (`onEffectCleanup`, `onCleanupScope`, `onScopeDispose`).
 */

import { warn } from '@estjs/shared';
import {
  type Link,
  NodeFlags,
  type ReactiveNode,
  activeSub,
  checkDirty,
  endTracking,
  setActiveSub,
  startTracking,
  unlink,
} from './graph';

export type EffectScheduler = (...args: any[]) => any;

export interface ReactiveEffectOptions {
  /** Custom scheduler invoked instead of re-running the effect directly. */
  scheduler?: EffectScheduler;
  /** Callback invoked once when the effect is stopped. */
  onStop?: () => void;
  /** `'sync'` runs immediately on flush; `'post'` defers to a microtask. */
  flush?: 'sync' | 'post';
}

export interface ReactiveEffectRunner<T = any> {
  (): T;
  effect: ReactiveEffect;
}

/** Object that owns a flat list of disposal callbacks. */
export interface CleanupOwner {
  cleanups: (() => void)[] | undefined;
  cleanupsLength: number;
}

type ScopeChild = EffectScope | ReactiveEffect;

/** Currently active `EffectScope` capturing newly created effects and child scopes. */
export let activeEffectScope: EffectScope | undefined;

export function addCleanup(owner: CleanupOwner, fn: () => void): void {
  (owner.cleanups ??= [])[owner.cleanupsLength++] = fn;
}

export function cleanup(sub: CleanupOwner): void {
  if (!sub.cleanupsLength) return;
  const prevSub = setActiveSub();
  let failed = false;
  let firstError: unknown;
  const cleanups = sub.cleanups!;
  for (let i = 0; i < sub.cleanupsLength; i++) {
    const fn = cleanups[i];
    cleanups[i] = undefined as any;
    try {
      fn();
    } catch (error) {
      if (!failed) {
        failed = true;
        firstError = error;
      }
    }
  }
  sub.cleanupsLength = 0;
  setActiveSub(prevSub);
  if (failed) throw firstError;
}

/**
 * Hierarchical reactive ownership container. Disposing a scope stops all child
 * scopes, effects, unreferenced computeds, and registered cleanup callbacks.
 */
export class EffectScope {
  flags: NodeFlags = NodeFlags.None;
  owner: EffectScope | null = null;
  children: ScopeChild[] | undefined = undefined;
  computeds: Set<ReactiveNode> | undefined = undefined;
  cleanups: (() => void)[] | undefined = undefined;
  cleanupsLength = 0;

  constructor(detached = false, owner?: EffectScope) {
    if (owner) {
      owner.record(this);
    } else if (!detached && activeEffectScope) {
      activeEffectScope.record(this);
    }
  }

  /** @internal */
  record(node: ScopeChild): void {
    if (!this.active) {
      throw new Error('Cannot record a reactive node in an inactive effect scope.');
    }
    if (node instanceof EffectScope) {
      if (node.owner === this) return;
      node.owner = this;
    } else {
      if (node.scope === this) return;
      node.scope = this;
    }
    (this.children ??= []).push(node);
    if (this.flags & NodeFlags.Paused) node.pause();
  }

  /** @internal */
  remove(node: ScopeChild): void {
    const children = this.children;
    if (!children) return;
    const index = children.indexOf(node);
    if (index === -1) return;
    const last = children.pop()!;
    if (index < children.length) children[index] = last;
  }

  /** True until `stop()` is called on this scope. */
  get active(): boolean {
    return !(this.flags & NodeFlags.Stop);
  }

  /** True when the scope holds neither child nodes nor cleanup callbacks. */
  get empty(): boolean {
    return (this.children === undefined || this.children.length === 0) && this.cleanupsLength === 0;
  }

  /** Iterates over a snapshot of active direct child scopes. */
  forEachChildScope(visitor: (scope: EffectScope) => void): void;
  forEachChildScope<T extends EffectScope>(
    visitor: (scope: T) => void,
    filter: (scope: EffectScope) => scope is T,
  ): void;
  forEachChildScope(
    visitor: (scope: EffectScope) => void,
    filter?: (scope: EffectScope) => boolean,
  ): void {
    const children = this.children;
    if (!children || children.length === 0) return;
    const snapshot: EffectScope[] = [];
    for (const child of children) {
      if (child instanceof EffectScope && child.active && (!filter || filter(child))) {
        snapshot.push(child);
      }
    }
    for (const childScope of snapshot) visitor(childScope);
  }

  pause(): void {
    if (!(this.flags & NodeFlags.Paused)) {
      this.flags |= NodeFlags.Paused;
      const children = this.children;
      if (children) {
        for (const child of children) child.pause();
      }
    }
  }

  resume(): void {
    const flags = this.flags;
    if (flags & NodeFlags.Paused) {
      this.flags = flags & ~NodeFlags.Paused;
      const children = this.children;
      if (!children) return;
      const snapshot = children.slice();
      for (const element of snapshot) {
        if (element.active) element.resume();
      }
    }
  }

  run<T>(fn: () => T): T | undefined {
    if (!this.active) {
      if (__DEV__) warn('cannot run an inactive effect scope.');
      return undefined;
    }
    const prevScope = activeEffectScope;
    try {
      activeEffectScope = this;
      return fn();
    } finally {
      activeEffectScope = prevScope;
    }
  }

  stop(): void {
    if (!this.active) return;
    this.flags = NodeFlags.Stop;
    const owner = this.owner;
    if (owner === null) {
      this.reset();
      return;
    }
    try {
      this.reset();
    } finally {
      if (owner.children !== undefined) owner.remove(this);
      this.owner = null;
    }
  }

  /** @internal */
  trackComputed(node: ReactiveNode): void {
    if (!this.active) return;
    (this.computeds ??= new Set()).add(node);
  }

  /** @internal */
  reset(): void {
    let failed = false;
    let firstError: unknown;
    // Detach the array up front so child `stop()` calls skip redundant `remove()` work.
    const children = this.children;
    this.children = undefined;
    if (children) {
      for (const node of children) {
        try {
          node.stop();
        } catch (error) {
          if (!failed) {
            failed = true;
            firstError = error;
          }
        }
      }
    }
    const computeds = this.computeds;
    if (computeds && computeds.size > 0) {
      for (const node of computeds) {
        if (node.subs !== undefined) continue;
        let dep = node.deps;
        while (dep !== undefined) dep = unlink(dep, node);
        node.flags |= NodeFlags.Dirty;
      }
      computeds.clear();
    }
    try {
      cleanup(this);
    } catch (error) {
      if (!failed) {
        failed = true;
        firstError = error;
      }
    }
    if (failed) throw firstError;
  }
}

export function effectScope(detached?: boolean): EffectScope {
  return new EffectScope(detached);
}

export function getCurrentScope(): EffectScope | undefined {
  return activeEffectScope;
}

export function setCurrentScope(scope?: EffectScope): EffectScope | undefined {
  const previousScope = activeEffectScope;
  activeEffectScope = scope;
  return previousScope;
}

function registerScopeCleanup(fn: () => void, apiName: string, failSilently: boolean): void {
  const scope = activeEffectScope;
  if (scope?.active) {
    addCleanup(scope, fn);
  } else if (__DEV__ && !failSilently) {
    warn(
      scope
        ? `${apiName}() is called on an already disposed effect scope.`
        : `${apiName}() is called when there is no active effect scope to be associated with.`,
    );
  }
}

export function onCleanupScope(fn: () => void, failSilently = false): void {
  registerScopeCleanup(fn, 'onCleanupScope', failSilently);
}

export function onScopeDispose(fn: () => void, failSilently = false): void {
  registerScopeCleanup(fn, 'onScopeDispose', failSilently);
}

export class ReactiveEffect<T = any> implements ReactiveNode {
  deps: Link | undefined = undefined;
  depsTail: Link | undefined = undefined;
  flags: NodeFlags = NodeFlags.Watching | NodeFlags.Dirty;
  cleanups: (() => void)[] | undefined = undefined;
  cleanupsLength = 0;
  flush: 'sync' | 'post' = 'sync';
  postQueued = false;
  scheduler: EffectScheduler | undefined = undefined;
  onStop: (() => void) | undefined = undefined;
  scope: EffectScope | null = null;
  // @ts-expect-error default placeholder replaced by constructor argument
  fn(): T {}

  constructor(fn?: () => T, recordInScope = true) {
    if (fn !== undefined) {
      this.fn = fn;
    }
    if (recordInScope && activeEffectScope) {
      activeEffectScope.record(this);
    }
  }

  get active(): boolean {
    return !(this.flags & NodeFlags.Stop);
  }

  pause(): void {
    this.flags |= NodeFlags.Paused;
  }

  resume(): void {
    const flags = (this.flags &= ~NodeFlags.Paused);
    if (flags & (NodeFlags.Dirty | NodeFlags.Pending)) {
      this.notify();
    }
  }

  notify(): boolean {
    if (!(this.flags & NodeFlags.Paused) && this.dirty) {
      if (this.scheduler !== undefined) {
        this.scheduler();
      } else if (this.flush === 'post') {
        queuePostEffect(this);
      } else {
        this.run();
      }
    }
    return false;
  }

  run(): T {
    if (!this.active) {
      return this.fn();
    }
    cleanup(this);
    const prevSub = startTracking(this);
    try {
      const result = this.fn();
      if (this.flags & NodeFlags.ReturnCleanup && typeof result === 'function') {
        addCleanup(this, result as () => void);
      }
      return result;
    } finally {
      endTracking(this, prevSub);
      const flags = this.flags;
      if (
        (flags & (NodeFlags.Recursed | NodeFlags.AllowRecurse)) ===
        (NodeFlags.Recursed | NodeFlags.AllowRecurse)
      ) {
        this.flags = flags & ~NodeFlags.Recursed;
        this.notify();
      }
    }
  }

  stop(): void {
    if (!this.active) return;
    if (this.postQueued) {
      this.postQueued = false;
      postQueue.delete(this);
    }
    this.flags = (this.flags & NodeFlags.ReturnCleanup) | NodeFlags.Stop;
    const scope = this.scope;
    if (scope) {
      this.scope = null;
      if (scope.children !== undefined) scope.remove(this);
    }
    let dep = this.deps;
    while (dep !== undefined) {
      dep = unlink(dep, this);
    }
    try {
      cleanup(this);
    } finally {
      this.onStop?.();
    }
  }

  get dirty(): boolean {
    const flags = this.flags;
    if (flags & NodeFlags.Dirty) return true;
    if (flags & NodeFlags.Pending) {
      if (checkDirty(this.deps!, this)) {
        this.flags = flags | NodeFlags.Dirty;
        return true;
      }
      this.flags = flags & ~NodeFlags.Pending;
    }
    return false;
  }
}

export function effect<T = any>(
  fn: () => T,
  options?: ReactiveEffectOptions,
): ReactiveEffectRunner<T> {
  if ((fn as ReactiveEffectRunner).effect instanceof ReactiveEffect) {
    fn = (fn as ReactiveEffectRunner).effect.fn;
  }

  const e = new ReactiveEffect(fn);
  e.flags |= NodeFlags.ReturnCleanup;
  if (options) {
    e.flush = options.flush ?? 'sync';
    e.scheduler = options.scheduler;
    e.onStop = options.onStop;
  }
  try {
    e.run();
  } catch (error) {
    try {
      e.stop();
    } catch {
      // Preserve initial effect failure.
    }
    throw error;
  }
  const runner = (() => e.run()) as ReactiveEffectRunner;
  runner.effect = e;
  return runner;
}

export function stop(runner: ReactiveEffectRunner): void {
  runner.effect.stop();
}

const postQueue = new Set<ReactiveEffect>();
let postFlushPending = false;

export function queuePostEffect(effect: ReactiveEffect): void {
  if (!effect.active || effect.postQueued) return;
  effect.postQueued = true;
  postQueue.add(effect);
  if (!postFlushPending) {
    postFlushPending = true;
    queueMicrotask(flushPostEffects);
  }
}

function flushPostEffects(): void {
  postFlushPending = false;
  const queued = Array.from(postQueue);
  postQueue.clear();

  let failed = false;
  let firstError: unknown;
  for (const eff of queued) {
    eff.postQueued = false;
    try {
      if (eff.active && !(eff.flags & NodeFlags.Paused) && eff.dirty) {
        eff.run();
      }
    } catch (error) {
      if (!failed) {
        failed = true;
        firstError = error;
      }
    }
  }
  if (failed) throw firstError;
}

const resetTrackingStack: (ReactiveNode | undefined)[] = [];

export function pauseTracking(): void {
  resetTrackingStack.push(activeSub);
  setActiveSub();
}

export function enableTracking(): void {
  if (activeSub !== undefined) {
    resetTrackingStack.push(activeSub);
    return;
  }
  resetTrackingStack.push(undefined);
  for (let i = resetTrackingStack.length - 1; i >= 0; i--) {
    if (resetTrackingStack[i] !== undefined) {
      setActiveSub(resetTrackingStack[i]);
      break;
    }
  }
}

export function resetTracking(): void {
  if (__DEV__ && resetTrackingStack.length === 0) {
    warn('resetTracking() was called when there was no active tracking to reset.');
  }
  setActiveSub(resetTrackingStack.length ? resetTrackingStack.pop()! : undefined);
}

export function untrack<T>(fn: () => T): T {
  const prevSub = setActiveSub();
  try {
    return fn();
  } finally {
    setActiveSub(prevSub);
  }
}

/**
 * Registers a cleanup callback on the currently executing `ReactiveEffect`.
 * Runs before the next re-execution or when the effect is stopped.
 */
export function onEffectCleanup(fn: () => void, failSilently = false): void {
  if (activeSub instanceof ReactiveEffect) {
    addCleanup(activeSub, fn);
  } else if (__DEV__ && !failSilently) {
    warn('onEffectCleanup() was called when there was no active effect to associate with.');
  }
}
