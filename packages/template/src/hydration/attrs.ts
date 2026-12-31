import {
  formatCssPropName,
  isString,
  normalizeClassName,
  normalizeStyle,
  parseStyleString,
} from '@estjs/shared';
import { SPREAD_NAME } from '../constants';
import { hydrateSpread, patchAttr, patchClass, patchStyle } from '../patch';
import { isFallbackNode, isHydrating } from './state';

/**
 * Hydrate-mode `patchClass`: skips the initial write on adopted SSR elements
 * while still patching CSR fallback subtrees and post-hydration updates.
 */
export function patchClassHydrate(
  el: Element,
  prev: unknown,
  next: unknown,
  isSVG?: boolean,
): void {
  if (isHydrating() && !isFallbackNode(el)) return;
  patchClass(el, prev, next, isSVG);
}

/** Hydrate-mode `patchAttr`; see {@link patchClassHydrate}. */
export function patchAttrHydrate(el: Element, key: string, prev: unknown, next: unknown): void {
  if (isHydrating() && !isFallbackNode(el)) {
    if (key === SPREAD_NAME) hydrateSpread(el, next);
    return;
  }
  patchAttr(el, key, prev, next);
}

/** Hydrate-mode `patchStyle`; see {@link patchClassHydrate}. */
export function patchStyleHydrate(el: HTMLElement, prev: unknown, next?: unknown): void {
  if (isHydrating() && !isFallbackNode(el)) return;
  patchStyle(el, prev, next);
}

// ── Component fallthrough attribute adoption ─────────────────────────────────

/** Patches `key` on an adopted SSR root only when the existing attribute differs. */
export function adoptAttr(el: Element, key: string, next: unknown): void {
  const current = el.getAttribute(key);
  const expected = next == null ? null : String(next);
  if (current === expected) return;
  patchAttr(el, key, current, next);
}

/** Patches `class` on an adopted SSR root only when the class token set differs. */
export function adoptClass(el: Element, next: unknown, isSVG = false): void {
  const current = el.getAttribute('class') ?? '';
  const expected = normalizeClassName(next);
  if (current === expected || sameClassTokens(current, expected)) return;
  patchClass(el, current, expected, isSVG);
}

/** Patches `style` on an adopted SSR root only when normalized declarations differ. */
export function adoptStyle(el: HTMLElement, next: unknown): void {
  const current = el.style.cssText;
  if (typeof next === 'string' && current === next) return;
  if (sameStyleDeclarations(current, next)) return;
  patchStyle(el, current, next);
}

function sameClassTokens(left: string, right: string): boolean {
  const tokenize = (value: string) => [...new Set(value.split(/\s+/).filter(Boolean))].sort();
  const a = tokenize(left);
  const b = tokenize(right);
  return a.length === b.length && a.every((token, i) => token === b[i]);
}

function sameStyleDeclarations(currentCssText: string, next: unknown): boolean {
  const currentMap = parseStyleString(currentCssText);
  const normalizedNext = normalizeStyle(next);
  const nextMap =
    normalizedNext == null
      ? {}
      : isString(normalizedNext)
        ? parseStyleString(normalizedNext)
        : normalizedNext;

  const formattedNext: Record<string, string> = {};
  for (const key in nextMap) {
    const val = (nextMap as Record<string, unknown>)[key];
    if (val != null && val !== '') formattedNext[formatCssPropName(key)] = String(val).trim();
  }
  const currentKeys = Object.keys(currentMap);
  const nextKeys = Object.keys(formattedNext);
  if (currentKeys.length !== nextKeys.length) return false;
  return nextKeys.every((k) => String(currentMap[k] ?? '').trim() === formattedNext[k]);
}
