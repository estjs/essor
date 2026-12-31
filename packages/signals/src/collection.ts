/**
 * Reactive Proxy handlers for ES collections (Map, Set, WeakMap, WeakSet).
 */

import { hasChanged, hasOwn, isMap, toRawType, warn } from '@estjs/shared';
import { SignalFlags } from './graph';
import type { Target, TriggerOpTypes } from './reactive';

type IterableCollections = (Map<any, any> | Set<any>) & Target;
type MapTypes = (Map<any, any> | WeakMap<any, any>) & Target;
type SetTypes = (Set<any> | WeakSet<any>) & Target;
type CollectionTypes = MapTypes | SetTypes;

export interface CollectionDeps {
  ITERATE_KEY: symbol;
  MAP_KEY_ITERATE_KEY: symbol;
  isShallow(value: unknown): boolean;
  toRaw<T>(value: T): T;
  toReactive<T>(value: T): T;
  track(target: object, key: unknown): void;
  trigger(target: object, type: TriggerOpTypes, key?: unknown, newValue?: unknown): void;
}

const toShallow = <T>(value: T): T => value;

export function createCollectionHandlers(
  deps: CollectionDeps,
  shallow: boolean,
): ProxyHandler<CollectionTypes> {
  const { ITERATE_KEY, MAP_KEY_ITERATE_KEY, isShallow, toRaw, toReactive, track, trigger } = deps;
  const wrap = shallow ? toShallow : toReactive;

  function checkIdentityKeys(
    target: CollectionTypes,
    has: (key: unknown) => boolean,
    key: unknown,
  ) {
    const rawKey = toRaw(key);
    if (rawKey !== key && has.call(target, rawKey)) {
      const type = toRawType(target);
      warn(
        `Reactive ${type} contains both the raw and reactive versions of the same object` +
          `${type === 'Map' ? ' as keys' : ''}, which can lead to inconsistencies.`,
      );
    }
  }

  function createIterableMethod(method: 'keys' | 'values' | 'entries' | typeof Symbol.iterator) {
    return function (this: IterableCollections, ...args: unknown[]) {
      const target = this[SignalFlags.RAW];
      const rawTarget = toRaw(target);
      const targetIsMap = isMap(rawTarget);
      const isPair = method === 'entries' || (method === Symbol.iterator && targetIsMap);
      const isKeyOnly = method === 'keys' && targetIsMap;
      const innerIterator = target[method](...args);
      track(rawTarget, isKeyOnly ? MAP_KEY_ITERATE_KEY : ITERATE_KEY);
      return Object.assign(Object.create(innerIterator), {
        next() {
          const { value, done } = innerIterator.next();
          return done
            ? { value, done }
            : { value: isPair ? [wrap(value[0]), wrap(value[1])] : wrap(value), done };
        },
      });
    };
  }

  const instrumentations: Record<PropertyKey, Function | number> = {
    get(this: MapTypes, key: unknown) {
      const target = this[SignalFlags.RAW];
      const rawTarget = toRaw(target);
      const rawKey = toRaw(key);
      if (hasChanged(key, rawKey)) track(rawTarget, key);
      track(rawTarget, rawKey);
      const { has } = Object.getPrototypeOf(rawTarget);
      if (has.call(rawTarget, key)) return wrap(target.get(key));
      if (has.call(rawTarget, rawKey)) return wrap(target.get(rawKey));
      if (target !== rawTarget) target.get(key);
    },
    get size() {
      const target = (this as unknown as IterableCollections)[SignalFlags.RAW];
      track(toRaw(target), ITERATE_KEY);
      return target.size;
    },
    has(this: CollectionTypes, key: unknown): boolean {
      const target = this[SignalFlags.RAW];
      const rawTarget = toRaw(target);
      const rawKey = toRaw(key);
      if (hasChanged(key, rawKey)) track(rawTarget, key);
      track(rawTarget, rawKey);
      return key === rawKey ? target.has(key) : target.has(key) || target.has(rawKey);
    },
    forEach(this: IterableCollections, callback: Function, thisArg?: unknown) {
      const observed = this;
      const target = observed[SignalFlags.RAW];
      track(toRaw(target), ITERATE_KEY);
      return target.forEach((value: unknown, key: unknown) =>
        callback.call(thisArg, wrap(value), wrap(key), observed),
      );
    },
    add(this: SetTypes, value: unknown) {
      const target = toRaw(this);
      const { has } = Object.getPrototypeOf(target);
      const rawValue = toRaw(value);
      const valueToAdd = !shallow && !isShallow(value) ? rawValue : value;
      const hadKey =
        has.call(target, valueToAdd) ||
        (hasChanged(value, valueToAdd) && has.call(target, value)) ||
        (hasChanged(rawValue, valueToAdd) && has.call(target, rawValue));
      if (!hadKey) {
        target.add(valueToAdd);
        trigger(target, 1 /* TriggerOpTypes.ADD */, valueToAdd, valueToAdd);
      }
      return this;
    },
    set(this: MapTypes, key: unknown, value: unknown) {
      if (!shallow && !isShallow(value)) value = toRaw(value);
      const target = toRaw(this);
      const { has, get } = Object.getPrototypeOf(target);
      let hadKey = has.call(target, key);
      if (!hadKey) {
        key = toRaw(key);
        hadKey = has.call(target, key);
      } else if (__DEV__) {
        checkIdentityKeys(target, has, key);
      }
      const oldValue = get.call(target, key);
      target.set(key, value);
      if (!hadKey) trigger(target, 1 /* TriggerOpTypes.ADD */, key, value);
      else if (hasChanged(value, oldValue)) trigger(target, 0 /* TriggerOpTypes.SET */, key, value);
      return this;
    },
    delete(this: CollectionTypes, key: unknown) {
      const target = toRaw(this);
      const { has } = Object.getPrototypeOf(target);
      let hadKey = has.call(target, key);
      if (!hadKey) {
        key = toRaw(key);
        hadKey = has.call(target, key);
      } else if (__DEV__) {
        checkIdentityKeys(target, has, key);
      }
      const result = target.delete(key);
      if (hadKey) trigger(target, 2 /* TriggerOpTypes.DELETE */, key, undefined);
      return result;
    },
    clear(this: IterableCollections) {
      const target = toRaw(this);
      const hadItems = target.size !== 0;
      const result = target.clear();
      if (hadItems) trigger(target, 3 /* TriggerOpTypes.CLEAR */, undefined, undefined);
      return result;
    },
    keys: createIterableMethod('keys'),
    values: createIterableMethod('values'),
    entries: createIterableMethod('entries'),
    [Symbol.iterator]: createIterableMethod(Symbol.iterator),
  };

  return {
    get(target: CollectionTypes, key: string | symbol, receiver: CollectionTypes) {
      if (key === SignalFlags.IS_SIGNAL || key === SignalFlags.IS_COMPUTED) return false;
      if (key === SignalFlags.IS_REACTIVE) return true;
      if (key === SignalFlags.IS_SHALLOW) return shallow;
      if (key === SignalFlags.RAW) return target;
      return Reflect.get(
        hasOwn(instrumentations, key) && key in target ? instrumentations : target,
        key,
        receiver,
      );
    },
  };
}
