/**
 * Core JavaScript utilities, type guards, lookup maps, and dev-only logging
 * helpers shared across `@estjs/signals`, `@estjs/template`, and `babel-plugin-essor`.
 */

export const _toString = Object.prototype.toString;
const hasOwnProperty = Object.prototype.hasOwnProperty;

export const extend = Object.assign;

export const hasOwn = (val: object, key: PropertyKey): key is keyof typeof val =>
  hasOwnProperty.call(val, key);

export const hasChanged = (value: unknown, oldValue: unknown): boolean =>
  !Object.is(value, oldValue);

export const noop = Function.prototype as () => void;

export function coerceArray<T>(data: T | T[]): T[] {
  return Array.isArray(data) ? data : [data];
}

export function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

const MAX_STRING_FUNCTION_CACHE_SIZE = 1000;

/**
 * Memoizes a string transform up to 1,000 entries to prevent unbounded growth
 * on request-derived SSR inputs.
 */
export const cacheStringFunction = <T extends (str: string) => string>(fn: T): T => {
  const cache: Record<string, string> = Object.create(null);
  let cacheSize = 0;

  return ((str: string) => {
    const hit = cache[str];
    if (hit !== undefined) return hit;

    const result = fn(str);
    if (cacheSize < MAX_STRING_FUNCTION_CACHE_SIZE) {
      cache[str] = result;
      cacheSize++;
    }
    return result;
  }) as T;
};

export const EMPTY_OBJ: { readonly [key: string]: unknown } = /* @__PURE__ */ Object.freeze({});
export const EMPTY_ARR: readonly never[] = /* @__PURE__ */ Object.freeze([]);

export function def(obj: object, key: string | symbol, value: any, writable = false): void {
  Object.defineProperty(obj, key, {
    configurable: true,
    enumerable: false,
    writable,
    value,
  });
}

export function toRawType(value: unknown): string {
  return _toString.call(value).slice(8, -1);
}

/**
 * Compiles a comma-separated keyword list into an O(1) null-prototype lookup
 * predicate. Marked `NO_SIDE_EFFECTS` so unused maps tree-shake cleanly.
 */
/*@__NO_SIDE_EFFECTS__*/
export function makeMap(str: string): (key: string) => boolean {
  const map: Record<string, 1> = Object.create(null);
  for (const key of str.split(',')) {
    map[key] = 1;
  }
  return (val) => val in map;
}

// Type guards
export const isObject = (val: unknown): val is Record<any, unknown> =>
  val !== null && typeof val === 'object';

export function isPromise<T = unknown>(val: unknown): val is Promise<T> {
  return !!val && typeof (val as any).then === 'function';
}

export const isArray = Array.isArray;

export function isString(val: unknown): val is string {
  return typeof val === 'string';
}

export function isNumber(val: unknown): val is number {
  return typeof val === 'number';
}

export function isSymbol(val: unknown): val is symbol {
  return typeof val === 'symbol';
}

export function isSet(val: unknown): val is Set<unknown> {
  return _toString.call(val) === '[object Set]';
}

export function isMap(val: unknown): val is Map<unknown, unknown> {
  return _toString.call(val) === '[object Map]';
}

export function isNil(val: unknown): val is null | undefined {
  return val === null || val === undefined;
}

export function isNull(val: unknown): val is null {
  return val === null;
}

export function isUndefined(val: unknown): val is undefined {
  return typeof val === 'undefined';
}

export function isBoolean(val: unknown): val is boolean {
  return typeof val === 'boolean';
}

export function isBigint(val: unknown): val is bigint {
  return typeof val === 'bigint';
}

export const isFunction = (val: unknown): val is Function => typeof val === 'function';

export const isPrimitive = (
  val: unknown,
): val is string | number | boolean | bigint | symbol | null | undefined =>
  val === null || (typeof val !== 'object' && typeof val !== 'function');

export const isPlainObject = (val: unknown): val is object => {
  if (_toString.call(val) !== '[object Object]') return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
};

export function isIntegerKey(key: unknown): boolean {
  return isString(key) && key !== 'NaN' && key[0] !== '-' && `${Number.parseInt(key, 10)}` === key;
}

// Logging helpers
export function warn(msg: string, ...args: unknown[]): void {
  console.warn(`[Essor warn]: ${msg}`, ...args);
}

export function info(msg: string, ...args: unknown[]): void {
  // eslint-disable-next-line no-console
  console.info(`[Essor info]: ${msg}`, ...args);
}

export function error(msg: string, ...args: unknown[]): void {
  console.error(`[Essor error]: ${msg}`, ...args);
}

// String helpers
const hyphenateRE = /\B([A-Z])/g;
export const kebabCase: (str: string) => string = /* @__PURE__ */ cacheStringFunction(
  (str: string) => str.replaceAll(hyphenateRE, '-$1').toLowerCase(),
);

const camelizeRE = /[_-](\w)/g;
export const camelCase: (str: string) => string = /* @__PURE__ */ cacheStringFunction(
  (str: string): string => {
    str = str.replaceAll(/^[_-]+|[_-]+$/g, '');
    str = str.replaceAll(/[_-]+/g, '-');
    return str.replaceAll(camelizeRE, (_, c) => c.toUpperCase());
  },
);

export const capitalize: <T extends string>(str: T) => Capitalize<T> =
  /* @__PURE__ */ cacheStringFunction(
    <T extends string>(str: T) => (str.charAt(0).toUpperCase() + str.slice(1)) as Capitalize<T>,
  );

export function startsWith(str: string, searchString: string): boolean {
  return isString(str) && str.startsWith(searchString);
}

export function endsWith(str: string, searchString: string): boolean {
  return isString(str) && str.endsWith(searchString);
}

/**
 * Apply trim / number modifiers to a raw DOM value. No-op for non-strings.
 * Blank / whitespace-only and NaN inputs keep their string value.
 */
export function applyBindModifiers(v: unknown, trim: boolean, toNum: boolean): unknown {
  if (!isString(v)) return v;
  const s = trim ? v.trim() : v;
  if (toNum) {
    const probe = trim ? s : s.trim();
    if (probe !== '') {
      const n = Number(probe);
      if (!Number.isNaN(n)) return n;
    }
  }
  return s;
}

/**
 * Returns a reactive rest-props view omitting `omitted` keys without eagerly
 * reading getters on `source`.
 */
export function omitProps<T extends Record<PropertyKey, any>>(
  source: T,
  omitted: readonly PropertyKey[],
): Record<PropertyKey, any> {
  if (source == null || typeof source !== 'object') return {};
  const excluded = new Set<PropertyKey>(omitted);
  return new Proxy(source, {
    get(target, key, receiver) {
      if (excluded.has(key)) return undefined;
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      if (excluded.has(key)) return false;
      return Reflect.has(target, key);
    },
    ownKeys(target) {
      return Reflect.ownKeys(target).filter((key) => !excluded.has(key));
    },
    getOwnPropertyDescriptor(target, key) {
      if (excluded.has(key)) return undefined;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
}
