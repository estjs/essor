import { type ShallowSignal, type Signal, effect, shallowSignal, untrack } from '@estjs/signals';
import { isFunction, warn } from '@estjs/shared';
import { type Scope, createScope, disposeScope, getActiveScope, runWithScope } from '../scope';
import { type AnyNode, INDEX_COMPONENT } from '../constants';
import { unwrapSlot } from '../dom';
import { resolveIterableList, unwrapFragment } from './For';

export interface IndexProps<T> {
  each:
    | T[]
    | Iterable<T>
    | Signal<T[]>
    | (() => T[] | Iterable<T> | null | undefined)
    | null
    | undefined;
  fallback?: AnyNode | (() => AnyNode);
  children: (item: () => T, index: number) => AnyNode;
}

interface IndexEntry<T> {
  rawItem: T;
  itemSig: ShallowSignal<T>;
  value: AnyNode;
  scope: Scope;
}

/**
 * Index-keyed list renderer for primitive arrays and fixed-slot inputs.
 * Each slot keeps its DOM and scope; only its `item()` signal updates.
 */
export function Index<T>(props: IndexProps<T>): () => AnyNode {
  const ownerScope = getActiveScope();
  const renderFn = unwrapSlot(props.children) as (item: () => T, index: number) => AnyNode;
  if (!isFunction(renderFn)) {
    throw new TypeError('<Index> requires `children` to be a function (item, index) => Node');
  }

  let entries: IndexEntry<T>[] = [];
  let cachedOutput: AnyNode[] = [];
  let fallbackScope: Scope | null = null;
  let fallbackValue: AnyNode = null;
  let warnedInvalid = false;
  const version = shallowSignal(0);

  const warnInvalid = __DEV__
    ? () => {
        if (warnedInvalid) return;
        warnedInvalid = true;
        warn('[Index] `each` prop is not an array or iterable; treating as empty list.');
      }
    : undefined;

  const mountFallback = (): AnyNode[] => {
    if (props.fallback == null) return [];
    if (!fallbackScope) {
      fallbackScope = createScope(ownerScope);
      fallbackValue = runWithScope(fallbackScope, () => {
        const fb = unwrapSlot(props.fallback);
        return unwrapFragment(
          untrack(() => (isFunction(fb) ? (fb as () => AnyNode)() : (fb as AnyNode))),
        );
      });
    }
    return fallbackValue == null || fallbackValue === false ? [] : [fallbackValue];
  };

  const clearFallback = (): void => {
    if (!fallbackScope) return;
    disposeScope(fallbackScope);
    fallbackScope = null;
    fallbackValue = null;
  };

  effect(() => {
    const { list, wrap } = resolveIterableList<T>(props.each, warnInvalid);
    const newLen = list.length;

    if (newLen === 0) {
      for (let i = 0; i < entries.length; i++) disposeScope(entries[i].scope);
      entries = [];
      cachedOutput = mountFallback();
      version.value++;
      return;
    }

    if (fallbackScope) clearFallback();

    let changed = newLen !== entries.length;
    if (newLen < entries.length) {
      for (let i = newLen; i < entries.length; i++) disposeScope(entries[i].scope);
      entries.length = newLen;
    }

    for (let i = 0; i < newLen; i++) {
      const rawItem = list[i];
      if (i < entries.length) {
        const entry = entries[i];
        if (!Object.is(entry.rawItem, rawItem)) {
          entry.rawItem = rawItem;
          entry.itemSig.value = wrap ? wrap(rawItem) : rawItem;
        }
      } else {
        const scope = createScope(ownerScope);
        const itemSig = shallowSignal(wrap ? wrap(rawItem) : rawItem);
        const value = unwrapFragment(
          runWithScope(scope, () => untrack(() => renderFn(() => itemSig.value, i))),
        );
        entries.push({ rawItem, itemSig, value, scope });
        changed = true;
      }
    }

    if (changed) {
      const out = new Array<AnyNode>(newLen);
      for (let i = 0; i < newLen; i++) out[i] = entries[i].value;
      cachedOutput = out;
      version.value++;
    }
  });

  return () => {
    void version.value;
    return cachedOutput;
  };
}

/*@__PURE__*/ Object.assign(Index, { [INDEX_COMPONENT]: true });

export function isIndex(node: unknown): boolean {
  return !!node && !!(node as Record<symbol, boolean>)[INDEX_COMPONENT];
}
