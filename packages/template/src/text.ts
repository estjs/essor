/**
 * Environment-neutral text normalization and spec-guaranteed text binding.
 * Kept free of `reconcile.ts` and DOM globals at module load so both client
 * (`insertText`) and server (`server/attrs.ts`) share a single implementation.
 */

import { isFunction } from '@estjs/shared';
import { effect, isSignal } from '@estjs/signals';
import { hydrationBridge } from './hydration/bridge';

/** Normalizes text/signal/getter/array values into a flat string (`null`/`undefined`/`false` → `''`). */
export function normalizeTextContent(value: unknown): string {
  if (value == null || value === false) return '';
  if (isFunction(value)) return normalizeTextContent(value());
  if (isSignal(value)) return normalizeTextContent(value.value);
  if (Array.isArray(value)) {
    let text = '';
    for (const item of value) text += normalizeTextContent(item);
    return text;
  }
  return String(value);
}

/**
 * Binds an element whose content is guaranteed by HTML spec or JS syntax to be
 * pure text (`<title>`, `<textarea>`, `<style>`, template literals).
 * Keeps CSR and SSR templates byte-identical with zero placeholder spaces.
 */
export function insertText(parent: Element, getter: unknown): void {
  let textNode: Text | null = null;
  let initialized = false;

  effect(() => {
    const text = normalizeTextContent(getter);
    if (!initialized) {
      initialized = true;
      const existing = parent.firstChild;
      if (
        hydrationBridge.active?.isNodeHydrated(parent) &&
        existing &&
        existing.nodeType === 3 &&
        existing === parent.lastChild
      ) {
        textNode = existing as Text;
        if (textNode.data !== text) textNode.data = text;
        return;
      }
      parent.textContent = text;
      textNode = parent.firstChild as Text | null;
      return;
    }

    if (textNode) {
      if (textNode.data !== text) textNode.data = text;
    } else if (text !== '') {
      parent.textContent = text;
      textNode = parent.firstChild as Text | null;
    }
  });
}
