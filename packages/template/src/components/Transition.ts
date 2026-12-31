import { effect, shallowSignal, untrack } from '@estjs/signals';
import { type Scope, createScope, disposeScope, getActiveScope, onCleanup, onMount, runWithScope } from '../scope';
import { type AnyNode, TRANSITION_COMPONENT } from '../constants';
import {
  type TransitionClassNames,
  type TransitionCleanup,
  type TransitionInfo,
  type TransitionProps,
  addClass,
  forceReflow,
  getTransitionInfo,
  nextFrame,
  nextFrameCancellable,
  removeClass,
  resolveDuration,
  resolveSlotElement,
  resolveTransitionClasses,
  runTransitionPhase,
  useChildren,
  whenTransitionEnds,
} from './transition-core';

export {
  type TransitionClassNames,
  type TransitionCleanup,
  type TransitionInfo,
  type TransitionProps,
  addClass,
  forceReflow,
  getTransitionInfo,
  nextFrame,
  nextFrameCancellable,
  removeClass,
  resolveDuration,
  resolveTransitionClasses,
  whenTransitionEnds,
};

const ENTER_CB = Symbol('enter_cb');
const LEAVE_CB = Symbol('leave_cb');
type CancelCb = ((cancelled?: boolean) => void) | undefined;
type State = 'idle' | 'entering' | 'entered' | 'leaving';

/**
 * Single-element CSS/JS transition returning a Reactive Child thunk for
 * `insert()`. Both `leavingEl` and `currentEl` stay alive inside `visible`
 * until the leave animation finishes — zero comment anchors or fragment relays.
 */
export function Transition(props: TransitionProps): () => AnyNode {
  const ownerScope = getActiveScope();
  const classes = resolveTransitionClasses(props);
  const useCss = props.css !== false;
  const readSlot = useChildren<unknown>(props);
  const visible = shallowSignal<Node[]>([]);

  let state: State = 'idle';
  let currentEl: Element | null = null;
  let currentScope: Scope | null = null;
  let leavingEl: Element | null = null;
  let leavingScope: Scope | null = null;
  let initialized = false;
  let pendingRaw: unknown = undefined;
  let hasPending = false;
  let scheduled = false;
  let disposed = false;

  const syncVisible = (): void => {
    const out: Node[] = [];
    if (leavingEl) out.push(leavingEl);
    if (currentEl && currentEl !== leavingEl) out.push(currentEl);
    visible.value = out;
  };

  const enter = (el: Element, phase: 'enter' | 'appear'): void => {
    const prevLeave = (el as unknown as Record<symbol, CancelCb>)[LEAVE_CB];
    if (prevLeave) prevLeave(true);

    state = 'entering';
    const done = runTransitionPhase(el, {
      useCss,
      type: props.type,
      explicit: resolveDuration(props.duration, 'enter'),
      fromCls: phase === 'appear' ? classes.appearFrom : classes.enterFrom,
      activeCls: phase === 'appear' ? classes.appearActive : classes.enterActive,
      toCls: phase === 'appear' ? classes.appearTo : classes.enterTo,
      onBefore: props.onBeforeEnter,
      onHook: props.onEnter,
      onFinish(cancelled) {
        (el as unknown as Record<symbol, CancelCb>)[ENTER_CB] = undefined;
        if (cancelled) {
          props.onEnterCancelled?.(el);
        } else {
          state = 'entered';
          props.onAfterEnter?.(el);
        }
      },
    });
    (el as unknown as Record<symbol, CancelCb>)[ENTER_CB] = done;
  };

  const leave = (el: Element, after: () => void): void => {
    const prevEnter = (el as unknown as Record<symbol, CancelCb>)[ENTER_CB];
    if (prevEnter) {
      prevEnter(true);
      forceReflow(el);
    }

    state = 'leaving';
    const explicit = resolveDuration(props.duration, 'leave');
    if (!props.onLeave && explicit == null) {
      if (useCss) {
        addClass(el, classes.leaveFrom);
        addClass(el, classes.leaveActive);
      }
      const hasCssInfo = useCss ? !!getTransitionInfo(el, props.type) : false;
      if (!hasCssInfo) {
        props.onBeforeLeave?.(el);
        if (useCss) {
          removeClass(el, classes.leaveFrom);
          removeClass(el, classes.leaveActive);
          removeClass(el, classes.leaveTo);
        }
        state = 'idle';
        after();
        props.onAfterLeave?.(el);
        return;
      }
    }

    const done = runTransitionPhase(el, {
      useCss,
      type: props.type,
      explicit,
      fromCls: classes.leaveFrom,
      activeCls: classes.leaveActive,
      toCls: classes.leaveTo,
      onBefore: props.onBeforeLeave,
      onHook: props.onLeave,
      onFinish(cancelled) {
        (el as unknown as Record<symbol, CancelCb>)[LEAVE_CB] = undefined;
        if (cancelled) {
          props.onLeaveCancelled?.(el);
        } else {
          state = 'idle';
          after();
          props.onAfterLeave?.(el);
        }
      },
    });
    (el as unknown as Record<symbol, CancelCb>)[LEAVE_CB] = done;
  };

  const canReviveLeaving = (leaving: Element, next: Element): boolean => {
    if (leaving === next) return true;
    if (leaving.tagName !== next.tagName) return false;
    return leaving.getAttribute('key') === next.getAttribute('key');
  };

  const evaluateSlot = (raw: unknown): { el: Element | null; scope: Scope | null } => {
    const scope = createScope(ownerScope);
    try {
      const el = runWithScope(scope, () => untrack(() => resolveSlotElement(raw, 'Transition')));
      if (!el) {
        disposeScope(scope);
        return { el: null, scope: null };
      }
      return { el, scope };
    } catch (error) {
      disposeScope(scope);
      throw error;
    }
  };

  const commit = (next: Element | null, nextScope: Scope | null, isFirst: boolean): void => {
    if (next && state === 'leaving' && leavingEl && canReviveLeaving(leavingEl, next)) {
      const reviving = leavingEl;
      const revivingScope = leavingScope;
      if (nextScope) disposeScope(nextScope);
      (reviving as unknown as Record<symbol, CancelCb>)[LEAVE_CB]?.(true);
      leavingEl = null;
      leavingScope = null;
      currentEl = reviving;
      currentScope = revivingScope;
      syncVisible();
      enter(reviving, 'enter');
      return;
    }

    if (next === currentEl) {
      if (nextScope && nextScope !== currentScope) disposeScope(nextScope);
      return;
    }

    const outgoing = currentEl;
    const outgoingScope = currentScope;
    currentEl = next;
    currentScope = nextScope;

    if (outgoing) {
      if (leavingEl && leavingEl !== outgoing) {
        (leavingEl as unknown as Record<symbol, CancelCb>)[LEAVE_CB]?.(true);
        if (leavingScope) disposeScope(leavingScope);
      }
      leavingEl = outgoing;
      leavingScope = outgoingScope;
      syncVisible();
      const captured = outgoing;
      const capturedScope = outgoingScope;
      leave(captured, () => {
        if (capturedScope) disposeScope(capturedScope);
        if (leavingEl === captured) {
          leavingEl = null;
          leavingScope = null;
        }
        syncVisible();
      });
    } else {
      syncVisible();
    }

    if (next) {
      if (isFirst) state = 'entered';
      else enter(next, 'enter');
    } else if (!outgoing) {
      state = 'idle';
    }
  };

  const flush = (): void => {
    scheduled = false;
    if (disposed || !hasPending) return;
    const raw = pendingRaw;
    hasPending = false;
    pendingRaw = undefined;
    try {
      const { el, scope } = evaluateSlot(raw);
      commit(el, scope, false);
    } catch (error) {
      if (__DEV__) console.error('[essor] <Transition>', error);
    }
  };

  const effectRunner = effect(() => {
    const raw = readSlot();
    if (!initialized) {
      initialized = true;
      const { el, scope } = evaluateSlot(raw);
      commit(el, scope, true);
      return;
    }
    pendingRaw = raw;
    hasPending = true;
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(flush);
    }
  });

  if (props.appear) {
    onMount(() => {
      if (!disposed && currentEl) enter(currentEl, 'appear');
    });
  }

  onCleanup(() => {
    disposed = true;
    effectRunner.effect.stop();
    for (const el of [currentEl, leavingEl]) {
      if (!el) continue;
      (el as unknown as Record<symbol, CancelCb>)[ENTER_CB]?.(true);
      (el as unknown as Record<symbol, CancelCb>)[LEAVE_CB]?.(true);
    }
    if (currentScope) disposeScope(currentScope);
    if (leavingScope) disposeScope(leavingScope);
    currentEl = null;
    currentScope = null;
    leavingEl = null;
    leavingScope = null;
    state = 'idle';
  });

  return () => visible.value;
}

/*@__PURE__*/ Object.assign(Transition, {
  [TRANSITION_COMPONENT]: true,
});

export function isTransition(node: unknown): boolean {
  return !!node && !!(node as Record<symbol, unknown>)[TRANSITION_COMPONENT];
}
