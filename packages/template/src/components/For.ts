import { type ShallowSignal, type Signal, effect, shallowSignal, untrack } from '@estjs/signals';
import { EMPTY_ARR, isArray, isFunction, warn } from '@estjs/shared';
import { type Scope, createScope, disposeScope, getActiveScope, runWithScope } from '../scope';
import { type AnyNode, FOR_COMPONENT } from '../constants';
import { readReactive, unwrapSlot } from '../dom';

type EachInput<T> =
  | T[]
  | Iterable<T>
  | Signal<T[]>
  | (() => T[] | Iterable<T> | null | undefined)
  | null
  | undefined;

export type UnkeyedForProps<T> = {
  each: EachInput<T>;
  key?: undefined;
  fallback?: AnyNode | (() => AnyNode);
  children: (item: T, index: () => number) => AnyNode;
};

export type KeyedForProps<T> = {
  each: EachInput<T>;
  key: (item: T, index: number) => unknown;
  fallback?: AnyNode | (() => AnyNode);
  children: (item: () => T, index: () => number) => AnyNode;
};

export type ForProps<T> = UnkeyedForProps<T> | KeyedForProps<T>;

interface ItemEntry<T> {
  key: unknown;
  rawItem: T;
  itemSig?: ShallowSignal<T>;
  indexSig?: ShallowSignal<number>;
  value: AnyNode;
  scope: Scope;
}

/** Shared O(1) reactive list reader used by `<For>`, `<Index>`, and `<TransitionGroup>`. */
export function resolveIterableList<T>(
  input: unknown,
  onInvalid?: () => void,
): { list: T[]; wrap?: (item: T) => T } {
  const raw = readReactive<unknown>(input);
  if (raw == null) return { list: EMPTY_ARR as unknown as T[] };
  if (isArray(raw)) {
    const arr = raw as unknown as Record<string, unknown>;
    if (!arr.__isReactive__) return { list: raw as T[] };
    return {
      list: arr.__arrayIterate__ as T[],
      wrap: arr.__isShallow__ ? undefined : (arr.__wrapItem__ as (item: T) => T),
    };
  }
  if (typeof (raw as Iterable<T>)[Symbol.iterator] === 'function') {
    return { list: Array.from(raw as Iterable<T>) };
  }
  onInvalid?.();
  return { list: EMPTY_ARR as unknown as T[] };
}

/** Expands a returned DocumentFragment once so later list reconciles never see a drained shell. */
export function unwrapFragment(value: AnyNode): AnyNode {
  return typeof DocumentFragment !== 'undefined' && value instanceof DocumentFragment
    ? Array.from(value.childNodes)
    : value;
}

/**
 * Dual-mode keyed/unkeyed list renderer returning a Reactive Child thunk for
 * `insert()` + `reconcileArrays()`.
 *
 * - Without `key`: Solid 1 referential identity `(item: T, index: () => number)`, zero item signal.
 * - With `key`: `(item: () => T, index: () => number)` with in-place immutable replacement.
 */
export function For<T>(props: KeyedForProps<T>): () => AnyNode;
// eslint-disable-next-line @typescript-eslint/unified-signatures
export function For<T>(props: UnkeyedForProps<T>): () => AnyNode;
export function For<T>(props: ForProps<T>): () => AnyNode {
  const ownerScope = getActiveScope();
  const keyFn = props.key;
  const isKeyed = isFunction(keyFn);
  const renderFn = unwrapSlot(props.children) as (item: any, index: () => number) => AnyNode;
  if (!isFunction(renderFn)) {
    throw new TypeError('<For> requires `children` to be a function (item, index) => Node');
  }
  const wantsIndex = renderFn.length > 1;

  let entries: ItemEntry<T>[] = [];
  let cachedOutput: AnyNode[] = [];
  let fallbackScope: Scope | null = null;
  let fallbackValue: AnyNode = null;
  let warnedDuplicateKey = false;
  let warnedInvalid = false;
  const version = shallowSignal(0);

  const warnInvalid = __DEV__
    ? () => {
        if (warnedInvalid) return;
        warnedInvalid = true;
        warn('[For] `each` prop is not an array or iterable; treating as empty list.');
      }
    : undefined;

  const getKeys = (items: T[]): unknown[] => {
    if (!isKeyed) return items;
    const len = items.length;
    const keys = new Array<unknown>(len);
    const seen = __DEV__ && !warnedDuplicateKey ? new Set<unknown>() : null;
    for (let i = 0; i < len; i++) {
      const key = keyFn(items[i], i);
      keys[i] = key;
      if (seen) {
        if (seen.has(key)) {
          warnedDuplicateKey = true;
          warn(
            `[For] duplicate key ${typeof key === 'string' ? JSON.stringify(key) : String(key)} detected. Duplicate keys may cause rows to remount or lose state.`,
          );
        } else {
          seen.add(key);
        }
      }
    }
    return keys;
  };

  const mountFallback = (): AnyNode[] => {
    if (props.fallback == null) return [];
    if (!fallbackScope) {
      fallbackScope = createScope(ownerScope);
      try {
        fallbackValue = runWithScope(fallbackScope, () => {
          const fb = unwrapSlot(props.fallback);
          return unwrapFragment(
            untrack(() => (isFunction(fb) ? (fb as () => AnyNode)() : (fb as AnyNode))),
          );
        });
      } catch (error) {
        disposeScope(fallbackScope);
        fallbackScope = null;
        fallbackValue = null;
        throw error;
      }
    }
    return fallbackValue == null || fallbackValue === false ? [] : [fallbackValue];
  };

  const clearFallback = (): void => {
    if (!fallbackScope) return;
    disposeScope(fallbackScope);
    fallbackScope = null;
    fallbackValue = null;
  };

  const createEntry = (
    rawItem: T,
    index: number,
    key: unknown,
    wrap?: (item: T) => T,
  ): ItemEntry<T> => {
    const scope = createScope(ownerScope);
    const item = wrap ? wrap(rawItem) : rawItem;
    const itemSig = isKeyed ? shallowSignal(item) : undefined;
    const indexSig = wantsIndex ? shallowSignal(index) : undefined;
    const readIndex = indexSig ? () => indexSig.value : (undefined as unknown as () => number);
    let value: AnyNode;
    try {
      value = unwrapFragment(
        runWithScope(scope, () =>
          untrack(() =>
            itemSig ? renderFn(() => itemSig.value, readIndex) : renderFn(item, readIndex),
          ),
        ),
      );
    } catch (error) {
      disposeScope(scope);
      throw error;
    }
    return { key, rawItem, itemSig, indexSig, value, scope };
  };

  const updateEntry = (
    entry: ItemEntry<T>,
    rawItem: T,
    index: number,
    wrap?: (item: T) => T,
  ): void => {
    if (entry.indexSig && entry.indexSig.value !== index) entry.indexSig.value = index;
    if (entry.itemSig && !Object.is(entry.rawItem, rawItem)) {
      entry.rawItem = rawItem;
      entry.itemSig.value = wrap ? wrap(rawItem) : rawItem;
    }
  };

  const canReuse = (entry: ItemEntry<T>, rawItem: T): boolean =>
    isKeyed ? true : Object.is(entry.rawItem, rawItem);

  const reconcile = (newItems: T[], wrap?: (item: T) => T): void => {
    const oldLen = entries.length;
    const newLen = newItems.length;

    if (newLen === 0) {
      for (let i = 0; i < oldLen; i++) disposeScope(entries[i].scope);
      entries = [];
      cachedOutput = mountFallback();
      version.value++;
      return;
    }

    if (fallbackScope) clearFallback();

    const newKeys = getKeys(newItems);

    if (oldLen === 0) {
      const next = new Array<ItemEntry<T>>(newLen);
      const out = new Array<AnyNode>(newLen);
      for (let i = 0; i < newLen; i++) {
        next[i] = createEntry(newItems[i], i, newKeys[i], wrap);
        out[i] = next[i].value;
      }
      entries = next;
      cachedOutput = out;
      version.value++;
      return;
    }

    // Single shared reconciliation pass with FIFO buckets for duplicate keys/primitives.
    let start = 0;
    let oldEnd = oldLen - 1;
    let newEnd = newLen - 1;

    while (start <= oldEnd && start <= newEnd) {
      const entry = entries[start];
      if (Object.is(entry.key, newKeys[start]) && canReuse(entry, newItems[start])) {
        updateEntry(entry, newItems[start], start, wrap);
        start++;
      } else {
        break;
      }
    }

    while (oldEnd >= start && newEnd >= start) {
      const entry = entries[oldEnd];
      if (Object.is(entry.key, newKeys[newEnd]) && canReuse(entry, newItems[newEnd])) {
        updateEntry(entry, newItems[newEnd], newEnd, wrap);
        oldEnd--;
        newEnd--;
      } else {
        break;
      }
    }

    if (start > oldEnd && start > newEnd) return;

    const newEntries = new Array<ItemEntry<T>>(newLen);
    for (let i = 0; i < start; i++) newEntries[i] = entries[i];
    for (let i = newEnd + 1; i < newLen; i++) {
      newEntries[i] = entries[oldEnd + 1 + (i - newEnd - 1)];
    }

    if (start > oldEnd) {
      for (let i = start; i <= newEnd; i++) {
        newEntries[i] = createEntry(newItems[i], i, newKeys[i], wrap);
      }
    } else if (start > newEnd) {
      for (let i = start; i <= oldEnd; i++) disposeScope(entries[i].scope);
    } else {
      const buckets = new Map<unknown, number[]>();
      for (let i = start; i <= oldEnd; i++) {
        const k = entries[i].key;
        const bucket = buckets.get(k);
        if (bucket) bucket.push(i);
        else buckets.set(k, [i]);
      }

      const reused = new Uint8Array(oldEnd - start + 1);
      for (let i = start; i <= newEnd; i++) {
        const bucket = buckets.get(newKeys[i]);
        const oldIdx = bucket?.shift();
        if (oldIdx !== undefined && canReuse(entries[oldIdx], newItems[i])) {
          reused[oldIdx - start] = 1;
          const entry = entries[oldIdx];
          updateEntry(entry, newItems[i], i, wrap);
          newEntries[i] = entry;
        } else {
          newEntries[i] = createEntry(newItems[i], i, newKeys[i], wrap);
        }
      }

      for (let i = start; i <= oldEnd; i++) {
        if (reused[i - start] === 0) disposeScope(entries[i].scope);
      }
    }

    entries = newEntries;
    const out = new Array<AnyNode>(newLen);
    for (let i = 0; i < newLen; i++) out[i] = entries[i].value;
    cachedOutput = out;
    version.value++;
  };

  effect(() => {
    const { list, wrap } = resolveIterableList<T>(props.each, warnInvalid);
    reconcile(list, wrap);
  });

  return () => {
    void version.value;
    return cachedOutput;
  };
}

/*@__PURE__*/ Object.assign(For, { [FOR_COMPONENT]: true });

export function isFor(node: unknown): boolean {
  return !!node && !!(node as Record<symbol, boolean>)[FOR_COMPONENT];
}
