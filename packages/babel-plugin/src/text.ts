/**
 * JSX text normalization and whole-text element (title, textarea, style, script) helpers.
 */
import * as t from '@babel/types';
import { STYLE_END_TAG, startsWith } from '@estjs/shared';
import { TAG_NAMES, WHITESPACE } from './constants';

const WHOLE_TEXT_TAGS = new Set(['title', 'textarea', TAG_NAMES.STYLE, TAG_NAMES.SCRIPT]);
const SCRIPT_END_TAG = /<\/script(?=[\t\n\f\r />])/i;

export function getJSXText(value: string): string {
  if (!value) return '';
  const lines = value.split(/\r\n|\n|\r/);
  let lastNonEmptyLine = 0;

  for (const [i, line] of lines.entries()) {
    if (/[^ \t]/.test(line)) {
      lastNonEmptyLine = i;
    }
  }

  let str = '';
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replaceAll('\t', ' ');
    if (i !== 0) line = line.replace(/^ +/, '');
    if (i !== lines.length - 1) line = line.replace(/ +$/, '');
    if (line) {
      if (i !== lastNonEmptyLine) line += ' ';
      str += line;
    }
  }
  return str;
}

export function isWholeTextTag(tag: string): boolean {
  return WHOLE_TEXT_TAGS.has(tag);
}

export function serializeStaticWholeText(tag: string, text: string): string {
  if (tag === TAG_NAMES.STYLE || tag === TAG_NAMES.SCRIPT) return text;
  const escaped = escapeWholeText(text);
  if (tag === TAG_NAMES.TEXTAREA && startsWith(text, WHITESPACE.NEWLINE)) {
    return `${WHITESPACE.NEWLINE}${escaped}`;
  }
  return escaped;
}

export function escapeWholeText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function hasRawTextEndTag(tag: string, text: string): boolean {
  if (tag === TAG_NAMES.STYLE) return STYLE_END_TAG.test(text);
  if (tag === TAG_NAMES.SCRIPT) return SCRIPT_END_TAG.test(text);
  return false;
}

/** Checks if an expression subtree contains any JSX elements or fragments. */
export function containsJSX(node: t.Node): boolean {
  let found = false;
  t.traverseFast(node, (descendant) => {
    if (t.isJSXElement(descendant) || t.isJSXFragment(descendant)) {
      found = true;
      return t.traverseFast.stop;
    }
  });
  return found;
}
