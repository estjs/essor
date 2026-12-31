/**
 * Lazy derived reactive values (`computed` / `ComputedRefImpl`).
 */

import { hasChanged, isFunction, warn } from '@estjs/shared';
import { activeEffectScope } from './effect';
import {
  type Link,
  NodeFlags,
  type ReactiveNode,
  SignalFlags,
  activeSub,
  checkDirty,
  endTracking,
  link,
  shallowPropagate,
  startTracking,
} from './graph';
import type { Signal } from './signal';

declare const ComputedRefSymbol: unique symbol;
declare const WritableComputedRefSymbol: unique symbol;

interface BaseComputedRef<T, S = T> extends Signal<T, S> {
  [ComputedRefSymbol]: true;
}

/** Read-only lazy derived signal returned by `computed(getter)`. */
export interface ComputedRef<T = any> extends BaseComputedRef<T> {
  readonly value: T;
}

/** Writable derived signal returned by `computed({ get, set })`. */
export interface WritableComputedRef<T, S = T> extends BaseComputedRef<T, S> {
  [WritableComputedRefSymbol]: true;
}

export type ComputedGetter<T> = (oldValue?: T) => T;
export type ComputedSetter<T> = (newValue: T) => void;

export interface WritableComputedOptions<T, S = T> {
  get: ComputedGetter<T>;
  set: ComputedSetter<S>;
}

/** Type guard returning true if `v` is a `computed()` ref. */
export const isComputed = <T>(v: unknown): v is ComputedRef<T> =>
  !!(v && (v as Record<PropertyKey, unknown>)[SignalFlags.IS_COMPUTED]);

/** @internal */
export class ComputedRefImpl<T = any> implements ReactiveNode {
  _value: T | undefined = undefined;
  subs: Link | undefined = undefined;
  subsTail: Link | undefined = undefined;
  deps: Link | undefined = undefined;
  depsTail: Link | undefined = undefined;
  flags: NodeFlags = NodeFlags.Mutable | NodeFlags.Dirty;

  constructor(
    public fn: ComputedGetter<T>,
    private readonly setter: ComputedSetter<T> | undefined,
  ) {}

  get value(): T {
    const flags = this.flags;
    if (flags & NodeFlags.RecursedCheck) {
      throw new Error('Cycle detected in computed');
    }
    if (flags & NodeFlags.Dirty || (flags & NodeFlags.Pending && checkDirty(this.deps!, this))) {
      if (this.update()) {
        const subs = this.subs;
        if (subs !== undefined) shallowPropagate(subs);
      }
    } else if (flags & NodeFlags.Pending) {
      this.flags = flags & ~NodeFlags.Pending;
    }
    if (activeSub !== undefined) link(this, activeSub);
    else if (activeEffectScope !== undefined) activeEffectScope.trackComputed(this);
    return this._value!;
  }

  set value(newValue: T) {
    if (this.setter) {
      this.setter(newValue);
    } else if (__DEV__) {
      warn('Write operation failed: computed value is readonly');
    }
  }

  /** Re-evaluates `fn` with fresh dependency tracking; returns true if the value changed. */
  update(): boolean {
    const prevSub = startTracking(this);
    let threw = true;
    try {
      const oldValue = this._value;
      const newValue = this.fn(oldValue);
      threw = false;
      if (hasChanged(oldValue, newValue)) {
        this._value = newValue;
        return true;
      }
      return false;
    } finally {
      endTracking(this, prevSub);
      if (threw) this.flags |= NodeFlags.Dirty;
    }
  }

  get __isComputed__(): true {
    return true;
  }

  get __isSignals__(): true {
    return true;
  }
}

/**
 * Creates a lazy computed signal that re-evaluates only when read after one of
 * its reactive dependencies changes. Pass `{ get, set }` for a writable computed.
 */
export function computed<T>(getter: ComputedGetter<T>): ComputedRef<T>;
export function computed<T, S = T>(
  options: WritableComputedOptions<T, S>,
): WritableComputedRef<T, S>;
/*@__NO_SIDE_EFFECTS__*/
export function computed<T>(getterOrOptions: ComputedGetter<T> | WritableComputedOptions<T>) {
  if (isFunction(getterOrOptions)) {
    return new ComputedRefImpl(getterOrOptions, undefined) as any;
  }
  return new ComputedRefImpl(getterOrOptions.get, getterOrOptions.set) as any;
}
