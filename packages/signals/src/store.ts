/**
 * Modular reactive store (`createStore`) with reactive state, cached computed
 * getters, batched actions, `$patch`/`$reset`/`$subscribe`/`$onAction`, and
 * automatic disposal when created inside an active `EffectScope`.
 */

import {
  hasOwn,
  isFunction,
  isMap,
  isObject,
  isPlainObject,
  isPromise,
  isSet,
  isString,
} from '@estjs/shared';
import { effectScope, getCurrentScope, onCleanupScope } from './effect';
import { NodeFlags, batch } from './graph';
import { type Reactive, reactive, toRaw } from './reactive';
import { computed } from './computed';
import { WatcherEffect } from './watch';

export type State = Record<string, any>;
export type Getters<S extends State> = Record<string, (state: S) => any>;
export type Actions = Record<string, (...args: any[]) => any>;

type ActionMethods<A extends object> = {
  [K in keyof A]: A[K] extends (...args: any[]) => any ? A[K] : never;
};
type ActionDefinitions<A extends object> = { [K in keyof A]: A[K] };
export type GetterValues<G extends object> = {
  readonly [K in keyof G]: G[K] extends (...args: any[]) => infer T ? T : never;
};
type GetterDefinitions<S extends object, V extends object> = {
  [K in keyof V]: (state: S) => V[K];
};
type NonFunctionProps<T> = {
  [K in keyof T as T[K] extends (...args: any[]) => any ? never : K]: T[K];
};
type ExtractActions<T> = {
  [K in keyof T as T[K] extends (...args: any[]) => any ? K : never]: T[K];
};
type InferStoreFromClass<T extends new () => any> = T extends new () => infer Instance
  ? StoreInstance<NonFunctionProps<Instance>, NonFunctionProps<Instance>, ExtractActions<Instance>>
  : never;

type PatchFunction = (...args: any[]) => any;
type AtomicPatchValue =
  | readonly unknown[]
  | Map<unknown, unknown>
  | Set<unknown>
  | WeakMap<object, unknown>
  | WeakSet<object>
  | Date
  | RegExp
  | Error
  | PromiseLike<unknown>
  | ArrayBuffer
  | ArrayBufferView
  | PatchFunction;
type FunctionKeys<T extends object> = {
  [K in keyof T]-?: T[K] extends PatchFunction ? K : never;
}[keyof T];
export type PatchPayload<T> = T extends AtomicPatchValue
  ? T
  : T extends object
    ? FunctionKeys<T> extends never
      ? { [K in keyof T]?: PatchPayload<T[K]> }
      : T
    : T;

export type StoreMutation<S extends object> =
  | { readonly type: 'direct' }
  | { readonly type: 'patch object'; readonly payload: PatchPayload<S> }
  | { readonly type: 'patch function' }
  | { readonly type: 'reset' };

export interface StoreSubscribeOptions {
  detached?: boolean;
}

export type StoreCallback<S extends object> = (
  mutation: StoreMutation<S>,
  state: Reactive<S>,
) => void;

export interface ActionListenerContext<TStore = unknown> {
  readonly name: string;
  readonly store: TStore;
  readonly args: readonly unknown[];
  after(callback: (result: unknown) => void): void;
  onError(callback: (error: unknown) => void): void;
}

export type ActionCallback<TStore = unknown> = (context: ActionListenerContext<TStore>) => void;

export interface StoreOptions<S extends object, G extends object, A extends object> {
  state: () => S;
  getters?: G & {
    [K in keyof G]: G[K] extends (...args: any[]) => infer T ? (state: S) => T : never;
  } & ThisType<void>;
  actions?: A & ActionMethods<A> & ThisType<Store<S, G, A>>;
}

export interface StoreBuiltins<S extends object, TStore> {
  readonly $state: S;
  $patch(payload: PatchPayload<S> | ((state: S) => void)): void;
  $reset(): void;
  $subscribe(callback: StoreCallback<S>, options?: StoreSubscribeOptions): () => void;
  $onAction(callback: ActionCallback<TStore>, options?: StoreSubscribeOptions): () => void;
  $dispose(): void;
}

type StoreInstance<S extends object, V extends object, A extends object> = S &
  Readonly<V> &
  ActionMethods<A> &
  StoreBuiltins<S, StoreInstance<S, V, A>>;

type ActionThis<S extends object, V extends object, A extends object> = S &
  Readonly<V> &
  ActionDefinitions<A> &
  StoreBuiltins<S, S & Readonly<V> & ActionDefinitions<A>>;

export type Store<S extends object, G extends object, A extends object> = StoreInstance<
  S,
  GetterValues<G>,
  A
>;

interface InferredStoreOptions<S extends object, V extends object, A extends object> {
  state: () => S;
  getters?: GetterDefinitions<S, V> & ThisType<void>;
  actions?: ActionDefinitions<A> & ThisType<ActionThis<NoInfer<S>, NoInfer<V>, A>>;
}

interface Failure {
  readonly failed: boolean;
  readonly value: unknown;
}

const NO_FAILURE: Failure = { failed: false, value: undefined };
const DIRECT_MUTATION = { type: 'direct' } as const;
const BUILTIN_NAMES = new Set([
  '$dispose',
  '$onAction',
  '$patch',
  '$reset',
  '$state',
  '$subscribe',
]);

export function createStore<S extends object, V extends object = {}, A extends object = {}>(
  options: InferredStoreOptions<S, V, A>,
): () => StoreInstance<S, V, A>;
export function createStore<T extends new () => any>(StoreClass: T): () => InferStoreFromClass<T>;
export function createStore(optionsOrClass: any): () => Store<any, any, any> {
  if (!optionsOrClass) throw new TypeError('Store definition is required');
  if (isFunction(optionsOrClass)) {
    const options = classToStoreOptions(optionsOrClass);
    return () => createStoreInstance(options);
  }
  if (!isFunction(optionsOrClass.state)) throw new TypeError('Store state must be a function');
  return () => createStoreInstance(optionsOrClass);
}

function classToStoreOptions<T extends new () => any>(StoreClass: T): StoreOptions<any, any, any> {
  const getters: Record<PropertyKey, (state: any, store?: any) => any> = {};
  const actions: Record<PropertyKey, (...args: any[]) => any> = {};

  let proto: object | null = StoreClass.prototype;
  while (proto && proto !== Object.prototype) {
    for (const key of Reflect.ownKeys(proto)) {
      if (key === 'constructor' || hasOwn(getters, key) || hasOwn(actions, key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(proto, key);
      if (!descriptor) continue;
      if (descriptor.get) {
        const getter = descriptor.get;
        getters[key] = (state: any, store?: any) => getter.call(store ?? state);
      } else if (isFunction(descriptor.value)) {
        actions[key] = descriptor.value;
      }
    }
    proto = Object.getPrototypeOf(proto);
  }

  return {
    state: () => {
      const instance = new StoreClass();
      const state: Record<PropertyKey, any> = {};
      for (const key of enumerableKeys(instance)) state[key] = instance[key];
      return state;
    },
    getters: Reflect.ownKeys(getters).length > 0 ? getters : undefined,
    actions: Reflect.ownKeys(actions).length > 0 ? actions : undefined,
  };
}

function runSafely<T>(callbacks: Iterable<T>, invoke: (cb: T) => void): Failure {
  let failed = false;
  let firstError: unknown;
  for (const callback of callbacks) {
    try {
      invoke(callback);
    } catch (error) {
      if (!failed) {
        failed = true;
        firstError = error;
      }
    }
  }
  return failed ? { failed: true, value: firstError } : NO_FAILURE;
}

function createStoreInstance<S extends object, G extends object, A extends object>(
  options: StoreOptions<S, G, A>,
): Store<S, G, A> {
  const initialState = options.state();
  assertState(initialState);

  const state = reactive(initialState) as Record<PropertyKey, any>;
  const getters = (options.getters ?? {}) as Record<PropertyKey, any>;
  const actions = (options.actions ?? {}) as Record<PropertyKey, any>;
  const stateKeys = enumerableKeys(initialState);
  const getterKeys = enumerableKeys(getters);
  const actionKeys = enumerableKeys(actions);

  validateNames(stateKeys, getterKeys, actionKeys);
  validateFunctions(getters, getterKeys, 'getter');
  validateFunctions(actions, actionKeys, 'action');

  const target: Record<PropertyKey, any> = {};
  const store = target as Store<S, G, A>;
  let flattenedStateKeys = new Set<PropertyKey>();

  const storeScope = effectScope(true);
  const subscribers = new Set<StoreCallback<S>>();
  const actionListeners = new Set<ActionCallback<Store<S, G, A>>>();
  let pendingMutation: StoreMutation<S> | undefined;
  let stateWatcher: WatcherEffect | undefined;
  let disposed = false;

  const assertActive = (): void => {
    if (disposed) throw new Error('Store has been disposed');
  };

  const dispatchSubscribers = (): void => {
    const mutation = pendingMutation ?? DIRECT_MUTATION;
    pendingMutation = undefined;
    const failure = runSafely([...subscribers], (cb) => cb(mutation, state as Reactive<S>));
    if (failure.failed) throw failure.value;
  };

  const ensureWatch = (): void => {
    if (stateWatcher) return;
    const watcher = storeScope.run(() => new WatcherEffect(state, dispatchSubscribers))!;
    try {
      watcher.run(true);
    } catch (error) {
      watcher.stop();
      throw error;
    }
    stateWatcher = watcher;
  };

  const stopSharedWatch = (): void => {
    if (subscribers.size || !stateWatcher) return;
    const watcher = stateWatcher;
    stateWatcher = undefined;
    watcher.stop();
    pendingMutation = undefined;
  };

  const syncStateProperties = (keys: PropertyKey[]): void => {
    const nextKeys = new Set(keys);
    for (const key of flattenedStateKeys) {
      if (!nextKeys.has(key)) delete target[key];
    }
    for (const key of keys) {
      if (flattenedStateKeys.has(key)) continue;
      Object.defineProperty(target, key, {
        configurable: true,
        enumerable: true,
        get: () => state[key],
        set: (value) => {
          state[key] = value;
        },
      });
    }
    flattenedStateKeys = nextKeys;
  };

  const withMutation = <T>(mutation: StoreMutation<S>, fn: () => T): T => {
    const shouldTag = !!stateWatcher && subscribers.size > 0 && pendingMutation === undefined;
    if (shouldTag) pendingMutation = mutation;
    try {
      return batch(fn);
    } finally {
      const hasPendingFlush =
        !!stateWatcher && (stateWatcher.flags & (NodeFlags.Dirty | NodeFlags.Pending)) !== 0;
      if (shouldTag && pendingMutation === mutation && !hasPendingFlush) {
        pendingMutation = undefined;
      }
      if (!stateWatcher || subscribers.size === 0) pendingMutation = undefined;
    }
  };

  const patch = (payloadOrMutator: PatchPayload<S> | ((state: S) => void)): void => {
    assertActive();
    if (isFunction(payloadOrMutator)) {
      withMutation({ type: 'patch function' }, () => payloadOrMutator(state as S));
      return;
    }
    if (!isPlainObject(payloadOrMutator)) {
      throw new TypeError('Store patch must be a plain object or function');
    }
    withMutation({ type: 'patch object', payload: payloadOrMutator }, () =>
      mergePatch(state, payloadOrMutator),
    );
  };

  const reset = (): void => {
    assertActive();
    const nextState = options.state() as Record<PropertyKey, any>;
    assertState(nextState);
    const nextStateKeys = enumerableKeys(nextState);
    validateNames(nextStateKeys, getterKeys, actionKeys);
    withMutation({ type: 'reset' }, () => {
      syncStateProperties(nextStateKeys);
      for (const key of enumerableKeys(state)) {
        if (!hasOwn(nextState, key)) delete state[key];
      }
      for (const key of nextStateKeys) {
        state[key] = nextState[key];
      }
    });
  };

  const subscribe = (
    callback: StoreCallback<S>,
    subscribeOptions: StoreSubscribeOptions = {},
  ): (() => void) => {
    assertActive();
    const wrapper: StoreCallback<S> = (m, s) => callback(m, s);
    subscribers.add(wrapper);
    try {
      ensureWatch();
    } catch (error) {
      subscribers.delete(wrapper);
      throw error;
    }
    const unsubscribe = () => {
      if (!subscribers.delete(wrapper)) return;
      stopSharedWatch();
    };
    bindToCurrentScope(unsubscribe, subscribeOptions.detached);
    return unsubscribe;
  };

  const onAction = (
    callback: ActionCallback<Store<S, G, A>>,
    subscribeOptions: StoreSubscribeOptions = {},
  ): (() => void) => {
    assertActive();
    const wrapper: ActionCallback<Store<S, G, A>> = (ctx) => callback(ctx);
    actionListeners.add(wrapper);
    const unsubscribe = () => {
      actionListeners.delete(wrapper);
    };
    bindToCurrentScope(unsubscribe, subscribeOptions.detached);
    return unsubscribe;
  };

  const runAction = (name: string, action: (...args: any[]) => any, args: unknown[]): unknown => {
    assertActive();

    if (actionListeners.size === 0) {
      let result: unknown;
      try {
        batch(() => (result = action.apply(store, args)));
      } catch (error) {
        if (isObject(result) || isFunction(result)) observeDetachedAction(result);
        throw error;
      }
      return result;
    }

    const afterHooks: Array<(result: unknown) => void> = [];
    const errorHooks: Array<(error: unknown) => void> = [];
    const context: ActionListenerContext<Store<S, G, A>> = {
      name,
      store,
      args,
      after: (hook) => afterHooks.push(hook),
      onError: (hook) => errorHooks.push(hook),
    };

    const beforeFailure = runSafely([...actionListeners], (listener) => listener(context));
    if (beforeFailure.failed) {
      runHooks(errorHooks, beforeFailure.value);
      throw beforeFailure.value;
    }

    let result: unknown;
    try {
      batch(() => (result = action.apply(store, args)));
    } catch (error) {
      if (!observeActionOutcome(result, afterHooks, errorHooks)) {
        runHooks(errorHooks, error);
      }
      throw error;
    }

    let promiseLike = false;
    try {
      promiseLike = (isObject(result) || isFunction(result)) && isPromise(result);
    } catch (error) {
      runHooks(errorHooks, error);
      throw error;
    }

    if (promiseLike) {
      return Promise.resolve(result).then(
        (value) => {
          const failure = runHooks(afterHooks, value);
          if (failure.failed) throw failure.value;
          return value;
        },
        (error) => {
          runHooks(errorHooks, error);
          throw error;
        },
      );
    }

    const failure = runHooks(afterHooks, result);
    if (failure.failed) throw failure.value;
    return result;
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    let failed = false;
    let firstError: unknown;

    if (stateWatcher) {
      const watcher = stateWatcher;
      stateWatcher = undefined;
      try {
        watcher.stop();
      } catch (error) {
        failed = true;
        firstError = error;
      }
    }
    subscribers.clear();
    actionListeners.clear();
    pendingMutation = undefined;
    try {
      storeScope.stop();
    } catch (error) {
      if (!failed) {
        failed = true;
        firstError = error;
      }
    }
    if (failed) throw firstError;
  };

  syncStateProperties(stateKeys);

  for (const key of getterKeys) {
    const getterFn = getters[key] as (state: S, store: Store<S, G, A>) => unknown;
    const computedValue = storeScope.run(() => computed(() => getterFn(state as S, store)))!;
    Object.defineProperty(target, key, {
      enumerable: true,
      configurable: true,
      get: () => {
        assertActive();
        return computedValue.value;
      },
    });
  }

  for (const key of actionKeys) {
    const actionFn = actions[key] as (...args: any[]) => any;
    const name = String(key);
    Object.defineProperty(target, key, {
      enumerable: true,
      configurable: true,
      value: (...args: unknown[]) => runAction(name, actionFn, args),
    });
  }

  Object.defineProperties(target, {
    $dispose: { value: dispose },
    $onAction: { value: onAction },
    $patch: { value: patch },
    $reset: { value: reset },
    $state: {
      get: () => {
        assertActive();
        return state;
      },
    },
    $subscribe: { value: subscribe },
  });

  bindToCurrentScope(dispose);

  return store;
}

function runHooks<T>(hooks: Array<(value: T) => void>, value: T): Failure {
  const snapshot = hooks.slice();
  hooks.length = 0;
  return runSafely(snapshot, (hook) => hook(value));
}

function bindToCurrentScope(dispose: () => void, detached?: boolean): void {
  if (detached) return;
  const scope = getCurrentScope();
  if (!scope) return;
  if (scope.active) onCleanupScope(dispose);
  else dispose();
}

function observeActionOutcome(
  result: unknown,
  afterHooks: Array<(result: unknown) => void>,
  errorHooks: Array<(error: unknown) => void>,
): boolean {
  if (!isObject(result) && !isFunction(result)) return false;
  try {
    if (!isPromise(result)) return false;
  } catch (error) {
    if (__DEV__) console.error('[Essor signals] additional action error', error);
    return false;
  }
  void Promise.resolve(result).then(
    (value) => {
      const failure = runHooks(afterHooks, value);
      if (failure.failed && __DEV__)
        console.error('[Essor signals] additional action error', failure.value);
    },
    (error) => {
      const failure = runHooks(errorHooks, error);
      if (failure.failed && __DEV__)
        console.error('[Essor signals] additional action error', failure.value);
    },
  );
  return true;
}

function observeDetachedAction(result: unknown): void {
  try {
    if (!isPromise(result)) return;
  } catch (error) {
    if (__DEV__) console.error('[Essor signals] additional action error', error);
    return;
  }
  void Promise.resolve(result).catch((error) => {
    if (__DEV__) console.error('[Essor signals] additional action error', error);
  });
}

function mergePatch(target: any, patch: any): void {
  for (const key of enumerableKeys(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const current = Reflect.get(target, key);
    const value = Reflect.get(patch, key);

    if (isPlainObject(current) && isPlainObject(value)) {
      mergePatch(current, value);
      continue;
    }

    const rawCurrent = toRaw(current);
    const rawValue = toRaw(value);
    if (isMap(rawCurrent) && isMap(rawValue)) {
      for (const [entryKey, entryValue] of value) current.set(entryKey, entryValue);
    } else if (isSet(rawCurrent) && isSet(rawValue)) {
      for (const entry of value) current.add(entry);
    } else {
      Reflect.set(target, key, value);
    }
  }
}

function validateNames(
  stateKeys: PropertyKey[],
  getterKeys: PropertyKey[],
  actionKeys: PropertyKey[],
): void {
  const names = new Set<PropertyKey>(BUILTIN_NAMES);
  for (const key of [...stateKeys, ...getterKeys, ...actionKeys]) {
    if (isString(key) && key.startsWith('$')) {
      throw new TypeError('Store property names cannot start with $');
    }
    if (names.has(key)) throw new TypeError(`Duplicate store property: ${String(key)}`);
    names.add(key);
  }
}

function validateFunctions(
  values: Record<PropertyKey, any>,
  keys: PropertyKey[],
  kind: 'action' | 'getter',
): void {
  for (const key of keys) {
    if (!isFunction(values[key])) {
      throw new TypeError(`Store ${kind} ${String(key)} must be a function`);
    }
  }
}

function assertState(value: unknown): asserts value is State {
  if (!isPlainObject(value)) throw new TypeError('Store state factory must return a plain object');
}

function enumerableKeys(value: object): PropertyKey[] {
  return Reflect.ownKeys(value).filter(
    (key) => Reflect.getOwnPropertyDescriptor(value, key)?.enumerable === true,
  );
}
