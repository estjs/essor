/**
 * Fine-grained reactive system for Essor: signals, computeds, effects, reactive proxies, and stores.
 */

export {
  isShallowSignal,
  isSignal,
  shallowSignal,
  signal,
  toValue,
  toSignal,
  toSignals,
  unSignal,
  triggerSignal,
  customSignal,
  proxySignals,
  type Signal,
  type ShallowSignal,
  type MaybeSignal,
  type MaybeSignalOrGetter,
  type ToSignals,
  type ToSignal,
  type CustomSignalFactory,
  type SignalUnwrapBailTypes,
  type UnwrapSignal,
  type ShallowUnwrapSignal,
} from './signal';

export {
  isComputed,
  computed,
  type ComputedRef,
  type WritableComputedRef,
  type ComputedRef as Computed,
} from './computed';

export {
  effect,
  stop,
  onEffectCleanup,
  pauseTracking,
  resetTracking,
  enableTracking,
  untrack,
  EffectScope,
  effectScope,
  activeEffectScope,
  onCleanupScope,
  onScopeDispose,
  setCurrentScope,
  getCurrentScope,
  type ReactiveEffect,
  type ReactiveEffectOptions,
  type ReactiveEffectRunner,
} from './effect';

export {
  isReactive,
  isMarkedRaw,
  isShallow,
  toRaw,
  markRaw,
  type Raw,
  type Reactive,
  isProxy,
  toReactive,
  reactive,
  shallowReactive,
  shallowReadArray,
} from './reactive';

export { batch, startBatch, endBatch, nextTick } from './graph';

export {
  watch,
  onWatcherCleanup,
  getCurrentWatcher,
  type MapSources,
  type OnCleanup,
  type WatchCallback,
  type WatchEffect,
  type WatchHandle,
  type WatchOptions,
  type WatchSource,
  type WatchStopHandle,
} from './watch';

export {
  createStore,
  type Actions,
  type Getters,
  type State,
  type Store,
  type StoreOptions,
} from './store';
