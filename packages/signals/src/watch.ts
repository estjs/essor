/**
 * Reactive watchers (`watch`, `onWatcherCleanup`, `getCurrentWatcher`).
 *
 * Supports signals, computeds, reactive objects, getter functions, and arrays
 * of sources with optional `immediate`, `deep` (boolean or depth limit),
 * `once`, and `flush: 'sync' | 'post'` scheduling.
 */

import {
  EMPTY_OBJ,
  hasChanged,
  isArray,
  isFunction,
  isMap,
  isObject,
  isSet,
  noop,
  toRawType,
  warn,
} from '@estjs/shared';
import { type CleanupOwner, ReactiveEffect, addCleanup, cleanup } from './effect';
import { SignalFlags, isSignal, setActiveSub } from './graph';
import { isReactive, isShallow } from './reactive';
import type { ComputedRef } from './computed';
import type { Signal } from './signal';

export type OnCleanup = (cleanupFn: () => void) => void;
export type WatchEffect = (onCleanup: OnCleanup) => void;
export type WatchSource<T = any> = Signal<T, any> | ComputedRef<T> | (() => T);
export type WatchCallback<V = any, OV = any> = (
  value: V,
  oldValue: OV,
  onCleanup: OnCleanup,
) => any;

export interface WatchOptions<Immediate = false> {
  immediate?: Immediate;
  deep?: boolean | number;
  once?: boolean;
  flush?: 'sync' | 'post';
}

export type WatchStopHandle = () => void;

export interface WatchHandle extends WatchStopHandle {
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

const INITIAL_WATCHER_VALUE = {};
let activeWatcher: WatcherEffect | undefined = undefined;

export function getCurrentWatcher(): ReactiveEffect<any> | undefined {
  return activeWatcher;
}

export function onWatcherCleanup(
  cleanupFn: () => void,
  failSilently = false,
  owner: WatcherEffect | undefined = activeWatcher,
): void {
  if (owner) {
    const target: CleanupOwner = owner.cb
      ? (owner.cbCleanups ??= { cleanups: undefined, cleanupsLength: 0 })
      : owner;
    addCleanup(target, cleanupFn);
  } else if (__DEV__ && !failSilently) {
    warn('onWatcherCleanup() was called when there was no active watcher to associate with.');
  }
}

export class WatcherEffect extends ReactiveEffect {
  forceTrigger: boolean;
  isMultiSource: boolean;
  oldValue: any;
  cbCleanups: CleanupOwner | undefined;
  boundCleanup: OnCleanup = (fn) => onWatcherCleanup(fn, false, this);

  constructor(
    source: WatchSource | WatchSource[] | WatchEffect | object,
    public cb?: WatchCallback<any, any> | null | undefined,
    public options: WatchOptions = EMPTY_OBJ,
  ) {
    const { deep, once } = options;
    let getter: () => any;
    let forceTrigger = false;
    let isMultiSource = false;

    const deepDepth = deep === true ? Infinity : typeof deep === 'number' ? deep : 0;

    if (isSignal(source)) {
      getter = () => source.value;
      forceTrigger = isShallow(source);
    } else if (isReactive(source)) {
      getter = () => reactiveGetter(source, deep);
      forceTrigger = true;
    } else if (isArray(source)) {
      isMultiSource = true;
      forceTrigger = source.some((s) => isReactive(s) || isShallow(s));
      getter = () =>
        source.map((s) => {
          let value: unknown;
          if (isSignal(s)) value = s.value;
          else if (isReactive(s)) value = reactiveGetter(s, deep);
          else if (isFunction(s)) value = s();
          else {
            __DEV__ && warnInvalidSource(s);
            return undefined;
          }
          return cb && deepDepth > 0 ? traverse(value, deepDepth) : value;
        });
    } else if (isFunction(source)) {
      if (cb) {
        getter = source as () => any;
      } else {
        getter = () => {
          const prev = activeWatcher;
          activeWatcher = this;
          try {
            return source(this.boundCleanup);
          } finally {
            activeWatcher = prev;
          }
        };
      }
    } else {
      getter = noop;
      __DEV__ && warnInvalidSource(source);
    }

    if (cb && deepDepth > 0 && !isMultiSource) {
      const baseGetter = getter;
      getter = () => traverse(baseGetter(), deepDepth);
    }

    super(getter);
    this.flush = options.flush ?? 'sync';
    this.forceTrigger = forceTrigger;
    this.isMultiSource = isMultiSource;

    if (once && cb) {
      const origCb = cb;
      cb = (value, oldValue, onCleanup) => {
        let failed = false;
        try {
          return origCb(value, oldValue, onCleanup);
        } catch (error) {
          failed = true;
          throw error;
        } finally {
          if (failed) {
            try {
              this.stop();
            } catch {
              // Preserve the callback failure.
            }
          } else {
            this.stop();
          }
        }
      };
    }

    this.cb = cb;
    this.oldValue = isMultiSource
      ? new Array((source as []).length).fill(INITIAL_WATCHER_VALUE)
      : INITIAL_WATCHER_VALUE;
  }

  run(initialRun = false): void {
    const oldValue = this.oldValue;
    const newValue = (this.oldValue = super.run());
    if (!this.cb) return;
    if (initialRun && !this.options.immediate) return;

    if (
      initialRun ||
      this.options.deep ||
      this.forceTrigger ||
      (this.isMultiSource
        ? newValue.some((v: unknown, i: number) => hasChanged(v, oldValue[i]))
        : hasChanged(newValue, oldValue))
    ) {
      if (this.cbCleanups) cleanup(this.cbCleanups);
      const prevSub = setActiveSub();
      const prev = activeWatcher;
      activeWatcher = this;
      try {
        const resolvedOld =
          oldValue === INITIAL_WATCHER_VALUE
            ? undefined
            : this.isMultiSource && oldValue[0] === INITIAL_WATCHER_VALUE
              ? []
              : oldValue;
        this.cb(newValue, resolvedOld, this.boundCleanup);
      } finally {
        activeWatcher = prev;
        setActiveSub(prevSub);
      }
    }
  }

  override stop(): void {
    if (!this.active) return;
    try {
      super.stop();
    } finally {
      if (this.cbCleanups) cleanup(this.cbCleanups);
    }
  }
}

function reactiveGetter(source: object, deep: WatchOptions['deep']): unknown {
  if (deep) return source;
  if (isShallow(source) || deep === false || deep === 0) return traverse(source, 1);
  return traverse(source);
}

function warnInvalidSource(s: object): void {
  warn(
    'Invalid watch source: ',
    s,
    'A watch source can only be a getter/effect function, a ref, a reactive object, or an array of these types.',
  );
}

export type MapSources<T, Immediate extends boolean = false> = {
  [K in keyof T]: T[K] extends WatchSource<infer V>
    ? Immediate extends true
      ? V | undefined
      : V
    : T[K] extends object
      ? Immediate extends true
        ? T[K] | undefined
        : T[K]
      : never;
};

export function watch<T, Immediate extends boolean = false>(
  source: WatchSource<T>,
  cb: WatchCallback<T, Immediate extends true ? T | undefined : T>,
  options?: WatchOptions<Immediate>,
): WatchHandle;
export function watch<
  T extends readonly (WatchSource<unknown> | object)[],
  Immediate extends boolean = false,
>(
  sources: readonly [...T],
  cb: WatchCallback<MapSources<T, Immediate>, MapSources<T, Immediate>>,
  options?: WatchOptions<Immediate>,
): WatchHandle;
export function watch<T extends object, Immediate extends boolean = false>(
  source: T,
  cb: WatchCallback<T, Immediate extends true ? T | undefined : T>,
  options?: WatchOptions<Immediate>,
): WatchHandle;
export function watch(effect: WatchEffect, options?: WatchOptions): WatchHandle;
export function watch(
  source: WatchSource | WatchSource[] | WatchEffect | object,
  cb?: WatchCallback | WatchOptions | null,
  options: WatchOptions = EMPTY_OBJ,
): WatchHandle {
  let callback = cb as WatchCallback | null | undefined;
  let watchOptions = options;
  if (cb && typeof cb === 'object') {
    callback = undefined;
    watchOptions = cb;
  }

  const effect = new WatcherEffect(source, callback, watchOptions);
  try {
    effect.run(true);
  } catch (error) {
    try {
      effect.stop();
    } catch {
      // Preserve initial error.
    }
    throw error;
  }

  const stop = effect.stop.bind(effect) as WatchHandle;
  stop.pause = effect.pause.bind(effect);
  stop.resume = effect.resume.bind(effect);
  stop.stop = stop;
  return stop;
}

export function traverse(
  value: unknown,
  depth: number = Infinity,
  seen?: Map<unknown, number>,
): unknown {
  if (depth <= 0 || !isObject(value) || value[SignalFlags.SKIP]) return value;

  if (depth > 1) {
    seen ??= new Map();
    if ((seen.get(value) || 0) >= depth) return value;
    seen.set(value, depth);
  }
  const nextDepth = depth - 1;

  if (isSignal(value)) {
    const inner = value.value;
    if (nextDepth > 0) traverse(inner, nextDepth, seen);
  } else if (isArray(value)) {
    for (const item of value) {
      if (nextDepth > 0) traverse(item, nextDepth, seen);
    }
  } else if (isSet(value)) {
    value.forEach((v: unknown) => {
      if (nextDepth > 0) traverse(v, nextDepth, seen);
    });
  } else if (isMap(value)) {
    value.forEach((v: unknown, k: unknown) => {
      if (nextDepth > 0) {
        traverse(v, nextDepth, seen);
        traverse(k, nextDepth, seen);
      }
    });
  } else if (toRawType(value) === 'Object') {
    for (const key in value) {
      const prop = (value as Record<string, unknown>)[key];
      if (nextDepth > 0) traverse(prop, nextDepth, seen);
    }
    for (const key of Object.getOwnPropertySymbols(value)) {
      if (Object.prototype.propertyIsEnumerable.call(value, key)) {
        const prop = (value as any)[key];
        if (nextDepth > 0) traverse(prop, nextDepth, seen);
      }
    }
  }
  return value;
}
