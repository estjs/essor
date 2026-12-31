/**
 * Shared transition state-machine primitives for `<Transition>` and `<TransitionGroup>`.
 */

import { isArray, isFunction, isNumber, warn } from '@estjs/shared';
import type { AnyNode } from '../constants';

export interface TransitionHooks {
  onBeforeEnter?: (el: Element) => void;
  onEnter?: (el: Element, done: () => void) => void;
  onAfterEnter?: (el: Element) => void;
  onEnterCancelled?: (el: Element) => void;
  onBeforeLeave?: (el: Element) => void;
  onLeave?: (el: Element, done: () => void) => void;
  onAfterLeave?: (el: Element) => void;
  onLeaveCancelled?: (el: Element) => void;
}

export interface TransitionProps extends TransitionHooks {
  name?: string;
  css?: boolean;
  type?: 'transition' | 'animation';
  appear?: boolean;
  duration?: number | { enter: number; leave: number };
  enterFromClass?: string;
  enterActiveClass?: string;
  enterToClass?: string;
  appearFromClass?: string;
  appearActiveClass?: string;
  appearToClass?: string;
  leaveFromClass?: string;
  leaveActiveClass?: string;
  leaveToClass?: string;
  children?: AnyNode | (() => AnyNode);
}

export interface TransitionClassNames {
  enterFrom: string;
  enterActive: string;
  enterTo: string;
  leaveFrom: string;
  leaveActive: string;
  leaveTo: string;
  appearFrom: string;
  appearActive: string;
  appearTo: string;
}

export interface TransitionInfo {
  event: 'transitionend' | 'animationend';
  timeout: number;
  propCount: number;
}

export type TransitionCleanup = () => void;

function unwrapSlotValue(raw: unknown): unknown {
  let v: unknown = raw;
  if (isArray(v) && v.length === 1) v = v[0];
  return isFunction(v) ? v() : v;
}

export function useChildren<T = unknown>(props: { children?: unknown }): () => T {
  const desc = Object.getOwnPropertyDescriptor(props, 'children');
  if (desc?.get) {
    return () => unwrapSlotValue(desc.get!.call(props)) as T;
  }
  return () => unwrapSlotValue(props.children) as T;
}

export function resolveTransitionClasses(props: TransitionProps): TransitionClassNames {
  const n = props.name ?? 'v';
  const enterFrom = props.enterFromClass ?? `${n}-enter-from`;
  const enterActive = props.enterActiveClass ?? `${n}-enter-active`;
  const enterTo = props.enterToClass ?? `${n}-enter-to`;
  return {
    enterFrom,
    enterActive,
    enterTo,
    leaveFrom: props.leaveFromClass ?? `${n}-leave-from`,
    leaveActive: props.leaveActiveClass ?? `${n}-leave-active`,
    leaveTo: props.leaveToClass ?? `${n}-leave-to`,
    appearFrom: props.appearFromClass ?? enterFrom,
    appearActive: props.appearActiveClass ?? enterActive,
    appearTo: props.appearToClass ?? enterTo,
  };
}

const toMs = (s: string): number => {
  if (!s) return 0;
  if (s.endsWith('ms')) return Number(s.slice(0, -2).replace(',', '.'));
  return Number(s.slice(0, -1).replace(',', '.')) * 1000;
};

function sumMs(delays: string, durations: string): { timeout: number; count: number } {
  const d = delays ? delays.split(/,\s*/) : ['0s'];
  const u = durations ? durations.split(/,\s*/) : ['0s'];
  let max = 0;
  let count = 0;
  for (const [i, raw] of u.entries()) {
    const dur = toMs(raw);
    const total = dur + toMs(d[i % d.length] || '0s');
    if (total > 0) count++;
    if (total > max) max = total;
  }
  return { timeout: max, count };
}

export function getTransitionInfo(
  el: Element,
  type?: 'transition' | 'animation',
): TransitionInfo | null {
  const s = getComputedStyle(el);
  const t =
    type !== 'animation'
      ? sumMs(s.transitionDelay, s.transitionDuration)
      : { timeout: 0, count: 0 };
  const a =
    type !== 'transition' ? sumMs(s.animationDelay, s.animationDuration) : { timeout: 0, count: 0 };
  if (t.timeout === 0 && a.timeout === 0) return null;
  return t.timeout >= a.timeout
    ? { event: 'transitionend', timeout: t.timeout, propCount: t.count }
    : { event: 'animationend', timeout: a.timeout, propCount: a.count };
}

export function addClass(el: Element, cls: string): void {
  const parts = cls.split(/\s+/);
  for (const part of parts) {
    if (part) el.classList.add(part);
  }
}

export function removeClass(el: Element, cls: string): void {
  const parts = cls.split(/\s+/);
  for (const part of parts) {
    if (part) el.classList.remove(part);
  }
}

export function nextFrame(cb: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(cb));
}

export function nextFrameCancellable(cb: () => void): TransitionCleanup {
  let cancelled = false;
  let innerId: number | null = null;
  const outerId = requestAnimationFrame(() => {
    if (cancelled) return;
    innerId = requestAnimationFrame(cb);
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(outerId);
    if (innerId != null) cancelAnimationFrame(innerId);
  };
}

export function forceReflow(el: Element): void {
  void (el as HTMLElement).offsetHeight;
}

export function resolveDuration(
  d: TransitionProps['duration'],
  dir: 'enter' | 'leave',
): number | null {
  if (d == null) return null;
  return isNumber(d) ? d : d[dir];
}

export function whenTransitionEnds(
  el: Element,
  type: TransitionProps['type'],
  explicit: number | null,
  resolve: () => void,
): TransitionCleanup {
  if (explicit != null) {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve();
    }, explicit);
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }
  const info = getTransitionInfo(el, type);
  if (!info) {
    resolve();
    return () => {};
  }
  let done = false;
  let ended = 0;
  const finish = (): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    el.removeEventListener(info.event, onEnd);
    resolve();
  };
  const onEnd = (event: Event): void => {
    if (event.target === el && ++ended >= info.propCount) finish();
  };
  el.addEventListener(info.event, onEnd);
  const timer = setTimeout(finish, info.timeout + 1);
  return () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    el.removeEventListener(info.event, onEnd);
  };
}

export function resolveSlotElement(value: unknown, componentName: string): Element | null {
  if (value == null || value === false) return null;
  if (isArray(value)) {
    if (value.length === 0) return null;
    if (__DEV__ && value.length > 1) {
      throw new Error(
        `[essor] <${componentName}> expects a single root child. Use <TransitionGroup> for multiple children.`,
      );
    }
    return resolveSlotElement(value[0], componentName);
  }
  if (isFunction(value)) return resolveSlotElement((value as () => unknown)(), componentName);
  if (value instanceof Element) return value;
  if (__DEV__) {
    warn(`[${componentName}] received a non-element child; animation will be skipped.`);
  }
  return null;
}

export interface PhaseRunOptions {
  useCss: boolean;
  type: TransitionProps['type'];
  explicit: number | null;
  fromCls: string;
  activeCls: string;
  toCls: string;
  onBefore?: (el: Element) => void;
  onHook?: (el: Element, done: () => void) => void;
  onFinish: (cancelled: boolean) => void;
}

/** Shared CSS + JS enter/leave runner used by both Transition and TransitionGroup. */
export function runTransitionPhase(
  el: Element,
  opts: PhaseRunOptions,
): (cancelled?: boolean) => void {
  opts.onBefore?.(el);
  if (opts.useCss) {
    addClass(el, opts.fromCls);
    addClass(el, opts.activeCls);
  }

  let called = false;
  let activeWait: TransitionCleanup | null = null;
  const done = (cancelled = false): void => {
    if (called) return;
    called = true;
    const wait = activeWait;
    activeWait = null;
    if (cancelled && wait) wait();
    if (opts.useCss) {
      removeClass(el, opts.fromCls);
      removeClass(el, opts.activeCls);
      removeClass(el, opts.toCls);
    }
    opts.onFinish(cancelled);
  };

  activeWait = nextFrameCancellable(() => {
    if (called) return;
    if (opts.useCss) {
      removeClass(el, opts.fromCls);
      addClass(el, opts.toCls);
    }
    if (opts.onHook) {
      opts.onHook(el, () => done(false));
    } else if (opts.useCss) {
      activeWait = whenTransitionEnds(el, opts.type, opts.explicit, () => {
        activeWait = null;
        done(false);
      });
    } else {
      done(false);
    }
  });
  return done;
}
