import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _toString } from '../src/base';
import {
  EMPTY_ARR,
  EMPTY_OBJ,
  applyBindModifiers,
  cacheStringFunction,
  camelCase,
  capitalize,
  coerceArray,
  def,
  endsWith,
  error,
  extend,
  hasChanged,
  hasOwn,
  info,
  isArray,
  isBigint,
  isBoolean,
  isBrowser,
  isFunction,
  isIntegerKey,
  isMap,
  isNil,
  isNull,
  isNumber,
  isObject,
  isPlainObject,
  isPrimitive,
  isPromise,
  isSet,
  isString,
  isSymbol,
  isUndefined,
  kebabCase,
  makeMap,
  noop,
  omitProps,
  startsWith,
  toRawType,
  warn,
} from '../src';

describe('base utilities', () => {
  it('coerceArray wraps non-array values and preserves arrays', () => {
    expect(coerceArray([1, 2, 3])).toEqual([1, 2, 3]);
    expect(coerceArray(['a', 'b'])).toEqual(['a', 'b']);
    expect(coerceArray(1)).toEqual([1]);
    expect(coerceArray('test')).toEqual(['test']);
    expect(coerceArray(null)).toEqual([null]);
    expect(coerceArray(undefined)).toEqual([undefined]);
  });

  it('cacheStringFunction memoizes results and caps cache growth', () => {
    let calls = 0;
    const fn = cacheStringFunction((str: string) => {
      calls++;
      return str.toUpperCase();
    });
    expect(fn('hello')).toBe('HELLO');
    expect(fn('hello')).toBe('HELLO');
    expect(calls).toBe(1);
    expect(fn('')).toBe('');

    for (let i = 0; i < 1005; i++) {
      expect(fn(`k${i}`)).toBe(`K${i}`);
    }
    const callsAfterCap = calls;
    expect(fn('k1004')).toBe('K1004');
    expect(calls).toBe(callsAfterCap + 1);
  });

  it('hasChanged uses Object.is semantics', () => {
    expect(hasChanged(5, 10)).toBe(true);
    expect(hasChanged('old', 'new')).toBe(true);
    expect(hasChanged({ prop: 'same' }, { prop: 'same' })).toBe(true);
    expect(hasChanged(5, 5)).toBe(false);
    expect(hasChanged('same', 'same')).toBe(false);
    expect(hasChanged(Number.NaN, Number.NaN)).toBe(false);
    expect(hasChanged(Number.NaN, 5)).toBe(true);
  });

  it('hasOwn checks own properties only including symbols', () => {
    const sym = Symbol('symKey');
    const objWithSymbol = { key: 'value', [sym]: 'symbolValue' };
    const parent = { inheritedKey: 'value' };
    const child = Object.create(parent);
    child.ownKey = 'ownValue';

    expect(hasOwn({ key: 'value' }, 'key')).toBe(true);
    expect(hasOwn({ key: 'value' }, 'nonExistentKey')).toBe(false);
    expect(hasOwn(child, 'inheritedKey')).toBe(false);
    expect(hasOwn(child, 'ownKey')).toBe(true);
    expect(hasOwn(objWithSymbol, sym)).toBe(true);
    expect(hasOwn({}, 'key')).toBe(false);
    expect(hasOwn(() => {}, 'key')).toBe(false);
    expect(hasOwn(new Set(), 'key')).toBe(false);
  });

  it('isBrowser returns true in jsdom', () => {
    expect(isBrowser()).toBe(true);
  });

  it('_toString and toRawType report built-in tags', () => {
    expect(_toString.call({})).toBe('[object Object]');
    expect(_toString.call([])).toBe('[object Array]');
    expect(_toString.call(null)).toBe('[object Null]');
    expect(_toString.call(undefined)).toBe('[object Undefined]');
    expect(toRawType({})).toBe('Object');
    expect(toRawType([])).toBe('Array');
    expect(toRawType(new Date())).toBe('Date');
    expect(toRawType(new Map())).toBe('Map');
    expect(toRawType(new Set())).toBe('Set');
    expect(toRawType(null)).toBe('Null');
  });

  it('def defines a non-enumerable configurable property', () => {
    const obj: Record<string, unknown> = {};
    def(obj, 'hidden', 1);
    expect(obj.hidden).toBe(1);
    expect(Object.keys(obj)).toEqual([]);
    expect(Object.getOwnPropertyDescriptor(obj, 'hidden')).toMatchObject({
      configurable: true,
      enumerable: false,
      writable: false,
      value: 1,
    });

    def(obj, 'mutable', 'a', true);
    obj.mutable = 'b';
    expect(obj.mutable).toBe('b');
  });

  it('extend assigns properties onto target in place', () => {
    const a = { x: 1, y: 2 };
    expect(extend(a, { y: 3, z: 4 }, { a: 5 })).toBe(a);
    expect(a).toEqual({ x: 1, y: 3, z: 4, a: 5 });
    expect(extend({}, {})).toEqual({});
  });

  it('noop, EMPTY_OBJ, and EMPTY_ARR behave as immutable constants', () => {
    expect(noop()).toBeUndefined();
    expect(Object.isFrozen(EMPTY_OBJ)).toBe(true);
    expect(Object.isFrozen(EMPTY_ARR)).toBe(true);
    expect(() => {
      // @ts-expect-error verifying runtime freeze
      EMPTY_OBJ.foo = 'bar';
    }).toThrow();
    expect(() => {
      // @ts-expect-error verifying runtime freeze
      EMPTY_ARR.push(1);
    }).toThrow();
  });

  it('makeMap builds an exact comma-delimited lookup predicate', () => {
    const map = makeMap('a,b,c');
    expect(map('a')).toBe(true);
    expect(map('b')).toBe(true);
    expect(map('c')).toBe(true);
    expect(map('d')).toBe(false);
    expect(makeMap('')('a')).toBe(false);

    const spaced = makeMap('a, b, c');
    expect(spaced(' b')).toBe(true);
    expect(spaced('b')).toBe(false);
  });

  it('omitProps returns a lazy proxy view excluding specified keys', () => {
    expect(omitProps(null as unknown as Record<string, unknown>, ['a'])).toEqual({});
    expect(omitProps('str' as unknown as Record<string, unknown>, ['a'])).toEqual({});

    let getterCalls = 0;
    const source = {
      keep: 1,
      drop: 2,
      get lazy() {
        getterCalls++;
        return 3;
      },
    };
    const rest = omitProps(source, ['drop']);
    expect(getterCalls).toBe(0);
    expect(rest.keep).toBe(1);
    expect(rest.drop).toBeUndefined();
    expect('keep' in rest).toBe(true);
    expect('drop' in rest).toBe(false);
    expect(Object.keys(rest)).toEqual(['keep', 'lazy']);
    expect(Object.getOwnPropertyDescriptor(rest, 'drop')).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(rest, 'keep')?.value).toBe(1);
    expect(rest.lazy).toBe(3);
    expect(getterCalls).toBe(1);
  });
});

describe('type guards', () => {
  class TestClass {
    value = 1;
  }

  it.each([
    [
      'isObject',
      isObject,
      [{}, [], new Map(), new Set(), new WeakMap(), new WeakSet()],
      ['s', 1, null, undefined],
    ],
    [
      'isPromise',
      isPromise,
      [Promise.resolve(), { then: () => {} }],
      [{}, [], () => {}, null, undefined],
    ],
    ['isArray', isArray, [[], [1, 2]], [{}, 's', 1, null, undefined]],
    ['isString', isString, ['', 'str'], [1, {}, [], null, undefined]],
    ['isNumber', isNumber, [0, -1, 1.23, Number.NaN, Infinity], ['1', null, undefined]],
    ['isNull', isNull, [null], [undefined, 0, '']],
    ['isUndefined', isUndefined, [undefined], [null, 0, '']],
    ['isBoolean', isBoolean, [true, false], [0, 1, null, undefined, '', 'true']],
    ['isBigint', isBigint, [0n, 42n], [0, '0', null, undefined]],
    ['isSymbol', isSymbol, [Symbol(), Symbol('x')], ['s', 1, {}, null, undefined]],
    ['isSet', isSet, [new Set(), new Set([1])], [new Map(), [], {}, null, undefined]],
    ['isMap', isMap, [new Map(), new Map([['k', 'v']])], [new Set(), [], {}, null, undefined]],
    ['isNil', isNil, [null, undefined], [0, '', [], {}, false]],
    [
      'isFunction',
      isFunction,
      [() => {}, async () => {}, function* gen() {}],
      [{}, [], 's', 1, null, undefined],
    ],
    [
      'isPrimitive',
      isPrimitive,
      ['s', 1, true, 1n, Symbol(), null, undefined],
      [{}, [], () => {}, new Date(), /a/],
    ],
    [
      'isPlainObject',
      isPlainObject,
      [{}, { a: 1 }, Object.create(null)],
      [new TestClass(), [], () => {}, new Date(), /a/, null, undefined],
    ],
    [
      'isIntegerKey',
      isIntegerKey,
      ['0', '1', '42'],
      ['-1', '01', '1.5', 'NaN', '', 0, null, undefined],
    ],
  ])('%s classifies values accurately', (_name, guard, truthy, falsy) => {
    for (const v of truthy) expect(guard(v)).toBe(true);
    for (const v of falsy) expect(guard(v)).toBe(false);
  });
});

describe('logger helpers', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let infoSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    infoSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('prefixes warn, info, and error messages and forwards extra arguments', () => {
    warn('Test warning');
    warn('Warning with args', { foo: 'bar' });
    expect(warnSpy).toHaveBeenNthCalledWith(1, '[Essor warn]: Test warning');
    expect(warnSpy).toHaveBeenNthCalledWith(2, '[Essor warn]: Warning with args', { foo: 'bar' });

    info('Test info');
    info('Info with args', { foo: 'bar' });
    expect(infoSpy).toHaveBeenNthCalledWith(1, '[Essor info]: Test info');
    expect(infoSpy).toHaveBeenNthCalledWith(2, '[Essor info]: Info with args', { foo: 'bar' });

    const err = new Error('boom');
    error('Test error');
    error('Error with args', err);
    expect(errorSpy).toHaveBeenNthCalledWith(1, '[Essor error]: Test error');
    expect(errorSpy).toHaveBeenNthCalledWith(2, '[Essor error]: Error with args', err);
  });
});

describe('string helpers and bind modifiers', () => {
  it('converts strings with kebabCase', () => {
    const cases: Array<[string, string]> = [
      ['camelCaseString', 'camel-case-string'],
      ['backgroundColor', 'background-color'],
      ['WebkitTransform', 'webkit-transform'],
      ['kebab-case-string', 'kebab-case-string'],
      ['', ''],
      ['a', 'a'],
      ['A', 'a'],
      ['RGB', 'r-g-b'],
      ['BGColor', 'b-g-color'],
      ['FOOBar', 'f-o-o-bar'],
      ['fooBAR', 'foo-b-a-r'],
      ['éFoo', 'éfoo'],
      ['foo-Bar', 'foo-bar'],
      ['--Foo', '--foo'],
    ];
    for (const [input, expected] of cases) {
      expect(kebabCase(input)).toBe(expected);
    }
  });

  it('converts strings with camelCase', () => {
    const cases: Array<[string, string]> = [
      ['kebab-case-string', 'kebabCaseString'],
      ['background-color', 'backgroundColor'],
      ['-webkit-transform', 'webkitTransform'],
      ['camelCaseString', 'camelCaseString'],
      ['', ''],
      ['a', 'a'],
      ['-a', 'a'],
      ['--foo-bar', 'fooBar'],
      ['foo---bar', 'fooBar'],
      ['foo_bar-baz', 'fooBarBaz'],
      ['__foo__bar__', 'fooBar'],
      ['foo_-_bar', 'fooBar'],
      ['foo-ä', 'foo-ä'],
      ['foo-ß', 'foo-ß'],
      ['-', ''],
    ];
    for (const [input, expected] of cases) {
      expect(camelCase(input)).toBe(expected);
    }
  });

  it('converts strings with capitalize', () => {
    const cases: Array<[string, string]> = [
      ['hello', 'Hello'],
      ['helloWorld', 'HelloWorld'],
      ['', ''],
      ['a', 'A'],
      ['Hello', 'Hello'],
      ['123abc', '123abc'],
      ['!hello', '!hello'],
      [' hello', ' hello'],
      ['FOO', 'FOO'],
    ];
    for (const [input, expected] of cases) {
      expect(capitalize(input)).toBe(expected);
    }
  });

  it('checks startsWith/endsWith and rejects non-string runtime inputs', () => {
    expect(startsWith('essor', 'es')).toBe(true);
    expect(startsWith('essor', 'ss')).toBe(false);
    expect(startsWith('essor', '')).toBe(true);
    expect(startsWith(3 as unknown as string, '3')).toBe(false);
    expect(endsWith('essor', 'or')).toBe(true);
    expect(endsWith('essor', 'ess')).toBe(false);
    expect(endsWith('essor', '')).toBe(true);
    expect(endsWith(null as unknown as string, '')).toBe(false);
  });

  it('applies trim and numeric modifiers without coercing blanks or invalid numbers', () => {
    expect(applyBindModifiers('  hello  ', true, false)).toBe('hello');
    expect(applyBindModifiers(' 42 ', false, true)).toBe(42);
    expect(applyBindModifiers(' 42 ', true, true)).toBe(42);
    expect(applyBindModifiers('   ', false, true)).toBe('   ');
    expect(applyBindModifiers('   ', true, true)).toBe('');
    expect(applyBindModifiers(' word ', false, true)).toBe(' word ');
    expect(applyBindModifiers(42, true, true)).toBe(42);
    expect(applyBindModifiers(null, true, true)).toBeNull();
  });
});
