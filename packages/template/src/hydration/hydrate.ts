import { isBrowser, isString, warn } from '@estjs/shared';
import { createComponent } from '../component';
import { template } from '../dom';
import { insert } from '../insert';
import {
  createScope,
  disposeScope,
  getHydrationKey,
  holdMounts,
  releaseMounts,
  resetHydrationKey,
  runWithScope,
} from '../scope';
import { type HydrationOps, hydrationBridge } from './bridge';
import {
  hydrationState,
  indexHydrationElements,
  isHydrating,
  isNodeHydrated,
  markNodeHydrated,
  resetHydrationState,
} from './state';
import { adoptAttr, adoptClass, adoptStyle } from './attrs';
import { claimHydrationNode, hydrateChildren, isHydrationNodeClaimed } from './cursor';
import { consumeTeleportAnchor, consumeTeleportBlock } from './portal';
import type { AnyNode, AppInstance, ComponentFn, ComponentProps } from '../constants';

const hydrationOps: HydrationOps = {
  adoptAttr,
  adoptClass,
  adoptStyle,
  hydrateChildren,
  claimHydrationNode,
  isHydrationNodeClaimed,
  isNodeHydrated,
  consumeTeleportAnchor,
  consumeTeleportBlock,
};

export function beginHydration(root: Element): void {
  hydrationBridge.active = hydrationOps;
  resetHydrationKey();
  resetHydrationState(root);
  indexHydrationElements(root);
}

export function endHydration(): void {
  hydrationBridge.active = null;
  resetHydrationState(null);
}

/**
 * Hydrates an SSR-rendered `component` into `target`, reusing existing DOM
 * nodes and attaching reactive effects and event listeners.
 *
 * Sets a private `__essorHydrated` flag on `container` so late streaming `$df`
 * chunks skip clobbering hydrated roots.
 */
export function hydrate<P extends ComponentProps = {}>(
  component: ComponentFn<P>,
  target: string | Element,
): AppInstance | undefined {
  const container = isString(target) ? document.querySelector(target) : (target as Element);
  if (!container) {
    if (__DEV__) warn(`[essor] hydrate: target element not found: ${target}`);
    return;
  }

  (container as Element & { __essorHydrated?: boolean }).__essorHydrated = true;
  beginHydration(container);
  const scope = createScope();
  holdMounts(scope);
  let rootNode: AnyNode;
  try {
    runWithScope(scope, () => {
      rootNode = createComponent(component);
      insert(container, rootNode);
    });
  } catch (error) {
    disposeScope(scope);
    delete (container as Element & { __essorHydrated?: boolean }).__essorHydrated;
    throw error;
  } finally {
    endHydration();
  }

  releaseMounts(scope);

  return {
    root: rootNode,
    unmount: () => {
      disposeScope(scope);
      container.textContent = '';
      delete (container as Element & { __essorHydrated?: boolean }).__essorHydrated;
    },
  };
}

/**
 * Hydrate-mode counterpart of `template(html, isSVG)`.
 */
export function getRenderedElement(html: string, isSVG = false): () => Element {
  if (!isBrowser()) {
    return () => {
      throw new Error('[essor] getRenderedElement called in non-browser environment');
    };
  }
  let csrFactory: (() => Element) | null = null;
  let rootTag: string | null | undefined;

  return (): Element => {
    if (!isHydrating()) {
      return (csrFactory ??= template(html, isSVG) as () => Element)();
    }

    const key = getHydrationKey();
    const node = hydrationState.ssrElements.get(key);
    if (node) {
      if (rootTag === undefined) rootTag = extractRootTagName(html);
      if (rootTag === null || node.tagName.toUpperCase() === rootTag) {
        hydrationState.ssrElements.delete(key);
        markNodeHydrated(node);
        return node;
      }
      if (__DEV__) {
        warn(
          `[essor] hydration mismatch: SSR element for key "${key}" is <${node.tagName.toLowerCase()}>, ` +
            `template expects <${rootTag.toLowerCase()}> — falling back to client render`,
        );
      }
      hydrationState.ssrElements.delete(key);
      node.remove();
    } else if (__DEV__) {
      warn(`[essor] hydration mismatch: no SSR element for key "${key}"`);
    }

    const fallback = (csrFactory ??= template(html, isSVG) as () => Element)();
    hydrationState.csrFallbackNodes.add(fallback);
    return fallback;
  };
}

function extractRootTagName(html: string): string | null {
  const match = /^\s*<([a-z][\w-]*)/i.exec(html);
  return match ? match[1].toUpperCase() : null;
}
