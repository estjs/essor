/**
 * Reactive signals (`signal`, `shallowSignal`, `customSignal`) and signal
 * conversion/unwrapping utilities (`toSignal`, `toSignals`, `unSignal`,
 * `toValue`, `proxySignals`, `triggerSignal`).
 *
 * `SignalImpl` stays completely free of `./reactive` so pure-primitive apps
 * compiled to `shallowSignal()` tree-shake the proxy/collection layer away.
 * Derived `computed()` lives in `./computed`.
 */

import {
  hasChanged,
  isArray,
  isFunction,
  isIntegerKey,
  isObject,
  isSymbol,
  warn,
} from '@estjs/shared';
import {
  type Link,
  NodeFlags,
  type ReactiveNode,
  SignalFlags,
  activeSub,
  batchDepth,
  flush,
  isSignal,
  link,
  propagate,
  shallowPropagate,
} from './graph';
import {
  type Builtin,
  type ShallowReactiveBrand,
  type Target,
  getDepFromReactive,
  isProxy,
  isReactive,
  isShallow,
  toRaw,
  toReactive,
} from './reactive';
import type { ComputedRef, WritableComputedRef } from './computed';

type IfAny<T, Y, N> = 0 extends 1 & T ? Y : N;

export declare const RawSymbol: unique symbol;
declare const ShallowSignalMarker: unique symbol;

/** Reactive value container whose `.value` getter tracks reads and setter notifies subscribers. */
export interface Signal<T = any, S = T> {
  get value(): T;
  set value(_: S);
  [SignalFlags.IS_SIGNAL]: true;
}

/** Signal whose `.value` tracks only root assignment without deep reactive wrapping. */
export type ShallowSignal<T = any, S = T> = Signal<T, S> & {
  [ShallowSignalMarker]?: true;
};

export { isSignal };

const FORCE_TRIGGER = Symbol();

/** Type guard returning true if `value` is a shallow signal created via `shallowSignal()`. */
export function isShallowSignal(value: any): boolean {
  return isSignal(value) && !!(value as any)[SignalFlags.IS_SHALLOW];
}

/**
 * Creates a deep reactive signal. Object/array values are automatically wrapped
 * via `toReactive()`; existing deep signals are returned as-is.
 */
export function signal<T>(
  value: T,
): [T] extends [Signal] ? IfAny<T, Signal<T>, T> : Signal<UnwrapSignal<T>, UnwrapSignal<T> | T>;
export function signal<T = any>(): Signal<T | undefined>;
/*@__NO_SIDE_EFFECTS__*/
export function signal(value?: unknown) {
  if (isSignal(value) && !(value as any)[SignalFlags.IS_SHALLOW]) return value;
  return new DeepSignalImpl(value);
}

/**
 * Creates a shallow signal that triggers subscribers only when `.value` itself
 * is reassigned. Preferred for primitives and immutable references because it
 * avoids importing `reactive.ts`.
 */
export function shallowSignal<T>(
  value: T,
): Signal extends T
  ? T extends Signal
    ? IfAny<T, ShallowSignal<T>, T>
    : ShallowSignal<T>
  : ShallowSignal<T>;
export function shallowSignal<T = any>(): ShallowSignal<T | undefined>;
/*@__NO_SIDE_EFFECTS__*/
export function shallowSignal(value?: unknown) {
  if (isSignal(value) && !!(value as any)[SignalFlags.IS_SHALLOW]) return value;
  return new SignalImpl(value);
}

class SignalImpl<T = any> implements ReactiveNode {
  subs: Link | undefined = undefined;
  subsTail: Link | undefined = undefined;
  flags: NodeFlags;
  _value: T;
  protected _oldValue: T;

  constructor(value: T) {
    this.flags = NodeFlags.Mutable | NodeFlags.IsShallow;
    this._oldValue = this._value = value;
  }

  get __isShallow__(): boolean {
    return (this.flags & NodeFlags.IsShallow) !== 0;
  }

  get __isSignals__(): true {
    return true;
  }

  get value(): T {
    if ((!batchDepth || activeSub !== undefined) && this.flags & NodeFlags.Dirty) {
      if (this.update()) {
        const subs = this.subs;
        if (subs !== undefined) shallowPropagate(subs);
      }
    }
    if (activeSub !== undefined) link(this, activeSub);
    return this._value;
  }

  set value(newValue: T) {
    if (!hasChanged(newValue, this._value)) return;
    this.flags |= NodeFlags.Dirty;
    this._value = newValue;
    this._notify();
  }

  /** @internal */
  forceTrigger(): void {
    this._oldValue = FORCE_TRIGGER as any;
    this.flags |= NodeFlags.Dirty;
    this._notify();
  }

  protected _notify(): void {
    const subs = this.subs;
    if (subs !== undefined) {
      propagate(subs);
      if (!batchDepth) flush();
    } else {
      this.update();
    }
  }

  /** @internal */
  update(): boolean {
    this.flags &= ~NodeFlags.Dirty;
    return hasChanged(this._oldValue, (this._oldValue = this._value));
  }
}

class DeepSignalImpl<T = any> extends SignalImpl<T> {
  private _rawValue: T;

  constructor(value: T) {
    super(value);
    this.flags = NodeFlags.Mutable;
    this._rawValue = value;
    if (value !== null && typeof value === 'object') {
      const useDirect = isShallow(value) || isSignal(value);
      const raw = useDirect ? value : toRaw(value);
      this._oldValue = this._rawValue = raw;
      this._value = useDirect ? raw : toReactive(raw);
    }
  }

  override update(): boolean {
    this.flags &= ~NodeFlags.Dirty;
    return hasChanged(this._oldValue, (this._oldValue = this._rawValue));
  }

  override get value(): T {
    return super.value;
  }

  override set value(newValue: T) {
    const oldValue = this._rawValue;
    if (newValue === null || typeof newValue !== 'object') {
      if (!hasChanged(newValue, oldValue)) return;
      this.flags |= NodeFlags.Dirty;
      this._rawValue = this._value = newValue;
    } else {
      const useDirect = isShallow(newValue) || isSignal(newValue);
      const raw = useDirect ? newValue : toRaw(newValue);
      if (!hasChanged(raw, oldValue)) return;
      this.flags |= NodeFlags.Dirty;
      this._rawValue = raw;
      this._value = useDirect ? raw : toReactive(raw);
    }
    this._notify();
  }
}

/** Forces notification of all subscribers of `s`, even after in-place mutations to a shallow signal. */
export function triggerSignal(s: Signal): void {
  if (!isSignal(s)) return;
  const node = ((s as unknown as { dep?: ReactiveNode }).dep ?? s) as ReactiveNode & {
    forceTrigger?: () => void;
    trigger?: () => void;
  };
  if (node.forceTrigger) {
    node.forceTrigger();
  } else if (node.trigger) {
    node.trigger();
    if (!batchDepth) flush();
  } else if (node.subs !== undefined) {
    propagate(node.subs);
    if (!batchDepth) flush();
  }
}

export type MaybeSignal<T = any> = T | Signal<T> | ShallowSignal<T> | WritableComputedRef<T>;
export type MaybeSignalOrGetter<T = any> = MaybeSignal<T> | ComputedRef<T> | (() => T);

export function unSignal<T>(s: MaybeSignal<T> | ComputedRef<T>): T {
  return isSignal(s) ? s.value : s;
}

export function toValue<T>(source: MaybeSignalOrGetter<T>): T {
  return isFunction(source) ? source() : unSignal(source);
}

const shallowUnwrapHandlers: ProxyHandler<any> = {
  get: (target, key, receiver) =>
    key === SignalFlags.RAW ? target : unSignal(Reflect.get(target, key, receiver)),
  set: (target, key, value, receiver) => {
    const oldValue = target[key];
    if (isSignal(oldValue) && !isSignal(value)) {
      oldValue.value = value;
      return true;
    }
    return Reflect.set(target, key, value, receiver);
  },
};

export function proxySignals<T extends object>(objectWithSignals: T): ShallowUnwrapSignal<T> {
  return isReactive(objectWithSignals)
    ? (objectWithSignals as ShallowUnwrapSignal<T>)
    : new Proxy(objectWithSignals, shallowUnwrapHandlers);
}

export type CustomSignalFactory<T, S = T> = (
  track: () => void,
  trigger: () => void,
) => {
  get: () => T;
  set: (value: S) => void;
};

class CustomSignalImpl<T, S = T> implements ReactiveNode {
  subs: Link | undefined = undefined;
  subsTail: Link | undefined = undefined;
  flags: NodeFlags = NodeFlags.Mutable;
  private version = 0;
  private lastVersion = 0;
  private readonly _get: () => T;
  private readonly _set: (value: S) => void;
  public _value: T = undefined!;

  get __isSignals__(): true {
    return true;
  }

  constructor(factory: CustomSignalFactory<T, S>) {
    const { get, set } = factory(
      () => {
        if (this.flags & NodeFlags.Dirty) {
          if (this.update() && this.subs !== undefined) shallowPropagate(this.subs);
        }
        if (activeSub !== undefined) link(this, activeSub);
      },
      () => {
        this.trigger();
        if (!batchDepth) flush();
      },
    );
    this._get = get;
    this._set = set;
  }

  /** @internal */
  trigger(): void {
    this.version++;
    this.flags |= NodeFlags.Dirty;
    if (this.subs !== undefined) propagate(this.subs);
  }

  /** @internal */
  update(): boolean {
    this.flags &= ~NodeFlags.Dirty;
    return this.lastVersion !== (this.lastVersion = this.version);
  }

  get value(): T {
    return (this._value = this._get());
  }

  set value(newVal: S) {
    this._set(newVal);
  }
}

export function customSignal<T, S = T>(factory: CustomSignalFactory<T, S>): Signal<T, S> {
  return new CustomSignalImpl(factory);
}

export type ToSignals<T = any> = {
  [K in keyof T]: ToSignal<T[K]>;
};

type ArrayStringKey<T> = T extends readonly any[]
  ? number extends T['length']
    ? `${number}`
    : never
  : never;

type ToSignalKey<T> = keyof T | ArrayStringKey<T>;

type ToSignalValue<T extends object, K extends ToSignalKey<T>> = K extends keyof T
  ? T[K]
  : T extends readonly (infer V)[]
    ? K extends ArrayStringKey<T>
      ? V
      : never
    : never;

/*@__NO_SIDE_EFFECTS__*/
export function toSignals<T extends object>(object: T): ToSignals<T> {
  if (!isObject(object)) {
    if (__DEV__) warn('toSignals() expects an object or array as its argument.');
    return {} as ToSignals<T>;
  }
  const ret: any = isArray(object) ? new Array(object.length) : {};
  for (const key in object) {
    ret[key] = new ObjectSignalImpl(object, key);
  }
  return ret;
}

class ObjectSignalImpl<T extends object, K extends keyof T> {
  public _value: T[K] = undefined!;
  private readonly _raw: T;
  private readonly _key: K;
  private readonly _shallow: boolean;

  get __isSignals__(): true {
    return true;
  }

  constructor(
    private readonly _object: T,
    key: K,
    private readonly _defaultValue?: T[K],
  ) {
    this._key = (isSymbol(key) ? key : String(key)) as K;
    this._raw = toRaw(_object);

    let shallow = true;
    let obj = _object;
    if (!isArray(_object) || isSymbol(this._key) || !isIntegerKey(this._key)) {
      do {
        shallow = !isProxy(obj) || isShallow(obj);
      } while (shallow && (obj = (obj as Target)[SignalFlags.RAW]));
    }
    this._shallow = shallow;
  }

  get value() {
    let val = this._object[this._key];
    if (this._shallow) val = unSignal(val);
    return (this._value = val === undefined ? this._defaultValue! : val);
  }

  set value(newVal) {
    if (this._shallow && isSignal(this._raw[this._key])) {
      const nested = this._object[this._key];
      if (isSignal(nested)) {
        nested.value = newVal;
        return;
      }
    }
    this._object[this._key] = newVal;
  }

  get dep(): ReactiveNode | undefined {
    return getDepFromReactive(this._raw, this._key);
  }
}

class GetterSignalImpl<T> {
  public _value: T = undefined!;
  constructor(private readonly _getter: () => T) {}

  get __isSignals__(): true {
    return true;
  }
  get value() {
    return (this._value = this._getter());
  }
}

export type ToSignal<T> = IfAny<T, Signal<T>, [T] extends [Signal] ? T : Signal<T>>;

export function toSignal<T>(
  value: T,
): T extends () => infer R ? Readonly<Signal<R>> : T extends Signal ? T : Signal<UnwrapSignal<T>>;
export function toSignal<T extends object, K extends ToSignalKey<T>>(
  object: T,
  key: K,
): ToSignal<ToSignalValue<T, K>>;
export function toSignal<T extends object, K extends ToSignalKey<T>>(
  object: T,
  key: K,
  defaultValue: ToSignalValue<T, K>,
): ToSignal<Exclude<ToSignalValue<T, K>, undefined>>;
/*@__NO_SIDE_EFFECTS__*/
export function toSignal(
  source: Record<PropertyKey, any> | MaybeSignal,
  key?: PropertyKey,
  defaultValue?: unknown,
): Signal {
  if (isSignal(source)) return source;
  if (isFunction(source)) return new GetterSignalImpl(source);
  if (isObject(source) && arguments.length > 1) {
    return new ObjectSignalImpl(source, key!, defaultValue);
  }
  return signal(source);
}

export interface SignalUnwrapBailTypes {}

export type ShallowUnwrapSignal<T> = T extends ShallowReactiveBrand
  ? T
  : {
      [K in keyof T]: DistributeSignal<T[K]>;
    };

type DistributeSignal<T> = T extends Signal<infer V, unknown> ? V : T;

export type UnwrapSignal<T> =
  T extends ShallowSignal<infer V, unknown>
    ? V
    : T extends Signal<infer V, unknown>
      ? UnwrapSignalSimple<V>
      : UnwrapSignalSimple<T>;

export type UnwrapSignalSimple<T> = T extends
  Builtin | Signal | SignalUnwrapBailTypes[keyof SignalUnwrapBailTypes] | { [RawSymbol]?: true }
  ? T
  : T extends ShallowReactiveBrand
    ? T
    : T extends Map<infer K, infer V>
      ? Map<K, UnwrapSignalSimple<V>> & UnwrapSignal<Omit<T, keyof Map<any, any>>>
      : T extends WeakMap<infer K, infer V>
        ? WeakMap<K, UnwrapSignalSimple<V>> & UnwrapSignal<Omit<T, keyof WeakMap<any, any>>>
        : T extends Set<infer V>
          ? Set<UnwrapSignalSimple<V>> & UnwrapSignal<Omit<T, keyof Set<any>>>
          : T extends WeakSet<infer V>
            ? WeakSet<UnwrapSignalSimple<V>> & UnwrapSignal<Omit<T, keyof WeakSet<any>>>
            : T extends ReadonlyArray<any>
              ? { [K in keyof T]: UnwrapSignalSimple<T[K]> }
              : T extends object
                ? {
                    [P in keyof T]: P extends symbol ? T[P] : UnwrapSignal<T[P]>;
                  }
                : T;
