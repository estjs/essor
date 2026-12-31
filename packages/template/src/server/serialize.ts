/**
 * SSR serialization primitives: unforgeable `TrustedSSRNode` branding,
 * primitive-first `resolveValue()`, `escape()`/`unsafeHTML()`, and minimal HTML
 * tag/raw-text scanners reused by `server/attrs.ts`.
 */

import { escapeHTML, isArray } from '@estjs/shared';
import { MAX_RENDER_PASSES, type RenderState, getRenderState } from './state';

const SSR_NODE = Symbol('essor.ssr-node');

export interface SSRNode {
  readonly [SSR_NODE]: true;
  readonly html: string;
  toString(): string;
}

class TrustedSSRNode implements SSRNode {
  #trusted = true;
  declare readonly [SSR_NODE]: true;
  readonly html: string;

  constructor(html: string) {
    this.html = html;
  }

  toString(): string {
    return this.html;
  }

  static is(value: unknown): value is TrustedSSRNode {
    return typeof value === 'object' && value !== null && #trusted in value;
  }
}

export function createSSRNode(html: string): SSRNode {
  return new TrustedSSRNode(html);
}

/**
 * Primitive-first serializer sharing a single `RenderState` lookup across
 * nested arrays and thunks. Leaf values skip depth tracking and try/finally.
 */
export function resolveValue(value: unknown, state: RenderState | null): string {
  if (typeof value === 'string') return escapeHTML(value);
  if (typeof value === 'number') return `${value}`;
  if (value == null || value === false) return '';
  if (value === true) return 'true';

  if (typeof value === 'object') {
    if (TrustedSSRNode.is(value)) return value.html;
    if (isArray(value)) {
      if (state && state.depth >= MAX_RENDER_PASSES) {
        throw new RangeError('SSR component tree is cyclic or exceeds 1000 render levels.');
      }
      if (state) state.depth++;
      try {
        let out = '';
        for (let i = 0; i < value.length; i++) out += resolveValue(value[i], state);
        return out;
      } finally {
        if (state) state.depth--;
      }
    }
  }

  if (typeof value === 'function') {
    if (state && state.depth >= MAX_RENDER_PASSES) {
      throw new RangeError('SSR component tree is cyclic or exceeds 1000 render levels.');
    }
    if (state) state.depth++;
    try {
      return resolveValue((value as () => unknown)(), state);
    } finally {
      if (state) state.depth--;
    }
  }

  return escapeHTML(String(value));
}

export function resolve(value: unknown): string {
  return resolveValue(value, getRenderState());
}

export function escape(value: unknown): string {
  return resolveValue(value, getRenderState());
}

/** Explicitly mark a string as trusted raw HTML for SSR output. */
export function unsafeHTML(html: string): SSRNode {
  return new TrustedSSRNode(html);
}

export const RAW_TEXT_TAGS = new Set(['title', 'textarea', 'style', 'script']);

export function skipMarkupTrivia(markup: string, start: number): number {
  let index = start;
  while (index < markup.length) {
    const ch = markup.charCodeAt(index);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 12 || ch === 13) {
      index++;
      continue;
    }
    if (markup.startsWith('<!--', index)) {
      const end = markup.indexOf('-->', index + 4);
      if (end === -1) return index;
      index = end + 3;
      continue;
    }
    break;
  }
  return index;
}

export function findTagEnd(html: string, start: number): number {
  let quote = 0;
  for (let i = start + 1; i < html.length; i++) {
    const code = html.charCodeAt(i);
    if (quote) {
      if (code === quote) quote = 0;
      continue;
    }
    if (code === 34 || code === 39) quote = code;
    else if (code === 62) return i;
  }
  return -1;
}

export function findRawTextEnd(
  html: string,
  lowerHTML: string,
  start: number,
  tag: string,
): number {
  const needle = `</${tag}`;
  let index = lowerHTML.indexOf(needle, start);
  while (index !== -1) {
    const boundary = lowerHTML[index + needle.length];
    if (boundary && /[\t\n\f\r />]/.test(boundary) && findTagEnd(html, index) !== -1) {
      return index;
    }
    index = lowerHTML.indexOf(needle, index + needle.length);
  }
  return -1;
}
