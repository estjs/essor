import { describe, expect, it } from 'vitest';
import {
  hasFallthroughCandidate,
  includeBooleanAttr,
  isBooleanAttr,
  isDelegatedEvent,
  isDroppedAttr,
  isFallthroughAttr,
  isHTMLTag,
  isMathMLTag,
  isOn,
  isSSRSafeAttrName,
  isSVGTag,
  isSelfClosingTag,
  isUnsafeUrl,
  isUrlAttribute,
  normalizeAttrName,
  propsToAttrMap,
} from '../src/dom';

describe('dom utilities', () => {
  describe('event helpers', () => {
    it('isOn matches on[A-Z] keys only', () => {
      for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
        expect(isOn(`on${letter}`)).toBe(true);
      }
      for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
        expect(isOn(`on${letter}`)).toBe(false);
      }
      for (const key of ['', 'o', 'on', 'on1', 'on ', 'off', 'oN', 'on!']) {
        expect(isOn(key)).toBe(false);
      }
    });

    it('isDelegatedEvent identifies delegated DOM events', () => {
      expect(isDelegatedEvent('click')).toBe(true);
      expect(isDelegatedEvent('pointerdown')).toBe(true);
      expect(isDelegatedEvent('scroll')).toBe(false);
    });
  });

  describe('attribute classification and fallthrough policy', () => {
    it('isFallthroughAttr and hasFallthroughCandidate match styling and identity attrs', () => {
      for (const key of [
        'class',
        'className',
        'style',
        'id',
        'role',
        'tabIndex',
        'tabindex',
        'aria-label',
        'data-id',
      ]) {
        expect(isFallthroughAttr(key)).toBe(true);
      }
      for (const key of ['value', 'href', 'onClick', 'disabled']) {
        expect(isFallthroughAttr(key)).toBe(false);
      }
      expect(hasFallthroughCandidate({ label: 'hi' })).toBe(false);
      expect(hasFallthroughCandidate({ ref: () => {} })).toBe(false);
      expect(hasFallthroughCandidate({ ref: () => {} }, true)).toBe(true);
      expect(hasFallthroughCandidate({ class: 'btn' })).toBe(true);
    });

    it('boolean attribute predicates handle standard and special attrs', () => {
      for (const attr of [
        'itemscope',
        'allowfullscreen',
        'formnovalidate',
        'ismap',
        'nomodule',
        'novalidate',
        'readonly',
        'disabled',
        'checked',
        'selected',
        'hidden',
        'multiple',
      ]) {
        expect(isBooleanAttr(attr)).toBe(true);
      }
      for (const attr of ['class', 'style', 'id']) {
        expect(isBooleanAttr(attr)).toBe(false);
      }
      expect(includeBooleanAttr(true)).toBe(true);
      expect(includeBooleanAttr('true')).toBe(true);
      expect(includeBooleanAttr('')).toBe(true);
      expect(includeBooleanAttr(1)).toBe(true);
      expect(includeBooleanAttr(false)).toBe(false);
      expect(includeBooleanAttr(null)).toBe(false);
      expect(includeBooleanAttr(undefined)).toBe(false);
      expect(includeBooleanAttr(0)).toBe(false);
    });

    it('isDroppedAttr and isUrlAttribute share consistent metadata', () => {
      expect(isDroppedAttr('onclick')).toBe(true);
      expect(isDroppedAttr('innerHTML')).toBe(true);
      expect(isDroppedAttr('outerHTML')).toBe(true);
      expect(isDroppedAttr('srcdoc')).toBe(true);
      expect(isDroppedAttr('bad attr')).toBe(true);
      expect(isDroppedAttr('onmouseover')).toBe(true);
      expect(isDroppedAttr('class')).toBe(false);
      expect(isUrlAttribute('href')).toBe(true);
      expect(isUrlAttribute('src')).toBe(true);
      expect(isUrlAttribute('title')).toBe(false);
    });

    it('isSSRSafeAttrName rejects empty/unsafe names and caps cache size', () => {
      for (const attr of ['class', 'id', 'data-test', 'aria-label', 'x-custom', 'attr_name']) {
        expect(isSSRSafeAttrName(attr)).toBe(true);
      }
      for (const attr of [
        '',
        'foo"bar',
        'foo>bar',
        'foo/bar',
        "foo'bar",
        'foo bar',
        'foo\nbar',
        'foo\tbar',
      ]) {
        expect(isSSRSafeAttrName(attr)).toBe(false);
      }
      const uniqueSafe = `safe-attr-${Date.now()}`;
      const uniqueUnsafe = `foo"bar-${Date.now()}`;
      expect(isSSRSafeAttrName(uniqueSafe)).toBe(true);
      expect(isSSRSafeAttrName(uniqueSafe)).toBe(true);
      expect(isSSRSafeAttrName(uniqueUnsafe)).toBe(false);
      expect(isSSRSafeAttrName(uniqueUnsafe)).toBe(false);

      for (let i = 0; i < 1005; i++) {
        expect(isSSRSafeAttrName(`data-cache-${i}`)).toBe(true);
      }
    });

    it('isUnsafeUrl blocks executable protocols and markup data URIs', () => {
      for (const url of [
        'javascript:alert(1)',
        '  JaVa\tScRiPt:alert(1)',
        'vbscript:msgbox(1)',
        'data:text/html,<script>alert(1)</script>',
        'data:image/svg+xml;base64,PHN2Zz4=',
        'data:application/xml;utf8,<x/>',
      ]) {
        expect(isUnsafeUrl(url)).toBe(true);
      }
      for (const url of [
        'https://example.com',
        '/relative/path',
        'data:image/png;base64,iVBORw0KGgo=',
        'mailto:user@example.com',
      ]) {
        expect(isUnsafeUrl(url)).toBe(false);
      }
    });

    it('propsToAttrMap and normalizeAttrName map React-style DOM names', () => {
      expect(propsToAttrMap.acceptCharset).toBe('accept-charset');
      expect(propsToAttrMap.className).toBe('class');
      expect(propsToAttrMap.htmlFor).toBe('for');
      expect(propsToAttrMap.httpEquiv).toBe('http-equiv');
      expect(propsToAttrMap.tabIndex).toBe('tabindex');
      expect(normalizeAttrName('className')).toBe('class');
      expect(normalizeAttrName('htmlFor')).toBe('for');
      expect(normalizeAttrName('id')).toBe('id');
    });
  });

  describe('tag checks', () => {
    it('classifies HTML, SVG, MathML, and void tags accurately', () => {
      for (const tag of ['div', 'span', 'p', 'a', 'img']) expect(isHTMLTag(tag)).toBe(true);
      expect(isHTMLTag('svg')).toBe(false);

      for (const tag of ['svg', 'path', 'circle', 'rect']) expect(isSVGTag(tag)).toBe(true);
      expect(isSVGTag('div')).toBe(false);

      for (const tag of ['math', 'mfrac', 'msqrt']) expect(isMathMLTag(tag)).toBe(true);
      expect(isMathMLTag('div')).toBe(false);

      for (const tag of ['img', 'input', 'br', 'hr']) expect(isSelfClosingTag(tag)).toBe(true);
      expect(isSelfClosingTag('div')).toBe(false);
    });
  });
});
