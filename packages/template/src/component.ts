/**
 * Classless one-shot component factory (`createComponent`) and pragmatic
 * Vue-style single-root fallthrough attribute/ref forwarding.
 */

import { type Signal, effect, isSignal, untrack } from '@estjs/signals';
import {
  formatCssPropName,
  hasFallthroughCandidate,
  isFallthroughAttr,
  isFunction,
  isString,
  normalizeStyle,
  parseStyleString,
} from '@estjs/shared';
import { type AnyNode, type ComponentFn, type ComponentProps, REF_KEY, SVG_NAMESPACE } from './constants';
import { hydrationBridge } from './hydration/bridge';
import { patchAttr, patchFallthroughClass, setStyle } from './patch';
import {
  createScope,
  disposeScope,
  getActiveScope,
  onCleanup,
  runWithScope,
  triggerMountHooks,
} from './scope';

const EMPTY_PROPS: ComponentProps = Object.freeze({});
const blockedFallthroughRoots = new WeakSet<Element>();

/**
 * Executes `componentFn` once inside its own reactive `Scope` and returns its
 * rendered DOM node(s) or reactive thunk directly without allocating a class wrapper.
 */
export function createComponent<P extends ComponentProps>(
  componentFn: ComponentFn<P>,
  rawProps?: P,
): AnyNode {
  const props = (rawProps ?? EMPTY_PROPS) as P;
  const scope = createScope(getActiveScope());
  const inherit = allowsFallthrough(componentFn);
  const trackFallthrough = inherit && hasFallthroughCandidate(props, true);
  const consumed = trackFallthrough ? new Set<string>() : undefined;
  const trackedProps = consumed ? createTrackingProps(props, consumed) : props;

  let result: AnyNode;
  try {
    result = runWithScope(scope, () => {
      const output = untrack(() => componentFn(trackedProps));
      if (isFunction(output) && output.length > 0) {
        return untrack(() => (output as Function)(trackedProps)) as AnyNode;
      }
      return output;
    });
  } catch (error) {
    disposeScope(scope);
    throw error;
  }

  if (!inherit) {
    const rootEl = resolveSingleRootElement(result);
    if (rootEl) blockedFallthroughRoots.add(rootEl);
  } else if (consumed) {
    const rootEl = resolveSingleRootElement(result);
    if (rootEl && !blockedFallthroughRoots.has(rootEl)) {
      runWithScope(scope, () => applyFallthrough(rootEl, props, consumed, scope));
    }
  }

  if (!scope.mountsHeld) triggerMountHooks(scope);
  return result;
}

function allowsFallthrough(component: ComponentFn<any>): boolean {
  return (component as ComponentFn & { inheritAttrs?: boolean }).inheritAttrs !== false;
}

function isFallthroughProp(key: string): boolean {
  return key === REF_KEY || isFallthroughAttr(key);
}

function createTrackingProps<P extends ComponentProps>(props: P, consumed: Set<string>): P {
  return new Proxy(props, {
    get: (target, key, receiver) => {
      if (isString(key) && isFallthroughProp(key)) consumed.add(key);
      return Reflect.get(target, key, receiver);
    },
  });
}

function resolveSingleRootElement(result: unknown): Element | undefined {
  if (result instanceof Element) return result;
  if (!Array.isArray(result)) return undefined;
  let single: Element | undefined;
  for (const item of result) {
    if (item == null || item === false) continue;
    if (item instanceof Node && item.nodeType === 8 /* COMMENT_NODE */) continue;
    if (!(item instanceof Element) || single !== undefined) return undefined;
    single = item;
  }
  return single;
}

function applyFallthrough(
  root: Element,
  props: ComponentProps,
  consumed: Set<string>,
  layerOwner: object,
): void {
  const staticKeys: string[] = [];
  const dynamicKeys: string[] = [];

  for (const key of Reflect.ownKeys(props)) {
    if (!isString(key) || consumed.has(key)) continue;
    if (key === REF_KEY) {
      const cleanup = bindRootRef(untrack(() => props[key]), root);
      if (cleanup) onCleanup(cleanup);
      continue;
    }
    if (!isFallthroughAttr(key)) continue;
    if (Object.getOwnPropertyDescriptor(props, key)?.get) {
      dynamicKeys.push(key);
    } else {
      staticKeys.push(key);
    }
  }

  const prevAttrs = new Map<string, unknown>();
  const prevStyle = new Map<string, string>();
  const applyKey = (key: string): void => {
    const rawNext = props[key];
    const ops = hydrationBridge.active;
    const hydratingRoot = !!(ops && ops.isNodeHydrated(root));

    if (key === 'class' || key === 'className') {
      if (hydratingRoot) {
        const combined = patchFallthroughClass(root, layerOwner, rawNext, true);
        ops.adoptClass(root, combined, root.namespaceURI === SVG_NAMESPACE);
      } else {
        patchFallthroughClass(root, layerOwner, rawNext, false);
      }
      return;
    }

    if (key === 'style') {
      const htmlRoot = root as HTMLElement;
      const nextMap = toStylePropertyMap(rawNext);
      for (const oldProp of prevStyle.keys()) {
        if (!(oldProp in nextMap)) {
          htmlRoot.style.removeProperty(oldProp);
          prevStyle.delete(oldProp);
        }
      }
      for (const prop in nextMap) {
        const val = nextMap[prop];
        if (prevStyle.get(prop) === val) continue;
        prevStyle.set(prop, val);
        if (!hydratingRoot || htmlRoot.style.getPropertyValue(prop).trim() !== val.trim()) {
          setStyle(htmlRoot.style, prop, val);
        }
      }
      return;
    }

    const prev = prevAttrs.get(key);
    prevAttrs.set(key, rawNext);
    if (hydratingRoot) ops.adoptAttr(root, key, rawNext);
    else patchAttr(root, key, prev, rawNext);
  };

  for (const key of staticKeys) applyKey(key);
  if (dynamicKeys.length > 0) {
    effect(() => {
      for (const key of dynamicKeys) applyKey(key);
    });
  }
}

function toStylePropertyMap(value: unknown): Record<string, string> {
  const normalized = normalizeStyle(value);
  if (!normalized) return {};
  const raw = isString(normalized) ? parseStyleString(normalized) : normalized;
  const out: Record<string, string> = {};
  for (const prop in raw) {
    const val = raw[prop];
    if (val != null && val !== '') out[formatCssPropName(prop)] = String(val);
  }
  return out;
}

function bindRootRef(value: unknown, root: Element): (() => void) | undefined {
  if (isFunction(value)) {
    untrack(() => value(root));
    return () => untrack(() => value(null));
  }
  if (isSignal<Element | null>(value)) {
    const ref = value as Signal<Element | null>;
    const previous = untrack(() => ref.value);
    untrack(() => {
      ref.value = root;
    });
    return () => {
      untrack(() => {
        if (ref.value === root) ref.value = previous;
      });
    };
  }
  return undefined;
}
