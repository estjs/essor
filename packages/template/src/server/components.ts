/**
 * Server-side implementations of Essor's built-in components (`Fragment`,
 * `Transition`, `Portal`, `Suspense`, `For`, `Show`, and `lazy`).
 */

import { SLOT_CLOSE, SLOT_OPEN, isArray, isFunction, isNil, isString, warn } from '@estjs/shared';
import { isSignal } from '@estjs/signals';
import {
  type ComponentProps,
  TELEPORT_BLOCK_END,
  TELEPORT_BLOCK_START,
  TELEPORT_CALLSITE_ANCHOR,
} from '../constants';
import { getHydrationKey, withHydrationPrefix } from '../scope';
import { type SSRNode, createSSRNode, resolveValue } from './serialize';
import { MAX_RENDER_PASSES, capturePending, getRenderState, getSSRContext } from './state';
import { createSSRComponent } from './render';

export { TELEPORT_CALLSITE_ANCHOR, TELEPORT_BLOCK_START, TELEPORT_BLOCK_END };

export const STREAM_SUSPENSE_PREFIX = '$!s:';

export interface SSRComponentProps {
  children?: unknown;
  [key: string]: unknown;
}

/** SSR Fragment — serializes children to a branded SSR node. */
export function Fragment(props: SSRComponentProps): SSRNode {
  return createSSRNode(resolveValue(props.children, getRenderState()));
}

/** SSR Transition renders its children immediately on the server. */
export function Transition(props: SSRComponentProps): SSRNode {
  return createSSRNode(resolveValue(props.children, getRenderState()));
}

export interface SSRPortalProps extends SSRComponentProps {
  target?: string;
  disabled?: boolean | (() => boolean);
}

/**
 * SSR Portal — collects teleported content into `ctx.teleports[target]`.
 * Emits `<!--teleport-anchor-->` at the call site and wraps children with
 * `<!--teleport-start-->...<!--teleport-end-->` in the target buffer.
 */
export function Portal(props: SSRPortalProps): SSRNode {
  const { target, children } = props;
  const rendered = resolveValue(children, getRenderState());
  const disabled = isFunction(props.disabled)
    ? !!(props.disabled as () => boolean)()
    : !!props.disabled;

  if (disabled || !target) return createSSRNode(rendered);

  const ctx = getSSRContext();
  if (!ctx) return createSSRNode(rendered);

  if (!isString(target)) {
    if (__DEV__) {
      warn('[Portal] SSR only supports string selector targets; rendering inline.');
    }
    return createSSRNode(rendered);
  }

  ctx.teleports[target] =
    (ctx.teleports[target] ?? '') + TELEPORT_BLOCK_START + rendered + TELEPORT_BLOCK_END;

  return createSSRNode(TELEPORT_CALLSITE_ANCHOR);
}

/** SSR Suspense — emits uniform `<!--$-->...<!--/-->` markers and boundary-scoped hydration prefixes. */
export function Suspense(props: SSRComponentProps & { fallback?: unknown }): SSRNode {
  const { children, fallback } = props;
  const state = getRenderState();
  if (!state) {
    return createSSRNode(resolveValue(isNil(children) ? fallback : children, null));
  }

  const boundaryKey = getHydrationKey();
  const contentPrefix = `${boundaryKey}.`;
  const fallbackPrefix = `${boundaryKey}f.`;

  const { result: content, pending } = capturePending(state, () =>
    withHydrationPrefix(contentPrefix, () =>
      resolveValue(isNil(children) ? fallback : children, state),
    ),
  );

  if (pending.length === 0) return createSSRNode(`${SLOT_OPEN}${content}${SLOT_CLOSE}`);
  if (!state.streaming) {
    state.pending.push(...pending);
    return createSSRNode(`${SLOT_OPEN}${SLOT_CLOSE}`);
  }

  const stream = state.streaming;
  const id = `s${stream.nextId++}`;
  let passes = 0;
  function retry(): string | null {
    if (++passes > MAX_RENDER_PASSES) {
      throw new Error('Streaming Suspense exceeded 1000 render passes.');
    }
    const { result: next, pending: retryPending } = capturePending(state!, () =>
      withHydrationPrefix(contentPrefix, () => resolveValue(children, state)),
    );
    if (retryPending.length === 0) return next;
    stream.deferred.push({ id, promises: retryPending, render: retry });
    return null;
  }
  stream.deferred.push({ id, promises: pending, render: retry });

  const fallbackHTML =
    stream.renderFallback !== false && !isNil(fallback)
      ? withHydrationPrefix(fallbackPrefix, () => resolveValue(fallback, state))
      : '';
  return createSSRNode(`<!--${STREAM_SUSPENSE_PREFIX}${id}-->${fallbackHTML}${SLOT_CLOSE}`);
}

export interface SSRForProps<T> {
  each: T[] | Iterable<T> | { value: T[] } | (() => T[] | Iterable<T> | null | undefined) | null | undefined;
  children: (item: any, index: () => number) => unknown;
  key?: (item: T, index: number) => unknown;
  fallback?: unknown;
}

function resolveList<T>(input: SSRForProps<T>['each']): T[] {
  if (isNil(input)) return [];
  const raw = isSignal(input)
    ? (input as { value: T[] }).value
    : isFunction(input)
      ? (input as () => T[])()
      : input;
  if (isNil(raw)) return [];
  if (isArray(raw)) return raw as T[];
  if (typeof (raw as Iterable<T>)[Symbol.iterator] === 'function') {
    return Array.from(raw as Iterable<T>);
  }
  return [];
}

/** SSR For — aligns callback signature with client dual-mode `<For>`. */
export function For<T>(props: SSRForProps<T>): SSRNode {
  const state = getRenderState();
  const list = resolveList<T>(props.each);

  if (list.length === 0) {
    const fb = isFunction(props.fallback) ? props.fallback() : props.fallback;
    return createSSRNode(resolveValue(fb, state));
  }

  const rawRender = props.children as unknown;
  const render = isArray(rawRender) && rawRender.length === 1 ? rawRender[0] : rawRender;
  if (!isFunction(render)) return createSSRNode('');

  const keyed = isFunction(props.key);
  let out = '';
  for (const [i, item] of list.entries()) {
    const readIndex = () => i;
    out += resolveValue(
      keyed
        ? (render as (item: () => T, index: () => number) => unknown)(() => item, readIndex)
        : (render as (item: T, index: () => number) => unknown)(item, readIndex),
      state,
    );
  }
  return createSSRNode(out);
}

/** SSR Index — matches client `<Index>` callback signature `(item: () => T, index: number)`. */
export function Index<T>(props: {
  each: SSRForProps<T>['each'];
  children: (item: () => T, index: number) => unknown;
  fallback?: unknown;
}): SSRNode {
  const state = getRenderState();
  const list = resolveList<T>(props.each);

  if (list.length === 0) {
    const fb = isFunction(props.fallback) ? props.fallback() : props.fallback;
    return createSSRNode(resolveValue(fb, state));
  }

  const rawRender = props.children as unknown;
  const render = isArray(rawRender) && rawRender.length === 1 ? rawRender[0] : rawRender;
  if (!isFunction(render)) return createSSRNode('');

  let out = '';
  for (const [i, item] of list.entries()) {
    out += resolveValue((render as (item: () => T, index: number) => unknown)(() => item, i), state);
  }
  return createSSRNode(out);
}

/** SSR TransitionGroup — renders wrapper tag with keyed reactive-item callback signature. */
export function TransitionGroup<T>(
  props: Omit<SSRForProps<T>, 'key'> & { key: (item: T, index: number) => unknown; tag?: string },
): SSRNode {
  const tag = isString(props.tag) && /^[a-z][\w-]*$/i.test(props.tag) ? props.tag : 'div';
  const body = For(props).html;
  return createSSRNode(`<${tag}>${body}</${tag}>`);
}

export interface SSRShowProps<T = unknown> {
  when: T | { value: T } | (() => T);
  children: unknown | ((value: T | (() => T)) => unknown);
  fallback?: unknown | (() => unknown);
  keyed?: boolean;
}

export function Show<T>(props: SSRShowProps<T>): SSRNode {
  const state = getRenderState();
  const input = props.when;
  const value = isSignal(input)
    ? (input as { value: T }).value
    : isFunction(input)
      ? (input as () => T)()
      : (input as T);
  if (!value) {
    return createSSRNode(
      resolveValue(isFunction(props.fallback) ? props.fallback() : props.fallback, state),
    );
  }
  const rawChildren = props.children;
  const children = isArray(rawChildren) && rawChildren.length === 1 ? rawChildren[0] : rawChildren;
  if (!isFunction(children)) return createSSRNode(resolveValue(children, state));
  const child = props.keyed
    ? (children as (value: T) => unknown)(value)
    : (children as (value: () => T) => unknown)(() => value);
  return createSSRNode(resolveValue(child, state));
}

type LazyModule<P> = { default: (props: P) => unknown } | ((props: P) => unknown);
export type LazyComponent<P extends ComponentProps = ComponentProps> = ((props: P) => unknown) & {
  preload: () => Promise<(props: P) => unknown>;
};

export function lazy<P extends ComponentProps = ComponentProps>(
  loader: () => Promise<LazyModule<P>>,
): LazyComponent<P> {
  let component: ((props: P) => unknown) | undefined;
  let loading: Promise<(props: P) => unknown> | undefined;
  const preload = (): Promise<(props: P) => unknown> => {
    if (component) return Promise.resolve(component);
    if (loading) return loading;
    loading = Promise.resolve()
      .then(loader)
      .then((module) => {
        const resolved = isFunction(module) ? module : module.default;
        if (!isFunction(resolved)) {
          throw new TypeError('lazy() loader must resolve to a component.');
        }
        component = resolved;
        loading = undefined;
        return resolved;
      })
      .catch((error) => {
        loading = undefined;
        throw error;
      });
    return loading;
  };

  const Lazy = ((props: P) => {
    const state = getRenderState();
    if (state?.lazyFailures?.has(Lazy)) throw state.lazyFailures.get(Lazy);
    if (component) return createSSRNode(createSSRComponent<P>(component, props));
    if (!state) throw new Error('lazy() can only render inside an SSR render pass.');

    const pending = preload().catch((error: unknown) => {
      (state.lazyFailures ??= new Map()).set(Lazy, error);
    });
    state.pending.push(pending);
    return createSSRNode('');
  }) as LazyComponent<P>;
  Lazy.preload = preload;
  return Lazy;
}
