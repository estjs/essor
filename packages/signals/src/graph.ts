/**
 * Push-pull reactive dependency graph inspired by alien-signals.
 * Nodes share intrusive doubly-linked {@link Link} edges. `propagate` and
 * `checkDirty` are iterative; reading a cold computed chain recurses through
 * its getters.
 */

import { warn } from '@estjs/shared';
import type { ReactiveEffect } from './effect';
import type { Signal } from './signal';

export const SignalFlags = {
  IS_REACTIVE: '__isReactive__',
  IS_SHALLOW: '__isShallow__',
  RAW: '__raw__',
  SKIP: '__skip__',
  IS_SIGNAL: '__isSignals__',
  IS_COMPUTED: '__isComputed__',
  ARRAY_ITERATE: '__arrayIterate__',
  WRAP_ITEM: '__wrapItem__',
} as const;

export const enum NodeFlags {
  None = 0,
  Mutable = 1,
  Watching = 1 << 1,
  RecursedCheck = 1 << 2,
  Recursed = 1 << 3,
  Dirty = 1 << 4,
  Pending = 1 << 5,
  AllowRecurse = 1 << 6,
  Paused = 1 << 7,
  ReturnCleanup = 1 << 8,
  Stop = 1 << 9,
  IsShallow = 1 << 10,
}

export interface UpdatableNode extends ReactiveNode {
  update(): boolean;
}

export interface ReactiveNode {
  deps?: Link;
  depsTail?: Link;
  subs?: Link;
  subsTail?: Link;
  flags: NodeFlags;
  /** Called by `unlink` when the final subscriber detaches from a leaf dep. */
  onEmpty?(): void;
}

export interface Link {
  dep: ReactiveNode;
  sub: ReactiveNode;
  prevSub?: Link;
  nextSub?: Link;
  prevDep: Link | undefined;
  nextDep: Link | undefined;
}

interface Stack<T> {
  value: T;
  prev: Stack<T> | undefined;
}

/** Type guard returning true if `s` is a `Signal` (including `shallowSignal` and `computed`). */
export function isSignal<T = any>(s: unknown): s is Signal<T>;
/*@__NO_SIDE_EFFECTS__*/
export function isSignal(s: any): s is Signal {
  return s ? s[SignalFlags.IS_SIGNAL] === true : false;
}

const notifyBuffer: (ReactiveEffect | undefined)[] = [];

export let batchDepth = 0;
export let activeSub: ReactiveNode | undefined = undefined;

let flushing = false;
let notifyIndex = 0;
let notifyBufferLength = 0;

export function setActiveSub(sub?: ReactiveNode): ReactiveNode | undefined {
  const previous = activeSub;
  activeSub = sub;
  return previous;
}

export function startBatch(): void {
  ++batchDepth;
}

export function endBatch(): void {
  if (!--batchDepth && notifyBufferLength) {
    flush();
  }
}

/**
 * Records a dependency edge from `dep` to `sub`. Reuses the existing `Link`
 * slot in place when dependencies are read in the same order as the previous
 * run (common steady-state case), avoiding heap allocations on re-renders.
 */
export function link(dep: ReactiveNode, sub: ReactiveNode): void {
  const prevDep = sub.depsTail;
  if (prevDep !== undefined && prevDep.dep === dep) return;
  const nextDep = prevDep !== undefined ? prevDep.nextDep : sub.deps;
  if (nextDep !== undefined && nextDep.dep === dep) {
    sub.depsTail = nextDep;
    return;
  }
  const prevSub = dep.subsTail;
  if (prevSub !== undefined && prevSub.sub === sub && isValidLink(prevSub, sub)) return;

  const newLink: Link = {
    dep,
    sub,
    prevDep,
    nextDep,
    prevSub,
    nextSub: undefined,
  };
  sub.depsTail = dep.subsTail = newLink;
  if (nextDep !== undefined) nextDep.prevDep = newLink;
  if (prevDep !== undefined) prevDep.nextDep = newLink;
  else sub.deps = newLink;
  if (prevSub !== undefined) prevSub.nextSub = newLink;
  else dep.subs = newLink;
}

export function unlink(link: Link, sub: ReactiveNode = link.sub): Link | undefined {
  const dep = link.dep;
  const prevDep = link.prevDep;
  const nextDep = link.nextDep;
  const nextSub = link.nextSub;
  const prevSub = link.prevSub;

  if (nextDep !== undefined) nextDep.prevDep = prevDep;
  else sub.depsTail = prevDep;
  if (prevDep !== undefined) prevDep.nextDep = nextDep;
  else sub.deps = nextDep;
  if (nextSub !== undefined) nextSub.prevSub = prevSub;
  else dep.subsTail = prevSub;

  if (prevSub !== undefined) {
    prevSub.nextSub = nextSub;
  } else if ((dep.subs = nextSub) === undefined) {
    let toRemove = dep.deps;
    if (toRemove !== undefined) {
      do {
        toRemove = unlink(toRemove, dep);
      } while (toRemove !== undefined);
      dep.flags |= NodeFlags.Dirty;
    } else if (dep.onEmpty !== undefined) {
      dep.onEmpty();
    }
  }
  return nextDep;
}

export function propagate(link: Link): void {
  let next = link.nextSub;
  let stack: Stack<Link | undefined> | undefined;

  // eslint-disable-next-line no-restricted-syntax
  top: do {
    const sub = link.sub;
    let flags = sub.flags;

    if (flags & (NodeFlags.Mutable | NodeFlags.Watching)) {
      if (
        !(
          flags &
          (NodeFlags.RecursedCheck | NodeFlags.Recursed | NodeFlags.Dirty | NodeFlags.Pending)
        )
      ) {
        sub.flags = flags | NodeFlags.Pending;
      } else if (!(flags & (NodeFlags.RecursedCheck | NodeFlags.Recursed))) {
        flags = NodeFlags.None;
      } else if (!(flags & NodeFlags.RecursedCheck)) {
        sub.flags = (flags & ~NodeFlags.Recursed) | NodeFlags.Pending;
      } else if (!(flags & (NodeFlags.Dirty | NodeFlags.Pending)) && isValidLink(link, sub)) {
        sub.flags = flags | NodeFlags.Recursed | NodeFlags.Pending;
        flags &= NodeFlags.Mutable;
      } else {
        flags = NodeFlags.None;
      }

      if (flags & NodeFlags.Watching) {
        notifyBuffer[notifyBufferLength++] = sub as ReactiveEffect;
      }

      if (flags & NodeFlags.Mutable) {
        const subSubs = sub.subs;
        if (subSubs !== undefined) {
          link = subSubs;
          if (subSubs.nextSub !== undefined) {
            stack = { value: next, prev: stack };
            next = link.nextSub;
          }
          continue;
        }
      }
    }

    if ((link = next!) !== undefined) {
      next = link.nextSub;
      continue;
    }

    while (stack !== undefined) {
      link = stack.value!;
      stack = stack.prev;
      if (link !== undefined) {
        next = link.nextSub;
        continue top;
      }
    }

    break;
    // eslint-disable-next-line no-constant-condition
  } while (true);
}

export function startTracking(sub: ReactiveNode): ReactiveNode | undefined {
  sub.depsTail = undefined;
  sub.flags =
    (sub.flags & ~(NodeFlags.Recursed | NodeFlags.Dirty | NodeFlags.Pending)) |
    NodeFlags.RecursedCheck;
  return setActiveSub(sub);
}

export function endTracking(sub: ReactiveNode, prevSub: ReactiveNode | undefined): void {
  if (__DEV__ && activeSub !== sub) {
    warn('Active effect was not restored correctly - this is likely an internal bug.');
  }
  activeSub = prevSub;

  const depsTail = sub.depsTail;
  let toRemove = depsTail !== undefined ? depsTail.nextDep : sub.deps;
  while (toRemove !== undefined) {
    toRemove = unlink(toRemove, sub);
  }
  sub.flags &= ~NodeFlags.RecursedCheck;
}

export function flush(): void {
  if (flushing) return;
  flushing = true;
  let failed = false;
  let firstError: unknown;
  try {
    while (notifyIndex < notifyBufferLength) {
      const effect = notifyBuffer[notifyIndex]!;
      notifyBuffer[notifyIndex++] = undefined;
      try {
        effect.notify();
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
      }
    }
  } finally {
    notifyIndex = 0;
    notifyBufferLength = 0;
    flushing = false;
  }
  if (failed) throw firstError;
}

export function batch<T>(fn: () => T): T {
  startBatch();
  try {
    return fn();
  } finally {
    endBatch();
  }
}

let resolvedPromise: Promise<void> | undefined;

/** Schedules `fn` (or returns a Promise resolving) on the next microtask. */
export function nextTick<T = void>(fn?: () => T): Promise<T> {
  const p = (resolvedPromise ??= Promise.resolve());
  return fn ? p.then(fn) : (p as Promise<any>);
}

export function checkDirty(link: Link, sub: ReactiveNode): boolean {
  let stack: Stack<Link> | undefined;
  let checkDepth = 0;

  // eslint-disable-next-line no-restricted-syntax
  top: do {
    const dep = link.dep;
    const depFlags = dep.flags;
    let dirty = false;

    if (sub.flags & NodeFlags.Dirty) {
      dirty = true;
    } else if (
      (depFlags & (NodeFlags.Mutable | NodeFlags.Dirty)) ===
      (NodeFlags.Mutable | NodeFlags.Dirty)
    ) {
      const subs = dep.subs!;
      if ((dep as UpdatableNode).update()) {
        if (subs.nextSub !== undefined) shallowPropagate(subs);
        dirty = true;
      }
    } else if (
      (depFlags & (NodeFlags.Mutable | NodeFlags.Pending)) ===
      (NodeFlags.Mutable | NodeFlags.Pending)
    ) {
      stack = { value: link, prev: stack };
      link = dep.deps!;
      sub = dep;
      ++checkDepth;
      continue;
    }

    if (!dirty && link.nextDep !== undefined) {
      link = link.nextDep;
      continue;
    }

    while (checkDepth) {
      --checkDepth;
      link = stack!.value;
      stack = stack!.prev;
      if (dirty) {
        const subs = sub.subs!;
        if ((sub as UpdatableNode).update()) {
          if (subs.nextSub !== undefined) shallowPropagate(subs);
          sub = link.sub;
          continue;
        }
      } else {
        sub.flags &= ~NodeFlags.Pending;
      }
      sub = link.sub;
      if (link.nextDep !== undefined) {
        link = link.nextDep;
        continue top;
      }
      dirty = false;
    }

    return dirty && Boolean(sub.flags);
    // eslint-disable-next-line no-constant-condition
  } while (true);
}

export function shallowPropagate(link: Link): void {
  do {
    const sub = link.sub;
    const nextSub = link.nextSub;
    const subFlags = sub.flags;
    if ((subFlags & (NodeFlags.Pending | NodeFlags.Dirty)) === NodeFlags.Pending) {
      sub.flags = subFlags | NodeFlags.Dirty;
    }
    link = nextSub!;
  } while (link !== undefined);
}

function isValidLink(checkLink: Link, sub: ReactiveNode): boolean {
  let current = sub.depsTail;
  while (current !== undefined) {
    if (current === checkLink) return true;
    current = current.prevDep;
  }
  return false;
}
