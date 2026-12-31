/**
 * Core DOM primitives: cached template cloning, single-node insertion/removal,
 * template tree walkers, reactive slot helpers, and memoized reactive patches.
 */

import { isArray, isFunction, isObject, warn } from '@estjs/shared';
import { type ReactiveEffectRunner, effect, isSignal } from '@estjs/signals';
import { type AnyNode, SVG_NAMESPACE } from './constants';
import { claimHydrationNode } from './hydration/bridge';

// ── Template cloning ────────────────────────────────────────

let sharedTemplate: HTMLTemplateElement | undefined;

/**
 * Compiles an HTML or SVG markup string into a lazy, cached DOM cloning factory.
 * Parses the markup once using a shared `<template>` element and clones its
 * root node on every call. Set `isSVG` for standalone SVG sub-templates so
 * elements inherit the SVG namespace.
 */
export function template(html: string, isSVG = false): () => Node {
  let node: Node | undefined;
  return () => {
    if (node === undefined) {
      const tmpl = (sharedTemplate ??= document.createElement('template'));
      if (isSVG) {
        tmpl.innerHTML = `<svg xmlns="${SVG_NAMESPACE}">${html}</svg>`;
        const wrapper = tmpl.content.firstChild as SVGElement | null;
        const first = wrapper?.firstChild ?? null;
        if (!first) throw new Error('Invalid template: empty content');
        node = first;
      } else {
        tmpl.innerHTML = html;
        const first = tmpl.content.firstChild;
        if (!first) throw new Error('Invalid template: empty content');
        node = first;
      }
      (node as ChildNode).remove();
      tmpl.innerHTML = '';
    }
    return node.cloneNode(true);
  };
}

// ── Memoized reactive patch helper ──────────────────────────

export type MemoEffectFn<T> = (previous: T) => T;

/**
 * Runs a reactive effect that passes the previous return value into the next
 * invocation. Used by compiled JSX bindings to diff attribute/class/style patches.
 */
export function memoEffect<T>(fn: MemoEffectFn<T>, initial?: T): ReactiveEffectRunner {
  let previous = initial as T;
  return effect(() => {
    previous = fn(previous);
  });
}

// ── Shared reactive slot helpers ────────────────────────────

/** Unwraps single-function slot arrays (`[fn] → fn`) produced by JSX children. */
export function unwrapSlot<T>(value: T): T {
  return (isArray(value) && value.length === 1 && isFunction(value[0]) ? value[0] : value) as T;
}

/** Reads a `Signal`, zero-arg accessor function, or plain value uniformly. */
export function readReactive<T>(value: unknown): T {
  if (isSignal(value)) return value.value as T;
  if (isFunction(value)) return (value as () => T)();
  return value as T;
}

// ── Low-level DOM node operations ───────────────────────────

export function removeNode(node: AnyNode): void {
  if (node instanceof Node && (node as ChildNode).parentNode) {
    (node as ChildNode).remove();
  }
}

export function insertNode(parent: Node, child: AnyNode, before?: Node | null): Node | undefined {
  if (!parent || !(child instanceof Node)) return;
  if (before && before.parentNode === parent) {
    parent.insertBefore(child, before);
  } else {
    parent.appendChild(child);
  }
  return child;
}

/**
 * Coerces an arbitrary render value into a DOM `Node`.
 * `null`, `undefined`, and `false` render an empty text node.
 */
export function normalizeNode(node: unknown): Node {
  if (node instanceof Node) return claimHydrationNode(node);

  const t = typeof node;
  if (node == null || t === 'string' || t === 'number' || t === 'boolean' || t === 'symbol') {
    return claimHydrationNode(
      document.createTextNode(node === false || node == null ? '' : String(node)),
    );
  }

  if (__DEV__ && isObject(node)) {
    warn(
      'Rendering a plain object as a node is not recommended. ' +
        'The object will be converted to its string representation.',
      node,
    );
  }
  return claimHydrationNode(document.createTextNode(String(node)));
}

// ── Template navigation walkers (used by compiled JSX) ──────

export function child(node: Node | null): Node | null {
  return node?.firstChild || null;
}

export function next(node: Node | null, step = 1): Node | null {
  while (node && step > 0) {
    node = node.nextSibling;
    step--;
  }
  return node || null;
}

export function nthChild(node: Node | null, index: number): Node | null {
  if (!node || index < 0) return null;
  let current = node.firstChild;
  while (current && index > 0) {
    current = current.nextSibling;
    index--;
  }
  return current || null;
}
