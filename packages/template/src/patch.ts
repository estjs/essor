/**
 * Tree-shakable DOM attribute, class, and style patching leaf module.
 */

import {
  formatCssPropName,
  includeBooleanAttr,
  isArray,
  isBooleanAttr,
  isDroppedAttr,
  isFunction,
  isObject,
  isOn,
  isString,
  isSymbol,
  isUnsafeUrl,
  isUrlAttribute,
  normalizeClassName,
  warn,
} from '@estjs/shared';
import {
  KEY_PROP,
  SPREAD_NAME,
  SVG_NAMESPACE,
  XLINK_NAMESPACE,
  XMLNS_NAMESPACE,
} from './constants';
import { addEvent } from './events';

export type AttrValue = unknown;
export type ClassValue = string | Record<string, boolean> | ClassValue[] | null | undefined;
export type Style = string | Record<string, string | string[]> | null | undefined;

// ── Class patching ──────────────────────────────────────────

let hasFallthroughClasses = false;
const ownClasses = new WeakMap<Element, string>();
const fallthroughClassLayers = new WeakMap<Element, Map<object, string>>();

function writeClass(el: Element, value: string, isSVG: boolean): void {
  if (!value) {
    el.removeAttribute('class');
  } else if (isSVG || el.namespaceURI === SVG_NAMESPACE) {
    el.setAttribute('class', value);
  } else {
    el.className = value;
  }
}

function composeFallthroughClass(el: Element, own: string): string {
  const layers = fallthroughClassLayers.get(el);
  if (!layers || layers.size === 0) return own;
  let combined = own;
  for (const extra of layers.values()) {
    if (extra) combined = combined ? `${combined} ${extra}` : extra;
  }
  return combined;
}

/**
 * Updates or removes a single component layer's fallthrough `class` on `el`
 * without clobbering the element's own reactive `patchClass` updates.
 */
export function patchFallthroughClass(
  el: Element,
  owner: object,
  next: unknown,
  adoptOnly = false,
): string {
  const normalizedExtra = normalizeClassName(next);
  let layers = fallthroughClassLayers.get(el);

  if (!ownClasses.has(el)) {
    const existing = (el.getAttribute('class') ?? '').trim();
    if (adoptOnly && normalizedExtra && existing) {
      const extraSet = new Set(normalizedExtra.split(/\s+/));
      const remaining = existing
        .split(/\s+/)
        .filter((token) => token && !extraSet.has(token))
        .join(' ');
      ownClasses.set(el, remaining);
    } else {
      ownClasses.set(el, existing);
    }
  }

  if (normalizedExtra) {
    if (!layers) {
      hasFallthroughClasses = true;
      layers = new Map();
      fallthroughClassLayers.set(el, layers);
    }
    layers.set(owner, normalizedExtra);
  } else if (layers) {
    layers.delete(owner);
    if (layers.size === 0) fallthroughClassLayers.delete(el);
  }

  const combined = composeFallthroughClass(el, ownClasses.get(el) ?? '');
  if (!adoptOnly) {
    writeClass(el, combined, el.namespaceURI === SVG_NAMESPACE);
  }
  return combined;
}

/** Patches an element's `class` attribute (supports strings, arrays, objects, and SVG). */
export function patchClass(
  el: Element,
  prev: unknown,
  next: unknown,
  isSVG: boolean = false,
): void {
  if (prev === next) return;

  const normalizedNext = normalizeClassName(next);
  if (hasFallthroughClasses && fallthroughClassLayers.has(el)) {
    ownClasses.set(el, normalizedNext);
    writeClass(el, composeFallthroughClass(el, normalizedNext), isSVG);
    return;
  }

  if (!normalizedNext) {
    el.removeAttribute('class');
    return;
  }
  const normalizedPrev = isString(prev) ? prev.trim() : normalizeClassName(prev);
  if (normalizedPrev === normalizedNext) return;

  writeClass(el, normalizedNext, isSVG);
}

// ── Style patching ──────────────────────────────────────────

const importantRE = /\s*!important$/;
const styleDeclRE = /(?:^|;)\s*(--[\w-]+|[a-z][a-z\d-]*)\s*:/gi;

/**
 * Diffs and applies inline styles (CSS text string or property map) onto `el.style`.
 * Clears properties present in `prev` that are removed in `next`.
 */
export function patchStyle(el: HTMLElement, prev: unknown, next?: unknown): void {
  const style = el.style;
  if (next && isString(next)) {
    if (prev !== next) style.cssText = next;
    return;
  }
  if (!next) {
    if (prev) el.removeAttribute('style');
    return;
  }

  const nextObj = next as Record<string, unknown>;
  if (prev && !isString(prev)) {
    const prevObj = prev as Record<string, unknown>;
    for (const key in prevObj) {
      if (nextObj[key] == null) setStyle(style, key, '');
    }
  } else if (prev && isString(prev)) {
    styleDeclRE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = styleDeclRE.exec(prev)) !== null) {
      const key = match[1].trim();
      if (key && nextObj[key] == null) setStyle(style, key, '');
    }
  }

  for (const key in nextObj) {
    const value = nextObj[key];
    if (
      (!prev || isString(prev) || (prev as Record<string, unknown>)[key] !== value) &&
      value != null
    ) {
      setStyle(style, key, value as string | string[]);
    }
  }
}

/** Sets a single CSS property (supports custom properties, `!important`, and fallback arrays). */
export function setStyle(
  style: CSSStyleDeclaration,
  name: string,
  val: string | string[] | null | undefined,
): void {
  if (isArray(val)) {
    for (const item of val) setStyle(style, name, item);
    return;
  }
  if (val == null) val = '';

  const priority = isString(val) && importantRE.test(val) ? 'important' : '';
  if (priority) val = val.replace(importantRE, '');

  const prop = formatCssPropName(name);
  if (val === '') {
    style.removeProperty(prop);
  } else if (priority) {
    style.setProperty(prop, val, priority);
  } else if (prop.startsWith('--') || prop.includes('-')) {
    style.setProperty(prop, val);
  } else {
    (style as any)[prop] = val;
  }
}

// ── Attribute & spread patching ─────────────────────────────

const BOOLEAN_PROPERTY_ALIASES: Record<string, string> = {
  allowfullscreen: 'allowFullscreen',
  formnovalidate: 'formNoValidate',
  ismap: 'isMap',
  nomodule: 'noModule',
  novalidate: 'noValidate',
  readonly: 'readOnly',
};

function syncBooleanProperty(el: Element, key: string, value: boolean): void {
  if (el.namespaceURI === SVG_NAMESPACE) return;
  const prop = BOOLEAN_PROPERTY_ALIASES[key.toLowerCase()] ?? key;
  if (!(prop in el) || typeof (el as any)[prop] !== 'boolean') return;
  try {
    (el as any)[prop] = value;
  } catch {
    /* read-only DOM property */
  }
}

function shouldSetAsProp(el: Element, key: string): boolean {
  if (key === 'spellcheck' || key === 'draggable' || key === 'translate' || key === 'form') {
    return false;
  }
  if (key === 'list' && el.tagName === 'INPUT') return false;
  if (key === 'type' && el.tagName === 'TEXTAREA') return false;
  if (
    (key === 'width' || key === 'height') &&
    (el.tagName === 'IMG' ||
      el.tagName === 'VIDEO' ||
      el.tagName === 'CANVAS' ||
      el.tagName === 'SOURCE')
  ) {
    return false;
  }
  return key in el;
}

const spreadListeners = new WeakMap<
  Element,
  Map<string, { handler: EventListener; cleanup: () => void }>
>();
const spreadPrevSnapshots = new WeakMap<Element, Record<string, unknown>>();

function patchSpreadKey(el: Element, key: string, prev: unknown, next: unknown): void {
  if (key === 'class' || key === 'className') {
    patchClass(el, prev, next, el.namespaceURI === SVG_NAMESPACE);
    return;
  }
  if (key === 'style') {
    patchStyle(el as HTMLElement, prev, next);
    return;
  }
  if (isOn(key) && (isFunction(next) || isFunction(prev))) {
    const eventName = key.slice(2).toLowerCase();
    let listeners = spreadListeners.get(el);
    const existing = listeners?.get(eventName);
    if (existing && existing.handler === next) return;
    if (existing) {
      existing.cleanup();
      listeners!.delete(eventName);
    }
    if (isFunction(next)) {
      const handler = next as EventListener;
      const cleanup = addEvent(el, eventName, handler);
      if (!listeners) spreadListeners.set(el, (listeners = new Map()));
      listeners.set(eventName, { handler, cleanup });
    }
    return;
  }
  if (key === 'ref' || key.startsWith('bind:')) {
    if (__DEV__) {
      warn(`"${key}" is not supported inside a spread; apply it as a direct JSX attribute.`);
    }
    return;
  }
  patchAttr(el, key, prev, next);
}

/**
 * Hydrates a spread object on an adopted SSR element: skips rewriting already
 * server-rendered attributes while wiring spread event listeners and capturing
 * the initial snapshot so subsequent reactive mutations diff accurately.
 */
export function hydrateSpread(el: Element, next: unknown): void {
  const nextObj = isObject(next) ? (next as Record<string, unknown>) : null;
  if (!nextObj) {
    spreadPrevSnapshots.delete(el);
    return;
  }
  const snapshot: Record<string, unknown> = {};
  for (const attrKey in nextObj) {
    if (attrKey === SPREAD_NAME) continue;
    const val = nextObj[attrKey];
    snapshot[attrKey] = val;
    if (isOn(attrKey) && isFunction(val)) {
      patchSpreadKey(el, attrKey, undefined, val);
    }
  }
  spreadPrevSnapshots.set(el, snapshot);
}

/**
 * Patches a single DOM attribute/property or spread object (`SPREAD_NAME`).
 * Handles boolean properties, SVG/xlink/xmlns namespaces, unsafe URL stripping,
 * and blocks raw HTML sinks (`innerHTML`, `srcdoc`).
 */
export function patchAttr(el: Element, key: string, prev: AttrValue, next: AttrValue): void {
  if (key === KEY_PROP) {
    if (prev === next) return;
    if (next == null) el.removeAttribute(key);
    else el.setAttribute(key, String(next));
    return;
  }
  if (key === SPREAD_NAME) {
    const nextObj = isObject(next) ? (next as Record<string, unknown>) : null;
    // When spreading a reactive object or component props, `prev === next` is the same
    // reference even though its properties changed; diff against the last snapshot instead.
    const prevObj =
      prev === next
        ? (spreadPrevSnapshots.get(el) ?? null)
        : isObject(prev)
          ? (prev as Record<string, unknown>)
          : null;
    if (__DEV__ && next != null && !nextObj) warn('spread attribute must be an object');
    if (prevObj) {
      for (const attrKey in prevObj) {
        if (attrKey === SPREAD_NAME) {
          if (__DEV__) warn('nested spread attributes are ignored');
          continue;
        }
        if (!nextObj || !(attrKey in nextObj)) patchSpreadKey(el, attrKey, prevObj[attrKey], null);
      }
    }
    if (nextObj) {
      const snapshot: Record<string, unknown> = {};
      for (const attrKey in nextObj) {
        if (attrKey === SPREAD_NAME) {
          if (__DEV__) warn('nested spread attributes are ignored');
          continue;
        }
        const val = nextObj[attrKey];
        snapshot[attrKey] = val;
        patchSpreadKey(el, attrKey, prevObj?.[attrKey], val);
      }
      spreadPrevSnapshots.set(el, snapshot);
    } else {
      spreadPrevSnapshots.delete(el);
    }
    return;
  }

  if (isOn(key)) return;
  if (isDroppedAttr(key)) {
    if (__DEV__) warn(`${key} updates are ignored by patchAttr`);
    return;
  }

  const normalizedKey = key.toLowerCase();
  const elementIsSVG = el.namespaceURI === SVG_NAMESPACE;
  const isUrlAttr = isUrlAttribute(normalizedKey);
  const isXlink = elementIsSVG && normalizedKey.startsWith('xlink:');
  const isXmlns = elementIsSVG && key.startsWith('xmlns:');
  const attributeKey = elementIsSVG && isUrlAttr ? normalizedKey : key;

  let normalizedUrlValue: string | undefined;
  if (isUrlAttr && next != null) {
    normalizedUrlValue = String(next);
    if (isUnsafeUrl(normalizedUrlValue)) {
      if (isXlink) el.removeAttributeNS(XLINK_NAMESPACE, normalizedKey.slice(6));
      else el.removeAttribute(attributeKey);
      return;
    }
  }

  if (prev === next) return;

  const isBoolean = isBooleanAttr(key);
  if (next == null) {
    if (isXlink) el.removeAttributeNS(XLINK_NAMESPACE, normalizedKey.slice(6));
    else if (isXmlns) el.removeAttributeNS(XMLNS_NAMESPACE, key.slice(6));
    else el.removeAttribute(attributeKey);
    if (isBoolean || normalizedKey === 'indeterminate') syncBooleanProperty(el, key, false);
    return;
  }

  if (isBoolean) {
    const included = includeBooleanAttr(next);
    if (included) el.setAttribute(key, '');
    else el.removeAttribute(key);
    syncBooleanProperty(el, key, included);
    return;
  }

  const attrValue = normalizedUrlValue ?? (isSymbol(next) ? String(next) : next);
  if (isXlink) {
    el.setAttributeNS(XLINK_NAMESPACE, normalizedKey, String(attrValue));
  } else if (isXmlns) {
    el.setAttributeNS(XMLNS_NAMESPACE, key, String(attrValue));
  } else if (elementIsSVG) {
    el.setAttribute(attributeKey, String(attrValue));
  } else if (shouldSetAsProp(el, key)) {
    try {
      (el as any)[key] = attrValue;
    } catch {
      el.setAttribute(key, String(attrValue));
    }
  } else {
    el.setAttribute(key, String(attrValue));
  }
}
