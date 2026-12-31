/**
 * Synchronous and async-retry string SSR entrypoints (`renderToString`,
 * `renderToStringAsync`) plus compiled template interleaving (`render`, `ssr`,
 * `ssrComponent`, `createSSRComponent`).
 */

import { error, isArray, isFunction, isPromise, isString } from '@estjs/shared';
import {
  type Scope,
  createScope,
  disposeScope,
  getActiveScope,
  resetHydrationKey,
  runWithScope,
  setActiveScope,
} from '../scope';
import {
  MAX_RENDER_PASSES,
  type RenderState,
  type SSRContext,
  createRenderState,
  getRenderState,
  runWithRenderState,
} from './state';
import { inheritAttrs, trackSSRProps } from './attrs';
import { type SSRNode, createSSRNode, resolveValue } from './serialize';
import type { ComponentProps } from '../constants';

type SSRComponentFn<P = ComponentProps> = ((props: P) => unknown) & { inheritAttrs?: boolean };

function runInFreshScope<T>(fn: () => T, parent: Scope | null = getActiveScope()): T {
  const scope = createScope(parent);
  try {
    return runWithScope(scope, fn);
  } finally {
    disposeScope(scope);
  }
}

export function assertSyncRenderResult(result: unknown, apiName: string): void {
  if (isPromise(result)) {
    throw new Error(
      `${apiName} received a Promise - use renderToStringAsync for async components.`,
    );
  }
}

/**
 * Render a component to an HTML string inside an isolated root state and scope.
 */
export function renderToString<P extends ComponentProps = ComponentProps>(
  component: SSRComponentFn<P>,
  props: P | ComponentProps = {},
  context: SSRContext | null = null,
): string {
  if (!isFunction(component)) {
    error('Component must be a function');
    return '';
  }

  const state = createRenderState(context);
  return runWithRenderState(state, () =>
    runInFreshScope(() => {
      resetHydrationKey();
      const result = component(props as P);
      assertSyncRenderResult(result, 'renderToString');
      const html = resolveValue(result, state);
      if (state.pending.length > 0) {
        throw new Error('renderToString received async content - use renderToStringAsync.');
      }
      return html;
    }, null),
  );
}

/**
 * Interleave static template fragments with dynamic values. String values are
 * already serialized; other values are resolved as SSR content.
 */
export function render(templates: string[], ...values: unknown[]): string {
  const state = getRenderState();
  const templateLen = templates.length;
  const valueLen = values.length;
  let content = '';

  for (let i = 0; i < templateLen; i++) {
    content += templates[i];
    if (i < valueLen) {
      const value = values[i];
      content += isString(value) ? value : resolveValue(value, state);
    }
  }

  return content;
}

/** Compiler-only SSR template helper returning a branded SSRNode. */
export function ssr(templates: string[], ...values: unknown[]): SSRNode {
  return createSSRNode(render(templates, ...values));
}

/**
 * Async variant of {@link renderToString}. Awaits component results and retries
 * suspended `lazy()` boundaries while keeping `provide()` and `getSSRContext()`
 * isolated per request.
 */
export function renderToStringAsync<P extends ComponentProps = ComponentProps>(
  component: SSRComponentFn<P>,
  props: P | ComponentProps = {},
  context: SSRContext | null = null,
): Promise<string> {
  if (!isFunction(component)) {
    error('Component must be a function');
    return Promise.resolve('');
  }

  const state = createRenderState(context);
  return runWithRenderState(state, () => renderAsync(state));

  async function renderAsync(currentState: RenderState): Promise<string> {
    let passScope: Scope | null = null;
    try {
      for (let pass = 0; pass < MAX_RENDER_PASSES; pass++) {
        if (passScope) {
          const prev = passScope;
          passScope = null;
          runWithRenderState(currentState, () => disposeScope(prev));
        }
        if (currentState.ssrContext) {
          currentState.ssrContext.teleports = Object.create(null) as Record<string, string>;
        }
        passScope = createScope(null);
        currentState.scope = passScope;
        currentState.pending = [];

        const scope = passScope;
        const result = runWithRenderState(currentState, () =>
          runWithScope(scope, () => {
            resetHydrationKey();
            return component(props as P);
          }),
        );
        const resolvedResult = isPromise(result) ? await result : result;
        const html = await resolveAsync(resolvedResult, currentState, scope, 0);
        if (currentState.pending.length === 0) return html;
        await Promise.allSettled(currentState.pending);
      }
      throw new Error('renderToStringAsync exceeded 1000 render passes.');
    } finally {
      if (passScope) {
        const finalScope = passScope;
        runWithRenderState(currentState, () => {
          try {
            disposeScope(finalScope);
          } finally {
            setActiveScope(null);
          }
        });
      }
    }
  }
}

async function resolveAsync(
  content: unknown,
  state: RenderState,
  scope: Scope,
  depth: number,
): Promise<string> {
  if (depth >= MAX_RENDER_PASSES) {
    throw new RangeError('SSR component tree is cyclic or exceeds 1000 render levels.');
  }
  if (isPromise(content)) {
    return resolveAsync(await content, state, scope, depth + 1);
  }
  if (isArray(content)) {
    let out = '';
    for (const item of content) {
      if (isPromise(item) || isArray(item) || typeof item === 'function') {
        out += await resolveAsync(item, state, scope, depth + 1);
      } else {
        out += resolveValue(item, state);
      }
    }
    return out;
  }
  if (typeof content === 'function') {
    const next = runWithRenderState(state, () =>
      runWithScope(scope, () => (content as () => unknown)()),
    );
    return resolveAsync(next, state, scope, depth + 1);
  }
  return resolveValue(content, state);
}

/** Render a nested SSR component inside a child scope with fallthrough attribute merging. */
export function createSSRComponent<P extends ComponentProps = ComponentProps>(
  component: SSRComponentFn<P>,
  props: P | ComponentProps = {},
): string {
  if (!isFunction(component)) {
    error('createSSRComponent: Component is not a function');
    return '';
  }

  return runInFreshScope(() => {
    const state = getRenderState();
    const tracked = trackSSRProps(component, props as P & object);
    const result = component(tracked.props);
    assertSyncRenderResult(result, 'createSSRComponent');
    const markup = resolveValue(result, state);
    const attrs = tracked.collect();
    return attrs ? inheritAttrs(markup, attrs) : markup;
  });
}

/** Compiler-only component helper returning a branded SSRNode. */
export function ssrComponent<P extends ComponentProps = ComponentProps>(
  component: SSRComponentFn<P>,
  props: P | ComponentProps = {},
): SSRNode {
  return createSSRNode(createSSRComponent(component, props));
}
