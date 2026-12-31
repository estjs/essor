/**
 * Event listener helpers (`addEvent`, `addEventListener`) and document-level
 * event delegation (`delegateEvents`, `clearDelegatedEvents`).
 */

import { isFunction, isString } from '@estjs/shared';
import { getActiveScope, onCleanup } from './scope';

export interface EventOptions extends AddEventListenerOptions {
  /** Optional CSS selector for delegated event matching on descendants. */
  delegate?: string;
}

export type EventCleanup = () => void;

/**
 * Attaches an event listener to `el` and returns a disposer function.
 * Does not register with an active scope; use `addEventListener()` for
 * scope-owned listeners.
 */
export function addEvent(
  el: Element,
  event: string,
  handler: EventListener,
  options?: EventOptions,
): EventCleanup {
  if (!options?.delegate) {
    el.addEventListener(event, handler, options);
    return () => el.removeEventListener(event, handler, options);
  }
  const selector = options.delegate;
  const wrappedHandler = (e: Event) => {
    const target = e.target;
    if (target instanceof Element && target.closest(selector)) handler.call(el, e);
  };
  const { delegate: _, ...nativeOptions } = options;
  el.addEventListener(event, wrappedHandler, nativeOptions);
  return () => el.removeEventListener(event, wrappedHandler, nativeOptions);
}

function eventHandler(e: Event): void {
  const key = e.type;
  const slot = `_$${key}`;
  const dataSlot = `_$${key}Data`;
  const legacyDataSlot = `${key}Data`;
  const oriTarget = e.target;
  const oriCurrentTarget = e.currentTarget;
  const prevTargetDesc = Object.getOwnPropertyDescriptor(e, 'target');
  let node: any = oriTarget;
  let currentTargetDefined = false;
  let prevCurrentTargetDesc: PropertyDescriptor | undefined;
  let targetRetargeted = false;

  const setTarget = (value: EventTarget): void => {
    Object.defineProperty(e, 'target', { configurable: true, value });
    targetRetargeted = true;
  };

  const ensureCurrentTarget = (): void => {
    if (currentTargetDefined) return;
    currentTargetDefined = true;
    prevCurrentTargetDesc = Object.getOwnPropertyDescriptor(e, 'currentTarget');
    Object.defineProperty(e, 'currentTarget', {
      configurable: true,
      get() {
        return node || document;
      },
    });
  };

  /** Invokes a delegated handler on `current` and retargets across shadow hosts. Returns true to stop. */
  const dispatchAt = (current: any): boolean => {
    node = current;
    const handler = current[slot];
    if (handler && isFunction(handler) && !current.disabled) {
      ensureCurrentTarget();
      const data = current[dataSlot] !== undefined ? current[dataSlot] : current[legacyDataSlot];
      if (data !== undefined) handler.call(current, data, e);
      else handler.call(current, e);
      if (e.cancelBubble) return true;
    }
    if (
      current.host &&
      !isString(current.host) &&
      !current.host._$host &&
      isFunction(current.contains) &&
      current.contains(e.target)
    ) {
      setTarget(current.host);
    }
    return false;
  };

  try {
    const path = e.composedPath?.();
    if (path && path.length > 0) {
      if (path[0] && path[0] !== oriTarget) setTarget(path[0]);
      for (const rawEntry of path) {
        const entry = rawEntry as any;
        if (entry === oriCurrentTarget || entry === globalThis) break;
        if (dispatchAt(entry)) break;
        if (entry._$host) {
          let host = entry._$host;
          while (host && host !== oriCurrentTarget) {
            if (dispatchAt(host)) break;
            host = host._$host || host.parentNode || host.host;
          }
          break;
        }
      }
    } else {
      while (node && node !== oriCurrentTarget) {
        if (dispatchAt(node)) break;
        node = node._$host || node.parentNode || node.host;
      }
    }
  } finally {
    if (targetRetargeted) {
      if (prevTargetDesc) Object.defineProperty(e, 'target', prevTargetDesc);
      else delete (e as any).target;
    }
    if (currentTargetDefined) {
      if (prevCurrentTargetDesc) Object.defineProperty(e, 'currentTarget', prevCurrentTargetDesc);
      else delete (e as any).currentTarget;
    }
  }
}

const $EVENTS = Symbol('_$EVENTS');

/** Registers document-level delegated listeners for the given event names (idempotent per document). */
export function delegateEvents(
  eventNames: string[],
  document: Document = globalThis.document,
): void {
  if (!document) return;
  const docWithEvents = document as Document & { [$EVENTS]?: Set<string> };
  const eventSet = (docWithEvents[$EVENTS] ??= new Set<string>());
  for (const name of eventNames) {
    if (!eventSet.has(name)) {
      eventSet.add(name);
      document.addEventListener(name, eventHandler);
    }
  }
}

/** Removes all delegated listeners registered on `document` via `delegateEvents()`. */
export function clearDelegatedEvents(document: Document = globalThis.document): void {
  if (!document) return;
  const docWithEvents = document as Document & { [$EVENTS]?: Set<string> };
  const eventSet = docWithEvents[$EVENTS];
  if (eventSet) {
    for (const name of eventSet.keys()) {
      document.removeEventListener(name, eventHandler);
    }
    delete docWithEvents[$EVENTS];
  }
}

/**
 * Scope-aware event listener helper. Automatically removes the listener when
 * the active `Scope` is disposed, and also returns an idempotent manual disposer.
 */
export function addEventListener(
  element: Element,
  event: string,
  handler: EventListener,
  options?: AddEventListenerOptions,
): () => void {
  const cleanup = addEvent(element, event, handler, options);
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    cleanup();
  };
  if (getActiveScope()) onCleanup(dispose);
  return dispose;
}
