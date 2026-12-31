import { type ShallowSignal, type Signal, effect, shallowSignal, untrack } from '@estjs/signals';
import { isArray, isFunction, isNumber, warn } from '@estjs/shared';
import {
  type Scope,
  createScope,
  disposeScope,
  getActiveScope,
  onCleanup,
  onMount,
  runWithScope,
} from '../scope';
import { type AnyNode, TRANSITION_GROUP_COMPONENT } from '../constants';
import { unwrapSlot } from '../dom';
import { resolveIterableList } from './For';
import {
  type TransitionCleanup,
  type TransitionProps,
  addClass,
  forceReflow,
  removeClass,
  resolveDuration,
  resolveTransitionClasses,
  runTransitionPhase,
  whenTransitionEnds,
} from './transition-core';

type GroupBaseProps = Omit<
  TransitionProps,
  'children' | 'appear' | 'appearFromClass' | 'appearActiveClass' | 'appearToClass'
>;

export interface TransitionGroupProps<T = unknown> extends GroupBaseProps {
  each: T[] | Signal<T[]> | (() => T[]);
  key: (item: T, index: number) => unknown;
  tag?: string;
  moveClass?: string;
  children: (item: () => T, index: () => number) => AnyNode;
}

type CancelCb = (cancelled?: boolean) => void;

interface SavedStyles {
  position: string;
  top: string;
  left: string;
  width: string;
  height: string;
}

interface Entry<T = unknown> {
  key: unknown;
  rawItem: T;
  itemSig: ShallowSignal<T>;
  indexSig?: ShallowSignal<number>;
  el: Element;
  scope: Scope;
  state: 'entering' | 'present' | 'leaving';
  prevRect?: DOMRect;
  cancelEnter?: CancelCb;
  cancelLeave?: CancelCb;
  cancelMoveWait?: TransitionCleanup;
  savedStyles?: SavedStyles;
}

function resolveItemElement(raw: unknown): Element | null {
  if (raw == null || raw === false) return null;
  if (isArray(raw) && raw.length === 1) return resolveItemElement(raw[0]);
  if (isFunction(raw)) return resolveItemElement((raw as () => unknown)());
  if (raw instanceof Element) return raw;
  if (__DEV__) {
    warn('[TransitionGroup] child render returned a non-element value; animations require Element roots.');
  }
  return null;
}

function saveStyles(el: Element): SavedStyles {
  const style = (el as HTMLElement).style;
  return {
    position: style.position,
    top: style.top,
    left: style.left,
    width: style.width,
    height: style.height,
  };
}

function restoreStyles(el: Element, s: SavedStyles): void {
  const style = (el as HTMLElement).style;
  style.position = s.position;
  style.top = s.top;
  style.left = s.left;
  style.width = s.width;
  style.height = s.height;
}

export function TransitionGroup<T>(props: TransitionGroupProps<T>): Element {
  const wrapper = document.createElement(props.tag ?? 'div');
  const classes = resolveTransitionClasses(props as unknown as TransitionProps);
  const useCss = props.css !== false;
  const moveClass = props.moveClass ?? `${props.name ?? 'v'}-move`;
  const ownerScope = getActiveScope();

  const keyFn = props.key;
  const childrenFn = unwrapSlot(props.children) as TransitionGroupProps<T>['children'];
  if (!isFunction(childrenFn) || !isFunction(keyFn)) {
    throw new TypeError(
      '<TransitionGroup> requires `children: (item, index) => Node` and `key: (item, index) => unknown`',
    );
  }
  const wantsIndex = childrenFn.length > 1;

  let entries: Entry<T>[] = [];
  let mounted = false;

  const renderEntry = (rawItem: T, index: number, wrap?: (item: T) => T): Entry<T> | null => {
    const scope = createScope(ownerScope);
    const item = wrap ? wrap(rawItem) : rawItem;
    const itemSig = shallowSignal(item);
    const indexSig = wantsIndex ? shallowSignal(index) : undefined;
    const readIndex = indexSig ? () => indexSig.value : (undefined as unknown as () => number);
    let el: Element | null;
    try {
      el = runWithScope(scope, () => {
        const raw = untrack(() => childrenFn(() => itemSig.value, readIndex));
        return resolveItemElement(raw);
      });
    } catch (error) {
      disposeScope(scope);
      throw error;
    }
    if (!el) {
      disposeScope(scope);
      return null;
    }
    return { key: keyFn(rawItem, index), rawItem, itemSig, indexSig, el, scope, state: 'entering' };
  };

  const teardownEntry = (entry: Entry<T>): void => {
    if (entry.el.parentNode === wrapper) wrapper.removeChild(entry.el);
    disposeScope(entry.scope);
  };

  const disposeEntry = (entry: Entry<T>): void => {
    entry.cancelEnter?.(true);
    entry.cancelLeave?.(true);
    entry.cancelMoveWait?.();
    teardownEntry(entry);
  };

  const evictEntry = (entry: Entry<T>): void => {
    const idx = entries.indexOf(entry);
    if (idx !== -1) entries.splice(idx, 1);
  };

  const runEnter = (entry: Entry<T>): void => {
    const el = entry.el;
    entry.cancelLeave?.(true);

    if (!useCss && !props.onEnter) {
      entry.state = 'present';
      props.onAfterEnter?.(el);
      return;
    }

    entry.state = 'entering';
    entry.cancelEnter = runTransitionPhase(el, {
      useCss,
      type: props.type,
      explicit: resolveDuration(props.duration, 'enter'),
      fromCls: classes.enterFrom,
      activeCls: classes.enterActive,
      toCls: classes.enterTo,
      onBefore: props.onBeforeEnter,
      onHook: props.onEnter,
      onFinish(cancelled) {
        entry.cancelEnter = undefined;
        if (cancelled) {
          props.onEnterCancelled?.(el);
        } else {
          entry.state = 'present';
          props.onAfterEnter?.(el);
        }
      },
    });
  };

  const runLeave = (entry: Entry<T>, prevRect: DOMRect): void => {
    const el = entry.el;
    if (entry.cancelEnter) {
      entry.cancelEnter(true);
      forceReflow(el);
    }
    entry.state = 'leaving';

    if (!useCss && !props.onLeave) {
      teardownEntry(entry);
      props.onAfterLeave?.(el);
      return;
    }

    entry.savedStyles = saveStyles(el);
    const parentRect = wrapper.getBoundingClientRect();
    const style = (el as HTMLElement).style;
    style.position = 'absolute';
    style.top = `${prevRect.top - parentRect.top}px`;
    style.left = `${prevRect.left - parentRect.left}px`;
    style.width = `${prevRect.width}px`;
    style.height = `${prevRect.height}px`;

    entry.cancelLeave = runTransitionPhase(el, {
      useCss,
      type: props.type,
      explicit: resolveDuration(props.duration, 'leave'),
      fromCls: classes.leaveFrom,
      activeCls: classes.leaveActive,
      toCls: classes.leaveTo,
      onBefore: props.onBeforeLeave,
      onHook: props.onLeave,
      onFinish(cancelled) {
        entry.cancelLeave = undefined;
        if (entry.savedStyles) restoreStyles(el, entry.savedStyles);
        entry.savedStyles = undefined;
        if (cancelled) {
          props.onLeaveCancelled?.(el);
        } else {
          teardownEntry(entry);
          evictEntry(entry);
          props.onAfterLeave?.(el);
        }
      },
    });
  };

  /** Batched FLIP move: reads all rects, applies inverted transforms, triggers 1 reflow, then animates. */
  const runMoves = (candidates: Entry[]): void => {
    if (!useCss) return;
    const moving: Array<{
      entry: Entry;
      savedTransform: string;
      savedTransition: string;
    }> = [];

    for (const entry of candidates) {
      if (entry.state !== 'present' || !entry.prevRect) continue;
      const newRect = entry.el.getBoundingClientRect();
      const dx = entry.prevRect.left - newRect.left;
      const dy = entry.prevRect.top - newRect.top;
      entry.prevRect = undefined;
      if (!dx && !dy) continue;
      const style = (entry.el as HTMLElement).style;
      moving.push({
        entry,
        savedTransform: style.transform,
        savedTransition: style.transitionDuration,
      });
      style.transform = `translate(${dx}px, ${dy}px)`;
      style.transitionDuration = '0s';
      addClass(entry.el, moveClass);
    }

    if (moving.length === 0) return;
    forceReflow(wrapper);

    const explicit = isNumber(props.duration) ? props.duration : null;
    for (const { entry, savedTransform, savedTransition } of moving) {
      const style = (entry.el as HTMLElement).style;
      style.transform = savedTransform;
      style.transitionDuration = savedTransition;
      entry.cancelMoveWait?.();
      entry.cancelMoveWait = whenTransitionEnds(entry.el, props.type, explicit, () => {
        entry.cancelMoveWait = undefined;
        removeClass(entry.el, moveClass);
      });
    }
  };

  const update = (newItems: T[], wrap: ((item: T) => T) | undefined, isInitial: boolean): void => {
    if (isInitial) {
      const initial: Entry<T>[] = [];
      for (const [i, newItem] of newItems.entries()) {
        const entry = renderEntry(newItem, i, wrap);
        if (!entry) continue;
        if (entry.el.parentNode !== wrapper) wrapper.appendChild(entry.el);
        entry.state = 'present';
        initial.push(entry);
      }
      entries = initial;
      return;
    }

    for (const entry of entries) {
      if (entry.state !== 'leaving') entry.prevRect = entry.el.getBoundingClientRect();
    }

    const byKey = new Map<unknown, Entry<T>>();
    for (let i = 0; i < entries.length; i++) byKey.set(entries[i].key, entries[i]);

    const next: Entry<T>[] = [];
    for (const [i, item] of newItems.entries()) {
      const key = keyFn(item, i);
      const reused = byKey.get(key);
      if (reused) {
        byKey.delete(key);
        if (reused.indexSig && reused.indexSig.value !== i) reused.indexSig.value = i;
        if (!Object.is(reused.rawItem, item)) {
          reused.rawItem = item;
          reused.itemSig.value = wrap ? wrap(item) : item;
        }
        next.push(reused);
      } else {
        const fresh = renderEntry(item, i, wrap);
        if (fresh) next.push(fresh);
      }
    }

    const leaving: Entry<T>[] = [];
    const stillLeaving: Entry<T>[] = [];
    for (const entry of byKey.values()) {
      if (entry.state === 'leaving') stillLeaving.push(entry);
      else leaving.push(entry);
    }

    let anchor: Node | null = null;
    for (let i = next.length - 1; i >= 0; i--) {
      const el = next[i].el;
      if (el.parentNode !== wrapper || el.nextSibling !== anchor) {
        wrapper.insertBefore(el, anchor);
      }
      anchor = el;
    }

    for (const element of next) {
      if (element.state !== 'present') runEnter(element);
    }
    for (const entry of leaving) {
      if (!entry.prevRect) {
        if (__DEV__)
          warn('[TransitionGroup] leaving entry without prevRect — skipping leave animation');
        continue;
      }
      runLeave(entry, entry.prevRect);
    }
    runMoves(next);

    entries = next.concat(
      stillLeaving.filter((entry) => !entry.scope.isDestroyed),
      leaving.filter((entry) => !entry.scope.isDestroyed),
    );
  };

  let pendingItems: T[] | null = null;
  let pendingWrap: ((item: T) => T) | undefined;
  const effectRunner = effect(() => {
    const { list, wrap } = resolveIterableList<T>(props.each);
    if (!mounted) {
      pendingItems = list;
      pendingWrap = wrap;
      return;
    }
    update(list, wrap, false);
  });

  onMount(() => {
    mounted = true;
    if (pendingItems) {
      update(pendingItems, pendingWrap, true);
      pendingItems = null;
    }
  });

  onCleanup(() => {
    effectRunner.effect.stop();
    for (let i = 0; i < entries.length; i++) disposeEntry(entries[i]);
    entries = [];
    if (wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
  });

  return wrapper;
}

/*@__PURE__*/ Object.assign(TransitionGroup, {
  [TRANSITION_GROUP_COMPONENT]: true,
});

export function isTransitionGroup(node: unknown): boolean {
  return !!node && !!(node as Record<symbol, unknown>)[TRANSITION_GROUP_COMPONENT];
}
