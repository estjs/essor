import {
  STYLE_END_TAG,
  escapeHTML,
  escapeRCDATA,
  formatCssPropName,
  hasFallthroughCandidate,
  includeBooleanAttr,
  isArray,
  isBooleanAttr,
  isDroppedAttr,
  isFallthroughAttr,
  isNil,
  isObject,
  isSSRSafeAttrName,
  isSelfClosingTag,
  isString,
  isUnsafeUrl,
  isUrlAttribute,
  normalizeAttrName,
  normalizeClassName,
  normalizeStyle,
} from '@estjs/shared';
import { normalizeTextContent } from '../text';
import { RAW_TEXT_TAGS, findRawTextEnd, findTagEnd, skipMarkupTrivia } from './serialize';

/** Render a single attribute as an escaped attribute fragment (e.g. ` name="v"`). */
export function ssrAttr(name: string, value: unknown): string {
  if (isNil(value) || value === false) return '';
  if (isDroppedAttr(name) || !isSSRSafeAttrName(name)) return '';
  if (isBooleanAttr(name)) return includeBooleanAttr(value) ? ` ${name}` : '';
  if (value === true) return ` ${name}`;
  const attrValue = String(value);
  if (isUrlAttribute(name) && isUnsafeUrl(attrValue)) return '';
  return ` ${name}="${escapeHTML(attrValue)}"`;
}

/** Render a `class` attribute as an escaped attribute fragment. */
export function ssrClass(value: unknown): string {
  const normalized = normalizeClassName(value);
  return normalized ? ` class="${escapeHTML(normalized)}"` : '';
}

function serializeStyleObject(obj: Record<string, unknown>): string {
  let out = '';
  for (const key in obj) {
    const v = obj[key];
    if (v != null && v !== false) {
      const prop = formatCssPropName(key);
      const decl = `${escapeHTML(prop)}:${escapeHTML(String(v))}`;
      out = out ? `${out};${decl}` : decl;
    }
  }
  return out;
}

/** Render a `style` attribute as an escaped attribute fragment (no trailing semicolon). */
export function ssrStyle(value: unknown): string {
  if (isNil(value)) return '';
  if (isString(value)) return value ? ` style="${escapeHTML(value)}"` : '';
  if (!isObject(value)) return '';

  const normalized = normalizeStyle(value);
  if (!normalized) return '';
  if (isString(normalized)) return normalized ? ` style="${escapeHTML(normalized)}"` : '';
  const body = serializeStyleObject(normalized);
  return body ? ` style="${body}"` : '';
}

/** Render a spread of props as an escaped attribute fragment. */
export function ssrSpread(props: Record<string, unknown>): string {
  if (!isObject(props)) return '';
  let out = '';
  for (const key in props) {
    if (key === 'children' || key === 'ref' || isDroppedAttr(key)) continue;
    const name = normalizeAttrName(key);
    if (name === 'class') out += ssrClass(props[key]);
    else if (name === 'style') out += ssrStyle(props[key]);
    else out += ssrAttr(name, props[key]);
  }
  return out;
}

// Bind / select / whole-text helpers
export interface SSRBindModifiers {
  trim?: boolean;
  number?: boolean;
  lazy?: boolean;
}

interface SSRBindElementContext {
  tag?: string;
  type?: unknown;
}

function hasStringMatch(values: unknown[], value: string): boolean {
  for (const value_ of values) {
    if (String(value_) === value) return true;
  }
  return false;
}

/** Render a `bind:*` binding as an HTML attribute string. */
export function ssrBind(
  bindName: string,
  value: unknown,
  _modifiers?: SSRBindModifiers,
  ownValue?: unknown,
  element: SSRBindElementContext = {},
): string {
  if (bindName === 'files') return '';

  const tag = isString(element.tag) ? element.tag.toLowerCase() : '';
  const inputType = isString(element.type) ? element.type.toLowerCase() : '';

  if (bindName === 'checked' && isArray(value)) {
    const fallback = tag === 'input' && inputType !== 'radio' ? 'on' : '';
    const normalizedOwnValue = ownValue == null ? fallback : String(ownValue);
    if (ownValue == null && !fallback) return '';
    return hasStringMatch(value as unknown[], normalizedOwnValue) ? ' checked' : '';
  }
  if (bindName === 'checked' && tag === 'input' && inputType === 'radio') {
    const normalizedOwnValue = ownValue == null ? 'on' : String(ownValue);
    return String(value) === normalizedOwnValue ? ' checked' : '';
  }
  if (bindName === 'checked') return value ? ' checked' : '';
  if (bindName === 'value' && (tag === 'select' || tag === 'textarea')) return '';
  if (bindName === 'value' && isArray(value)) return '';
  return ssrAttr(bindName, value);
}

/** Render an `<option selected>` attribute for a bound `<select>`. */
export function ssrSelected(value: unknown, ownValue?: unknown): string {
  if (ownValue == null) return '';
  const normalizedOwnValue = String(ownValue);
  if (isArray(value)) {
    return hasStringMatch(value as unknown[], normalizedOwnValue) ? ' selected' : '';
  }
  return String(value) === normalizedOwnValue ? ' selected' : '';
}

/** Render escaped initial text for `<textarea bind:value>`. */
export function ssrTextValue(value: unknown, _modifiers?: SSRBindModifiers): string {
  void _modifiers;
  if (isNil(value) || value === false) return '';
  const text = String(value);
  const serialized = escapeHTML(text);
  return text.startsWith('\n') ? `\n${serialized}` : serialized;
}

/** Escape the ordinary text content used by a dynamic `textContent` property. */
export function ssrTextContentValue(value: unknown): string {
  return escapeHTML(normalizeTextContent(value));
}

export function ssrTextContent(tag: string, value: unknown): string {
  const normalizedTag = tag.toLowerCase();
  const text = normalizeTextContent(value);

  if (normalizedTag === 'title') return escapeRCDATA(text);
  if (normalizedTag === 'textarea') {
    const serialized = escapeRCDATA(text);
    return text.startsWith('\n') ? `\n${serialized}` : serialized;
  }
  if (normalizedTag === 'style') {
    if (STYLE_END_TAG.test(text)) {
      throw new Error('Unsafe </style> token in dynamic <style> text content.');
    }
    return text;
  }
  if (normalizedTag === 'script') {
    throw new Error('Dynamic <script> text content is not supported.');
  }
  throw new Error(`Unsupported whole-text element <${tag}>.`);
}

const TAG_NAME_RE = /^<(\/?)([a-z][\w:.-]*)/i;

function findRootOpeningTag(markup: string): { start: number; tag: string } | undefined {
  const start = skipMarkupTrivia(markup, 0);
  if (start >= markup.length || markup.charCodeAt(start) !== 60) return;

  const rootEnd = findTagEnd(markup, start);
  if (rootEnd === -1) return;

  const tag = markup.slice(start, rootEnd + 1);
  const opening = TAG_NAME_RE.exec(tag);
  if (!opening || opening[1]) return;

  const name = opening[2]!.toLowerCase();
  const tailStart = rootEnd + 1;
  if (tag.endsWith('/>') || isSelfClosingTag(name)) {
    return skipMarkupTrivia(markup, tailStart) === markup.length ? { start, tag } : undefined;
  }

  let cursor = tailStart;
  let depth = 1;
  let rawTextTag = RAW_TEXT_TAGS.has(name) ? name : undefined;
  let lowerHTML: string | undefined;

  while (cursor < markup.length) {
    if (rawTextTag) {
      const lower = (lowerHTML ??= markup.toLowerCase());
      const rawEnd = findRawTextEnd(markup, lower, cursor, rawTextTag);
      if (rawEnd === -1) return;
      const closeEnd = findTagEnd(markup, rawEnd);
      if (closeEnd === -1) return;
      if (rawTextTag === name && depth === 1) {
        return skipMarkupTrivia(markup, closeEnd + 1) === markup.length
          ? { start, tag }
          : undefined;
      }
      cursor = closeEnd + 1;
      rawTextTag = undefined;
      continue;
    }

    const next = markup.indexOf('<', cursor);
    if (next === -1) return;

    if (markup.startsWith('<!--', next)) {
      const commentEnd = markup.indexOf('-->', next + 4);
      if (commentEnd === -1) return;
      cursor = commentEnd + 3;
      continue;
    }

    const tagEnd = findTagEnd(markup, next);
    if (tagEnd === -1) return;
    const token = markup.slice(next, tagEnd + 1);
    const match = TAG_NAME_RE.exec(token);
    if (match) {
      const isClose = match[1] === '/';
      const tagName = match[2]!.toLowerCase();
      if (!isClose && !token.endsWith('/>') && !isSelfClosingTag(tagName)) {
        if (RAW_TEXT_TAGS.has(tagName)) rawTextTag = tagName;
        if (tagName === name) depth++;
      } else if (isClose && tagName === name) {
        depth--;
        if (depth === 0) {
          return skipMarkupTrivia(markup, tagEnd + 1) === markup.length
            ? { start, tag }
            : undefined;
        }
      }
    }
    cursor = tagEnd + 1;
  }
}

function isAttrWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

/**
 * Quote-aware rewrite of an opening tag's attributes, merging `class`/`style`
 * and replacing matching non-empty inherited attributes without touching quoted values.
 */
function mergeOpeningTagAttrs(tag: string, inherited: Map<string, string>): string {
  const closeLen = tag.endsWith('/>') ? 2 : 1;
  const limit = tag.length - closeLen;

  // Skip `<tagName`
  let cursor = 1;
  while (cursor < limit && !isAttrWhitespace(tag.charCodeAt(cursor))) cursor++;

  let out = tag.slice(0, cursor);
  while (cursor < limit) {
    const wsStart = cursor;
    while (cursor < limit && isAttrWhitespace(tag.charCodeAt(cursor))) cursor++;
    if (cursor >= limit) break;

    const nameStart = cursor;
    while (
      cursor < limit &&
      !isAttrWhitespace(tag.charCodeAt(cursor)) &&
      tag.charCodeAt(cursor) !== 61 /* = */
    ) {
      cursor++;
    }
    const rawKey = tag.slice(nameStart, cursor);
    const name = rawKey.toLowerCase();

    let own = '';
    let quoted = 0;
    let afterName = cursor;
    while (afterName < limit && isAttrWhitespace(tag.charCodeAt(afterName))) afterName++;
    if (afterName < limit && tag.charCodeAt(afterName) === 61 /* = */) {
      cursor = afterName + 1;
      while (cursor < limit && isAttrWhitespace(tag.charCodeAt(cursor))) cursor++;
      const ch = tag.charCodeAt(cursor);
      if (ch === 34 || ch === 39) {
        quoted = ch;
        const valStart = ++cursor;
        const valEnd = tag.indexOf(ch === 34 ? '"' : "'", valStart);
        if (valEnd === -1 || valEnd >= limit) {
          own = tag.slice(valStart, limit);
          cursor = limit;
        } else {
          own = tag.slice(valStart, valEnd);
          cursor = valEnd + 1;
        }
      } else {
        const valStart = cursor;
        while (cursor < limit && !isAttrWhitespace(tag.charCodeAt(cursor))) cursor++;
        own = tag.slice(valStart, cursor);
      }
    }

    const original = tag.slice(wsStart, cursor);
    const addition = inherited.get(name);
    if (addition === undefined) {
      out += original;
      continue;
    }
    inherited.delete(name);
    if (name !== 'class' && name !== 'style') {
      out += addition || original;
      continue;
    }
    if (!addition) {
      out += original;
      continue;
    }

    const safeOwn = quoted === 39 ? own.replaceAll('"', '&quot;') : own;
    const incoming = addition.slice(name.length + 3, -1);
    const separator =
      !safeOwn || (name === 'style' && safeOwn.trimEnd().endsWith(';'))
        ? ''
        : name === 'style'
          ? ';'
          : ' ';
    out += ` ${name}="${safeOwn}${separator}${incoming}"`;
  }

  for (const attr of inherited.values()) out += attr;
  out += tag.slice(limit);
  return out;
}

/** Add unconsumed component attributes to a single serialized root element. */
export function inheritAttrs(markup: string, attrs: Record<string, unknown>): string {
  const root = findRootOpeningTag(markup);
  if (!root) return markup;

  const inherited = new Map<string, string>();
  const classValues: unknown[] = [];
  for (const key of Object.keys(attrs)) {
    const name = normalizeAttrName(key);
    const value = attrs[key];
    if (name === 'class') {
      if (value != null && value !== false) classValues.push(value);
      continue;
    }
    const attribute = name === 'style' ? ssrStyle(value) : ssrAttr(name, value);
    if (attribute) inherited.set(name.toLowerCase(), attribute);
  }
  if (classValues.length > 0) {
    const cls = ssrClass(classValues.length === 1 ? classValues[0] : classValues);
    if (cls) inherited.set('class', cls);
  }
  if (inherited.size === 0) return markup;

  const withNewAttrs = mergeOpeningTagAttrs(root.tag, inherited);
  return markup.slice(0, root.start) + withNewAttrs + markup.slice(root.start + root.tag.length);
}

const returnNull = (): null => null;

export function trackSSRProps<P extends object>(
  component: Function & { inheritAttrs?: boolean },
  props: P,
): { props: P; collect: () => Record<string, unknown> | null } {
  if (
    component.inheritAttrs === false ||
    !isObject(props) ||
    isArray(props) ||
    !hasFallthroughCandidate(props)
  ) {
    return { props, collect: returnNull };
  }

  const consumed = new Set<string>();
  const tracked = new Proxy(props, {
    get(target, key, receiver) {
      if (typeof key === 'string' && isFallthroughAttr(key)) {
        consumed.add(key);
      }
      return Reflect.get(target, key, receiver);
    },
  });

  return {
    props: tracked,
    collect() {
      let result: Record<string, unknown> | null = null;
      for (const key of Reflect.ownKeys(props)) {
        if (typeof key !== 'string' || !isFallthroughAttr(key) || consumed.has(key)) {
          continue;
        }
        (result ??= Object.create(null) as Record<string, unknown>)[key] = Reflect.get(props, key);
      }
      return result;
    },
  };
}
