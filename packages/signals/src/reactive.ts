/**
 * Deep and shallow reactive proxies (`reactive`, `shallowReactive`, `toRaw`,
 * `markRaw`), property-level `Dep` tracking/triggering, and table-driven
 * Array method instrumentations.
 *
 * `Dep` shares the same `subs`/`subsTail`/`flags` layout as `Signal` and
 * `Computed` so `graph.ts` stays monomorphic across all reactive sources.
 */

// Array instrumentations forward `arguments` to preserve native arity.
/* eslint-disable prefer-rest-params */
import {
  def,
  hasChanged,
  hasOwn,
  isArray,
  isIntegerKey,
  isMap,
  isObject,
  isSymbol,
  toRawType,
  warn,
} from '@estjs/shared';
import { createCollectionHandlers } from './collection';
import {
  type Link,
  NodeFlags,
  type ReactiveNode,
  SignalFlags,
  activeSub,
  endBatch,
  isSignal,
  link,
  propagate,
  setActiveSub,
  shallowPropagate,
  startBatch,
} from './graph';
import type { RawSymbol, Signal, UnwrapSignalSimple } from './signal';

type Primitive = string | number | boolean | bigint | symbol | undefined | null;
export type Builtin = Primitive | Function | Date | Error | RegExp;

export const enum TriggerOpTypes {
  SET = 0,
  ADD = 1,
  DELETE = 2,
  CLEAR = 3,
}

export interface Target {
  [SignalFlags.SKIP]?: boolean;
  [SignalFlags.IS_REACTIVE]?: boolean;
  [SignalFlags.IS_SHALLOW]?: boolean;
  [SignalFlags.RAW]?: any;
}

class Dep implements ReactiveNode {
  subs: Link | undefined = undefined;
  subsTail: Link | undefined = undefined;
  flags: NodeFlags = NodeFlags.Mutable;
  private version = 0;
  private lastVersion = 0;

  constructor(
    private readonly map: KeyToDepMap,
    private readonly key: unknown,
  ) {}

  trigger(): void {
    this.version++;
    this.flags |= NodeFlags.Dirty;
    if (this.subs !== undefined) propagate(this.subs);
  }

  update(): boolean {
    this.flags &= ~NodeFlags.Dirty;
    return this.lastVersion !== (this.lastVersion = this.version);
  }

  onEmpty(): void {
    this.map.delete(this.key);
  }
}

type KeyToDepMap = Map<any, Dep>;
export const targetMap: WeakMap<object, KeyToDepMap> = new WeakMap();

export const ITERATE_KEY: unique symbol = Symbol(__DEV__ ? 'Object iterate' : '');
export const MAP_KEY_ITERATE_KEY: unique symbol = Symbol(__DEV__ ? 'Map keys iterate' : '');
export const ARRAY_ITERATE_KEY: unique symbol = Symbol(__DEV__ ? 'Array iterate' : '');

function runDep(dep: Dep | undefined): void {
  if (dep !== undefined && dep.subs !== undefined) {
    dep.trigger();
  }
}

/** Tracks a property read on `target[key]` for the currently active subscriber. */
export function track(target: object, key: unknown): void {
  if (activeSub !== undefined) {
    let depsMap = targetMap.get(target);
    if (!depsMap) targetMap.set(target, (depsMap = new Map()));
    let dep = depsMap.get(key);
    if (!dep) depsMap.set(key, (dep = new Dep(depsMap, key)));
    else if (dep.flags & NodeFlags.Dirty) {
      if (dep.update() && dep.subs !== undefined) shallowPropagate(dep.subs);
    }
    link(dep, activeSub);
  }
}

/**
 * Notifies subscribers affected by a mutation on `target[key]`.
 * Batches multiple notifications (e.g. index + `ARRAY_ITERATE_KEY` + `length`)
 * into a single graph flush.
 */
export function trigger(
  target: object,
  type: TriggerOpTypes,
  key?: unknown,
  newValue?: unknown,
): void {
  const depsMap = targetMap.get(target);
  if (!depsMap) return;

  startBatch();
  if (type === TriggerOpTypes.CLEAR) {
    depsMap.forEach(runDep);
  } else {
    const targetIsArray = isArray(target);
    const isArrayIndex = targetIsArray && isIntegerKey(key);

    if (targetIsArray && key === 'length') {
      const newLength = Number(newValue);
      depsMap.forEach((dep, depKey) => {
        if (
          depKey === 'length' ||
          depKey === ARRAY_ITERATE_KEY ||
          (isIntegerKey(depKey) && Number(depKey) >= newLength)
        ) {
          runDep(dep);
        }
      });
    } else {
      if (key !== undefined || depsMap.has(undefined)) runDep(depsMap.get(key));
      if (isArrayIndex) runDep(depsMap.get(ARRAY_ITERATE_KEY));

      if (type === TriggerOpTypes.ADD) {
        if (!targetIsArray) {
          runDep(depsMap.get(ITERATE_KEY));
          if (isMap(target)) runDep(depsMap.get(MAP_KEY_ITERATE_KEY));
        } else if (isArrayIndex) {
          runDep(depsMap.get('length'));
        }
      } else if (type === TriggerOpTypes.DELETE) {
        if (!targetIsArray) {
          runDep(depsMap.get(ITERATE_KEY));
          if (isMap(target)) runDep(depsMap.get(MAP_KEY_ITERATE_KEY));
        }
      } else if (type === TriggerOpTypes.SET && isMap(target)) {
        runDep(depsMap.get(ITERATE_KEY));
      }
    }
  }
  endBatch();
}

export function getDepFromReactive(object: any, key: PropertyKey): ReactiveNode | undefined {
  return targetMap.get(object)?.get(key);
}

// Reactive proxy caches & type tags
export const reactiveMap: WeakMap<Target, any> = new WeakMap();
export const shallowReactiveMap: WeakMap<Target, any> = new WeakMap();

const enum TargetType {
  INVALID = 0,
  COMMON = 1,
  COLLECTION = 2,
}

function targetTypeMap(rawType: string): TargetType {
  switch (rawType) {
    case 'Object':
    case 'Array':
      return TargetType.COMMON;
    case 'Map':
    case 'Set':
    case 'WeakMap':
    case 'WeakSet':
      return TargetType.COLLECTION;
    default:
      return TargetType.INVALID;
  }
}

export type UnwrapNestedRefs<T> = T extends Signal ? T : UnwrapSignalSimple<T>;
declare const ReactiveMarkerSymbol: unique symbol;
export interface ReactiveMarker {
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
  [ReactiveMarkerSymbol]?: void;
}
export type Reactive<T> = UnwrapNestedRefs<T> & (T extends readonly any[] ? ReactiveMarker : {});

declare class ShallowReactiveBrandClass {
  private __shallowReactiveBrand?: never;
}
export type ShallowReactiveBrand = ShallowReactiveBrandClass;
export type ShallowReactive<T> = T & ShallowReactiveBrand;

let builtInSymbols: Set<symbol> | undefined;

function getBuiltInSymbols(): Set<symbol> {
  return (builtInSymbols ??= new Set(
    Object.getOwnPropertyNames(Symbol)
      .filter((key) => key !== 'arguments' && key !== 'caller')
      .map((key) => Symbol[key as keyof SymbolConstructor])
      .filter(isSymbol),
  ));
}

function hasOwnProperty(this: object, key: unknown) {
  if (!isSymbol(key)) key = String(key);
  const obj = toRaw(this);
  track(obj, key);
  return hasOwn(obj, key as string);
}

// Table-driven array instrumentations
const arrayProto = Array.prototype;

export function reactiveReadArray<T>(array: T[]): T[] {
  const raw = toRaw(array);
  if (raw === array) return raw;
  track(raw, ARRAY_ITERATE_KEY);
  return isShallow(array) ? raw : raw.map(toReactive);
}

export function shallowReadArray<T>(arr: T[]): T[] {
  const raw = toRaw(arr);
  if (raw !== arr) track(raw, ARRAY_ITERATE_KEY);
  return raw;
}

function createArrayIterator(
  self: unknown[],
  method: typeof Symbol.iterator | 'entries' | 'values',
  wrapEntry: (item: any) => unknown,
) {
  const arr = shallowReadArray(self);
  const iter = (arr[method] as any)() as IterableIterator<unknown> & {
    _next: IterableIterator<unknown>['next'];
  };
  if (arr !== self && !isShallow(self)) {
    iter._next = iter.next;
    iter.next = () => {
      const result = iter._next();
      if (!result.done) result.value = wrapEntry(result.value);
      return result;
    };
  }
  return iter;
}

type ArrayMethod = keyof Array<any> | 'findLast' | 'findLastIndex';

function callArrayMethod(
  self: unknown[],
  method: ArrayMethod,
  fn: (item: unknown, index: number, array: unknown[]) => unknown,
  thisArg: unknown,
  wrapResult: ((res: any) => unknown) | undefined,
  args: IArguments,
) {
  const arr = shallowReadArray(self);
  const needsWrap = arr !== self && !isShallow(self);
  const methodFn = arr[method];
  if (methodFn !== arrayProto[method]) {
    const result = methodFn.apply(self, args);
    return needsWrap ? toReactive(result) : result;
  }
  let wrappedFn = fn;
  if (arr !== self) {
    if (needsWrap) {
      wrappedFn = function (this: unknown, item, index) {
        return fn.call(this, toReactive(item), index, self);
      };
    } else if (fn.length > 2) {
      wrappedFn = function (this: unknown, item, index) {
        return fn.call(this, item, index, self);
      };
    }
  }
  const result = methodFn.call(arr, wrappedFn, thisArg);
  return needsWrap && wrapResult ? wrapResult(result) : result;
}

function reduceArray(
  self: unknown[],
  method: 'reduce' | 'reduceRight',
  fn: (acc: unknown, item: unknown, index: number, array: unknown[]) => unknown,
  args: unknown[],
) {
  const arr = shallowReadArray(self);
  const needsWrap = arr !== self && !isShallow(self);
  let wrappedFn = fn;
  let wrapInitial = false;
  if (arr !== self) {
    if (needsWrap) {
      wrapInitial = args.length === 0;
      wrappedFn = function (this: unknown, acc, item, index) {
        if (wrapInitial) {
          wrapInitial = false;
          acc = toReactive(acc);
        }
        return fn.call(this, acc, toReactive(item), index, self);
      };
    } else if (fn.length > 3) {
      wrappedFn = function (this: unknown, acc, item, index) {
        return fn.call(this, acc, item, index, self);
      };
    }
  }
  const result = (arr[method] as any)(wrappedFn, ...args);
  return wrapInitial ? toReactive(result) : result;
}

function searchProxy(
  self: unknown[],
  method: 'includes' | 'indexOf' | 'lastIndexOf',
  args: unknown[],
) {
  const arr = toRaw(self) as any;
  track(arr, ARRAY_ITERATE_KEY);
  const res = arr[method](...args);
  if ((res === -1 || res === false) && isProxy(args[0])) {
    args[0] = toRaw(args[0]);
    return arr[method](...args);
  }
  return res;
}

function noTracking(
  self: unknown[],
  method:
    'copyWithin' | 'fill' | 'pop' | 'push' | 'reverse' | 'shift' | 'sort' | 'splice' | 'unshift',
  args?: unknown[],
) {
  startBatch();
  const prevSub = setActiveSub();
  try {
    return (toRaw(self) as any)[method].apply(self, args);
  } finally {
    setActiveSub(prevSub);
    endBatch();
  }
}

function createArrayInstrumentations(): Record<PropertyKey, Function> {
  const methods: Record<PropertyKey, Function> = Object.assign(
    Object.create(null) as Record<PropertyKey, Function>,
    {
      [Symbol.iterator](this: unknown[]) {
        return createArrayIterator(this, Symbol.iterator, toReactive);
      },
      values(this: unknown[]) {
        return createArrayIterator(this, 'values', toReactive);
      },
      entries(this: unknown[]) {
        return createArrayIterator(this, 'entries', (entry: [number, unknown]) => {
          entry[1] = toReactive(entry[1]);
          return entry;
        });
      },
      concat(this: unknown[], ...args: unknown[]) {
        return reactiveReadArray(this).concat(
          ...args.map((x) => (isArray(x) ? reactiveReadArray(x) : x)),
        );
      },
      join(this: unknown[], separator?: string) {
        return reactiveReadArray(this).join(separator);
      },
      reduce(this: unknown[], fn: any, ...args: unknown[]) {
        return reduceArray(this, 'reduce', fn, args);
      },
      reduceRight(this: unknown[], fn: any, ...args: unknown[]) {
        return reduceArray(this, 'reduceRight', fn, args);
      },
    },
  );

  for (const m of ['every', 'findIndex', 'findLastIndex', 'forEach', 'map', 'some'] as const) {
    methods[m] = function (this: unknown[], fn: any, thisArg?: unknown) {
      return callArrayMethod(this, m, fn, thisArg, undefined, arguments);
    };
  }
  methods.filter = function (this: unknown[], fn: any, thisArg?: unknown) {
    return callArrayMethod(
      this,
      'filter',
      fn,
      thisArg,
      (v: unknown[]) => v.map(toReactive),
      arguments,
    );
  };
  for (const m of ['find', 'findLast'] as const) {
    methods[m] = function (this: unknown[], fn: any, thisArg?: unknown) {
      return callArrayMethod(this, m, fn, thisArg, toReactive, arguments);
    };
  }
  for (const m of ['includes', 'indexOf', 'lastIndexOf'] as const) {
    methods[m] = function (this: unknown[], ...args: unknown[]) {
      return searchProxy(this, m, args);
    };
  }
  for (const m of [
    'copyWithin',
    'fill',
    'pop',
    'push',
    'reverse',
    'shift',
    'sort',
    'splice',
    'unshift',
  ] as const) {
    methods[m] = function (this: unknown[]) {
      return noTracking(this, m, arguments as unknown as unknown[]);
    };
  }
  for (const m of ['toReversed', 'toSorted', 'toSpliced'] as const) {
    methods[m] = function (this: unknown[], ...args: unknown[]) {
      return (reactiveReadArray(this) as any)[m](...args);
    };
  }
  return methods;
}

export const arrayInstrumentations: Record<PropertyKey, Function> =
  /*@__PURE__*/ createArrayInstrumentations();

function createReactiveHandler(isShallowFlag: boolean): ProxyHandler<Target> {
  const proxyMap = isShallowFlag ? shallowReactiveMap : reactiveMap;
  return {
    get(target: Target, key: string | symbol, receiver: object): any {
      if (key === SignalFlags.IS_SIGNAL || key === SignalFlags.IS_COMPUTED) return false;
      if (key === SignalFlags.SKIP) return target[SignalFlags.SKIP];
      if (key === SignalFlags.IS_REACTIVE) return true;
      if (key === SignalFlags.IS_SHALLOW) return isShallowFlag;
      if (key === SignalFlags.ARRAY_ITERATE && isArray(target)) {
        track(target, ARRAY_ITERATE_KEY);
        return target;
      }
      if (key === SignalFlags.WRAP_ITEM) return isShallowFlag ? undefined : toReactive;
      if (key === SignalFlags.RAW) {
        if (
          receiver === proxyMap.get(target) ||
          Object.getPrototypeOf(target) === Object.getPrototypeOf(receiver)
        ) {
          return target;
        }
        return undefined;
      }

      const targetIsArray = isArray(target);
      if (targetIsArray) {
        const fn = arrayInstrumentations[key];
        if (fn !== undefined) return fn;
      }
      if (key === 'hasOwnProperty') return hasOwnProperty;

      const res = Reflect.get(target, key, receiver);
      if (isSymbol(key) ? getBuiltInSymbols().has(key) : key === '__proto__') return res;

      track(target, key);
      if (isShallowFlag) return res;
      if (isSignal(res)) return targetIsArray && isIntegerKey(key) ? res : res.value;
      if (isObject(res)) return reactive(res);
      return res;
    },

    set(
      target: Record<PropertyKey, unknown>,
      key: string | symbol,
      value: unknown,
      receiver: object,
    ): boolean {
      let oldValue = target[key];
      const isArrayIndex = isArray(target) && isIntegerKey(key);
      if (!isShallowFlag) {
        if (!isShallow(value)) {
          oldValue = toRaw(oldValue);
          value = toRaw(value);
        }
        if (!isArrayIndex && isSignal(oldValue) && !isSignal(value)) {
          oldValue.value = value;
          return true;
        }
      }

      const hadKey = isArrayIndex
        ? Number(key) < (target as unknown as unknown[]).length
        : hasOwn(target, key);
      const result = Reflect.set(target, key, value, receiver);
      if (target === toRaw(receiver) && result) {
        if (!hadKey) trigger(target, TriggerOpTypes.ADD, key, value);
        else if (hasChanged(value, oldValue)) trigger(target, TriggerOpTypes.SET, key, value);
      }
      return result;
    },

    deleteProperty(target: Record<PropertyKey, unknown>, key: string | symbol): boolean {
      const hadKey = hasOwn(target, key);
      const result = Reflect.deleteProperty(target, key);
      if (result && hadKey) trigger(target, TriggerOpTypes.DELETE, key, undefined);
      return result;
    },

    has(target: Record<PropertyKey, unknown>, key: string | symbol): boolean {
      const result = Reflect.has(target, key);
      if (!isSymbol(key) || !getBuiltInSymbols().has(key)) track(target, key);
      return result;
    },

    ownKeys(target: Record<PropertyKey, unknown>): (string | symbol)[] {
      track(target, isArray(target) ? 'length' : ITERATE_KEY);
      return Reflect.ownKeys(target);
    },
  };
}

export const mutableHandlers: ProxyHandler<object> = /*@__PURE__*/ createReactiveHandler(false);
export const shallowReactiveHandlers: ProxyHandler<object> =
  /*@__PURE__*/ createReactiveHandler(true);

const collectionDeps = {
  ITERATE_KEY,
  MAP_KEY_ITERATE_KEY,
  isShallow,
  toRaw,
  toReactive: <T>(v: T) => toReactive(v),
  track,
  trigger,
};
export const mutableCollectionHandlers: ProxyHandler<any> = /*@__PURE__*/ createCollectionHandlers(
  collectionDeps,
  false,
);
export const shallowCollectionHandlers: ProxyHandler<any> = /*@__PURE__*/ createCollectionHandlers(
  collectionDeps,
  true,
);

function createReactiveObject(
  target: Target,
  baseHandlers: ProxyHandler<any>,
  collectionHandlers: ProxyHandler<any>,
  proxyMap: WeakMap<Target, any>,
) {
  if (!isObject(target)) {
    if (__DEV__) warn(`value cannot be made reactive: ${String(target)}`);
    return target;
  }
  if (isSignal(target)) return target;
  if (target[SignalFlags.RAW]) return target;
  if (target[SignalFlags.SKIP] || !Object.isExtensible(target)) return target;
  const existing = proxyMap.get(target);
  if (existing) return existing;
  const targetType = targetTypeMap(toRawType(target));
  if (targetType === TargetType.INVALID) return target;
  const proxy = new Proxy(
    target,
    targetType === TargetType.COLLECTION ? collectionHandlers : baseHandlers,
  );
  proxyMap.set(target, proxy);
  return proxy;
}

export function reactive<T extends object>(target: T): Reactive<T>;
/*@__NO_SIDE_EFFECTS__*/
export function reactive(target: object) {
  return createReactiveObject(target, mutableHandlers, mutableCollectionHandlers, reactiveMap);
}

/*@__NO_SIDE_EFFECTS__*/
export function shallowReactive<T extends object>(target: T): ShallowReactive<T> {
  return createReactiveObject(
    target,
    shallowReactiveHandlers,
    shallowCollectionHandlers,
    shallowReactiveMap,
  );
}

/*@__NO_SIDE_EFFECTS__*/
export function isReactive(value: unknown): boolean {
  return !!(value && (value as Target)[SignalFlags.IS_REACTIVE]);
}

/*@__NO_SIDE_EFFECTS__*/
export function isShallow(value: unknown): boolean {
  return !!(value && (value as Target)[SignalFlags.IS_SHALLOW]);
}

/*@__NO_SIDE_EFFECTS__*/
export function isProxy(value: any): boolean {
  return value ? !!value[SignalFlags.RAW] : false;
}

/*@__NO_SIDE_EFFECTS__*/
export function toRaw<T>(observed: T): T {
  const raw = observed && (observed as Target)[SignalFlags.RAW];
  return raw ? toRaw(raw) : observed;
}

export type Raw<T> = T & { [RawSymbol]?: true };

export function markRaw<T extends object>(value: T): Raw<T> {
  if (!hasOwn(value, SignalFlags.SKIP) && Object.isExtensible(value)) {
    def(value, SignalFlags.SKIP, true);
  }
  return value;
}

/*@__NO_SIDE_EFFECTS__*/
export function isMarkedRaw(value: unknown): boolean {
  return !!(value && (value as Target)[SignalFlags.SKIP]);
}

export const toReactive = <T extends unknown>(value: T): T =>
  isObject(value) ? (reactive(value) as T) : value;
/* eslint-enable prefer-rest-params */
