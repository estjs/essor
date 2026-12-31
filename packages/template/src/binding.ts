/**
 * Two-way DOM form bindings (`bind:*`). Reads hydration state through
 * `hydrationBridge` in `./hydration/bridge` so CSR bundles tree-shake `hydration/`.
 */

import { applyBindModifiers, isArray, isFunction, warn } from '@estjs/shared';
import { effect } from '@estjs/signals';
import { hydrationBridge } from './hydration/bridge';
import { addEvent } from './events';
import { getActiveScope, onCleanup } from './scope';

export interface BindModifiers {
  trim?: boolean;
  number?: boolean;
  lazy?: boolean;
}

interface Strategy {
  event: string;
  read(el: Element): unknown;
  write(el: Element, v: unknown): void;
  forceChange?: true;
  ime?: true;
  checkboxArray?: true;
}

const IDENTITY = <T>(v: T): T => v;
const NOOP_DISPOSE = (): void => {};
let emptyFiles: FileList | undefined;
const checkboxArraySnapshots = new WeakMap<unknown[], unknown[]>();

function getEmptyFiles(): FileList {
  if (emptyFiles === undefined) {
    emptyFiles =
      typeof DataTransfer !== 'undefined' ? new DataTransfer().files : ([] as unknown as FileList);
  }
  return emptyFiles;
}

function writeValue(el: Element, v: unknown): void {
  const target = el as HTMLInputElement;
  const next = v == null ? '' : String(v);
  if (target.value !== next) target.value = next;
}

const CHECKBOX: Strategy = {
  event: 'change',
  forceChange: true,
  checkboxArray: true,
  read: (el) => (el as HTMLInputElement).checked,
  write(el, v) {
    const e = el as HTMLInputElement;
    const next = isArray(v) ? v.map(String).includes(e.value) : Boolean(v);
    if (e.checked !== next) e.checked = next;
  },
};

const RADIO: Strategy = {
  event: 'change',
  forceChange: true,
  read(el) {
    const e = el as HTMLInputElement;
    return e.checked ? e.value : '';
  },
  write(el, v) {
    const e = el as HTMLInputElement;
    const next = String(v) === e.value;
    if (e.checked !== next) e.checked = next;
  },
};

const FILE: Strategy = {
  event: 'change',
  forceChange: true,
  read: (el) => (el as HTMLInputElement).files,
  write(el, v) {
    if (v != null) return;
    try {
      (el as HTMLInputElement).files = getEmptyFiles();
    } catch {
      /* sandbox / hostile browser */
    }
  },
};

const TEXT_LIKE: Strategy = {
  event: 'input',
  ime: true,
  read: (el) => (el as HTMLInputElement | HTMLTextAreaElement).value,
  write: writeValue,
};

const SELECT: Strategy = {
  event: 'change',
  forceChange: true,
  read(el) {
    const s = el as HTMLSelectElement;
    return s.multiple ? Array.from(s.selectedOptions, (o) => o.value) : s.value;
  },
  write(el, v) {
    const s = el as HTMLSelectElement;
    if (!s.multiple) return writeValue(el, v);
    const selected = new Set((isArray(v) ? v : []).map(String));
    for (let i = 0; i < s.options.length; i++) {
      const opt = s.options[i];
      opt.selected = selected.has(opt.value);
    }
  },
};

const FORBIDDEN_CUSTOM_PROPS = new Set(['innerhtml', 'outerhtml', 'srcdoc']);

function customStrategy(prop: string): Strategy | null {
  const lower = prop.toLowerCase();
  if (FORBIDDEN_CUSTOM_PROPS.has(lower) || lower.startsWith('on')) {
    if (__DEV__) {
      warn(`[bind] property "${prop}" is not bindable (unsafe sink); the binding is a no-op.`);
    }
    return null;
  }
  return {
    event: 'input',
    read: (el) => (el as any)[prop],
    write(el, v) {
      (el as any)[prop] = v;
    },
  };
}

function resolve(node: Element, prop: string): Strategy | null {
  switch (node.nodeName) {
    case 'INPUT':
      if (prop === 'checked') return (node as HTMLInputElement).type === 'radio' ? RADIO : CHECKBOX;
      if (prop === 'files') return FILE;
      if (prop === 'value') return TEXT_LIKE;
      return customStrategy(prop);
    case 'SELECT':
      return SELECT;
    case 'TEXTAREA':
      return TEXT_LIKE;
    default:
      return customStrategy(prop);
  }
}

function isFocused(el: Element): boolean {
  const root = el.getRootNode();
  return (root instanceof Document || root instanceof ShadowRoot) && root.activeElement === el;
}

function shouldAutoCoerceNumber(node: Element, prop: string): boolean {
  if (prop !== 'value' || node.nodeName !== 'INPUT') return false;
  const t = (node as HTMLInputElement).type;
  return t === 'number' || t === 'range';
}

function isDirtyBeforeHydration(node: Element, prop: string): boolean {
  if (isFocused(node)) return true;
  if (node.nodeName === 'INPUT') {
    const input = node as HTMLInputElement;
    if (prop === 'checked') return input.checked !== input.defaultChecked;
    if (prop === 'value') return input.value !== input.defaultValue;
    return false;
  }
  if (node.nodeName === 'TEXTAREA') {
    const area = node as HTMLTextAreaElement;
    return area.value !== area.defaultValue;
  }
  if (node.nodeName === 'SELECT') {
    const opts = (node as HTMLSelectElement).options;
    for (const opt of opts) {
      if (opt.selected !== opt.defaultSelected) return true;
    }
  }
  return false;
}

export function bindElement(
  node: Element | null,
  prop: 'value' | 'checked' | 'files' | string,
  getter: (() => unknown) | unknown,
  setter: (v: unknown) => void,
  modifiers: BindModifiers = {},
): () => void {
  if (!node) return NOOP_DISPOSE;

  const strategy = resolve(node, prop);
  if (!strategy) return NOOP_DISPOSE;
  const { event, read, write, forceChange, ime, checkboxArray } = strategy;
  const trim = modifiers.trim === true;
  const toNum = modifiers.number === true || shouldAutoCoerceNumber(node, prop);
  const lazy = modifiers.lazy === true;
  const shouldCast = (trim || toNum) && prop !== 'files';

  const getModel: () => unknown = isFunction(getter) ? (getter as () => unknown) : () => getter;
  const cast: (v: unknown) => unknown = shouldCast
    ? (v) => applyBindModifiers(v, trim, toNum)
    : IDENTITY;

  const disposers: Array<() => void> = [];

  const computeNext: (raw: unknown) => unknown = checkboxArray
    ? (raw) => {
        const current = getModel();
        if (!isArray(current)) return cast(raw);
        const own = (node as HTMLInputElement).value;
        const source = checkboxArraySnapshots.get(current) ?? current;
        const next = source.filter((item) => String(item) !== own);
        if (raw) next.push(cast(own));
        return next;
      }
    : cast;

  let composing = false;
  const eventName = lazy || forceChange ? 'change' : event;

  const syncToModel = (): void => {
    if (composing) return;
    const raw = read(node);
    if (raw === undefined) return;
    const current = getModel();
    const next = computeNext(raw);
    if (checkboxArray && isArray(current) && isArray(next)) {
      const same =
        current.length === next.length && current.every((item, i) => Object.is(item, next[i]));
      if (same) return;
      setter(next);
      checkboxArraySnapshots.set(current, next);
      return;
    }
    if (!Object.is(current, next)) setter(next);
  };

  disposers.push(addEvent(node, eventName, syncToModel));
  if (!lazy && shouldCast && eventName !== 'change') {
    disposers.push(addEvent(node, 'change', () => write(node, cast(read(node)))));
  }
  if (ime) {
    disposers.push(
      addEvent(node, 'compositionstart', () => {
        composing = true;
      }),
    );
    disposers.push(
      addEvent(node, 'compositionend', () => {
        composing = false;
        if (!lazy) syncToModel();
      }),
    );
  }

  let hydrationFirstRun = hydrationBridge.active?.isNodeHydrated(node);
  const runner = effect(() => {
    const value = getModel();
    if (checkboxArray && isArray(value)) {
      checkboxArraySnapshots.set(value, value.slice());
    }
    if (hydrationFirstRun) {
      hydrationFirstRun = false;
      if (isDirtyBeforeHydration(node, prop)) syncToModel();
      return;
    }
    if (ime && composing) return;
    if (ime && !lazy && isFocused(node) && Object.is(cast(read(node)), value)) return;
    write(node, value);
  });

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    runner.effect.stop();
    for (let i = 0; i < disposers.length; i++) disposers[i]();
    disposers.length = 0;
  };

  if (getActiveScope()) onCleanup(dispose);
  return dispose;
}
