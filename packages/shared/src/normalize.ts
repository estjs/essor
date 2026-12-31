/**
 * Normalization utilities for class names and styles
 * Shared between template (client) and server packages
 */

import { isArray, isNumber, isObject, isString } from './base';

/**
 * Normalized style object type
 */
export type NormalizedStyle = Record<string, string | number>;

/**
 * Style value type that can be normalized
 */
export type StyleValue = string | NormalizedStyle | StyleValue[] | null | undefined;

/**
 * Class value type that can be normalized
 */
export type ClassValue = string | Record<string, boolean> | ClassValue[] | null | undefined;

/**
 * Parse CSS declarations without splitting delimiters inside strings, comments,
 * or parenthesized values.
 *
 * @param cssText - CSS style string.
 * @returns The parsed style properties.
 */
export function parseStyleString(cssText: string): NormalizedStyle {
  const styleObject: NormalizedStyle = {};
  appendStyleString(cssText, styleObject);
  return styleObject;
}

function appendStyleString(cssText: string, styleObject: NormalizedStyle): void {
  const len = cssText.length;
  let start = 0;
  let quote = '';
  let escaped = false;
  let inComment = false;
  let parenthesisDepth = 0;

  const flush = (end: number) => {
    if (end <= start) return;
    // Strip inline comments only when a comment token appeared inside the declaration.
    const raw = cssText.slice(start, end);
    const cleaned = raw.includes('/*') ? raw.replaceAll(/\/\*[\s\S]*?\*\//g, '') : raw;
    const separator = cleaned.indexOf(':');
    if (separator > 0 && separator < cleaned.length - 1) {
      const property = cleaned.slice(0, separator).trim();
      if (property) {
        styleObject[property] = cleaned.slice(separator + 1).trim();
      }
    }
  };

  for (let index = 0; index < len; index++) {
    const char = cssText.charCodeAt(index);

    if (inComment) {
      if (char === 42 /* * */ && cssText.charCodeAt(index + 1) === 47 /* / */) {
        inComment = false;
        index++;
      }
      continue;
    }

    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (char === 92 /* \ */) {
        escaped = true;
      } else if (cssText[index] === quote) {
        quote = '';
      }
      continue;
    }

    if (char === 47 /* / */ && cssText.charCodeAt(index + 1) === 42 /* * */) {
      inComment = true;
      index++;
      continue;
    }

    if (char === 34 /* " */ || char === 39 /* ' */) {
      quote = cssText[index];
      continue;
    }

    if (char === 92 /* \ */) {
      if (index + 1 < len) index++;
      continue;
    }

    if (char === 40 /* ( */) {
      parenthesisDepth++;
    } else if (char === 41 /* ) */ && parenthesisDepth > 0) {
      parenthesisDepth--;
    } else if (char === 59 /* ; */ && parenthesisDepth === 0) {
      flush(index);
      start = index + 1;
    }
  }

  flush(len);
}

/**
 * Normalize style value to a unified format.
 *
 * @param styleValue - Original style value (object, string, or array).
 * @returns {NormalizedStyle | string | undefined} Normalized style object or string.
 */
export function normalizeStyle(styleValue: unknown): NormalizedStyle | string | undefined {
  if (isString(styleValue)) {
    return styleValue;
  }

  if (!isArray(styleValue) && !isObject(styleValue)) return undefined;

  // Collections are flattened into one result so nested values do not create
  // temporary normalized objects that are immediately copied and discarded.
  const normalizedStyleObject: NormalizedStyle = {};
  appendStyleValue(styleValue, normalizedStyleObject);
  return normalizedStyleObject;
}

function appendStyleValue(value: unknown, target: NormalizedStyle): void {
  if (isString(value)) {
    appendStyleString(value, target);
    return;
  }

  if (isArray(value)) {
    for (const item of value) appendStyleValue(item, target);
    return;
  }

  if (!isObject(value)) return;

  for (const key in value) {
    const item = value[key];
    if (isString(item) || isNumber(item)) {
      target[key] = item;
    } else {
      appendStyleValue(item, target);
    }
  }
}

/**
 * Formats a JS style key as a CSS property name. Preserves `--*` custom
 * properties and prefixes uppercase letters (including vendor prefixes like
 * `WebkitTransform` -> `-webkit-transform`).
 */
export function formatCssPropName(propName: string): string {
  return propName.startsWith('--')
    ? propName
    : propName.replaceAll(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/**
 * Convert style object to CSS string without trailing semicolon.
 */
export function styleToString(styleValue: NormalizedStyle | string | undefined): string {
  if (!styleValue) {
    return '';
  }

  if (isString(styleValue)) {
    return styleValue;
  }

  let cssText = '';
  for (const propName in styleValue) {
    const propValue = styleValue[propName];

    if (isString(propValue) || isNumber(propValue)) {
      const decl = `${formatCssPropName(propName)}:${propValue}`;
      cssText = cssText ? `${cssText};${decl}` : decl;
    }
  }

  return cssText;
}

/**
 * Normalize class value to a unified string format.
 * Ignores nullish and boolean values (so `[cond && 'active']` never emits `'false'`).
 */
export function normalizeClassName(classValue: unknown): string {
  if (classValue == null || typeof classValue === 'boolean') return '';
  if (isString(classValue)) return classValue.trim();
  if (isNumber(classValue)) return String(classValue);

  let result = '';
  if (isArray(classValue)) {
    for (const item of classValue) {
      const normalized = normalizeClassName(item);
      if (normalized) result = result ? `${result} ${normalized}` : normalized;
    }
    return result;
  }

  if (isObject(classValue)) {
    for (const key in classValue) {
      if (classValue[key] && key) result = result ? `${result} ${key}` : key;
    }
    return result;
  }

  return '';
}
