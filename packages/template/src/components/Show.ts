import { type Signal, effect, shallowSignal, untrack } from '@estjs/signals';
import { isFunction } from '@estjs/shared';
import { type AnyNode, SHOW_COMPONENT } from '../constants';
import { readReactive, unwrapSlot } from '../dom';
import { type Scope, createScope, disposeScope, getActiveScope } from '../scope';
import { runWithScope } from '../scope';

type Accessor<T> = () => T;

type ShowWhen<T> = T | Signal<T> | Accessor<T>;

type ShowPropsBase<T> = {
  when: ShowWhen<T>;
  fallback?: AnyNode | (() => AnyNode);
};

export type ShowProps<T = unknown> = ShowPropsBase<T> &
  (
    | { keyed: true; children: AnyNode | ((value: NonNullable<T>) => AnyNode) }
    | { keyed?: false; children: AnyNode | ((value: Accessor<NonNullable<T>>) => AnyNode) }
  );

/**
 * Renders one reactive branch and disposes its scope when the condition flips.
 * Returns a Reactive Child thunk for `insert()` — zero DOM or hydration boilerplate.
 */
export function Show<T>(props: ShowProps<T>): () => AnyNode {
  const ownerScope = getActiveScope();
  const keyed = !!props.keyed;
  const item = shallowSignal<NonNullable<T> | undefined>();
  const version = shallowSignal(0);
  const accessor: Accessor<NonNullable<T>> = () => item.value!;

  let branchScope: Scope | null = null;
  let cached: AnyNode = null;
  let branchKey: unknown;
  let hasBranch = false;

  const disposeBranch = (): void => {
    if (!branchScope) return;
    disposeScope(branchScope);
    branchScope = null;
  };

  effect(() => {
    const value = readReactive<T>(props.when);
    const visible = !!value;
    const nextKey = visible ? (keyed ? value : true) : false;

    if (hasBranch && Object.is(branchKey, nextKey)) {
      if (visible && !keyed) item.value = value as NonNullable<T>;
      return;
    }

    disposeBranch();
    branchKey = nextKey;
    hasBranch = true;
    if (!keyed) item.value = visible ? (value as NonNullable<T>) : undefined;

    const rawSlot = visible ? props.children : props.fallback;
    if (rawSlot == null) {
      cached = null;
      version.value++;
      return;
    }

    const nextScope = createScope(ownerScope);
    branchScope = nextScope;
    try {
      cached = runWithScope(nextScope, () => {
        const slot = unwrapSlot(rawSlot);
        return untrack(() =>
          isFunction(slot)
            ? visible
              ? keyed
                ? (slot as (value: NonNullable<T>) => AnyNode)(value as NonNullable<T>)
                : (slot as (value: Accessor<NonNullable<T>>) => AnyNode)(accessor)
              : (slot as () => AnyNode)()
            : (slot as AnyNode),
        );
      });
    } catch (error) {
      disposeScope(nextScope);
      branchScope = null;
      branchKey = undefined;
      hasBranch = false;
      throw error;
    }
    version.value++;
  });

  return () => {
    void version.value;
    return cached;
  };
}

/*@__PURE__*/ Object.assign(Show, { [SHOW_COMPONENT]: true });

export function isShow(node: unknown): boolean {
  return !!node && !!(node as Record<symbol, boolean>)[SHOW_COMPONENT];
}
