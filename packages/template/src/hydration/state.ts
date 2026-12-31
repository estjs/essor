import { hydrationBridge } from './bridge';

export interface HydrationState {
  root: Element | null;
  ssrElements: Map<string, Element>;
  hydratedNodes: WeakSet<Node>;
  csrFallbackNodes: WeakSet<Node>;
  teleportAnchorsScanned: boolean;
  teleportCallsiteAnchors: Comment[];
  teleportTargetStarts: Map<Element, Comment[]>;
}

/** Transient state populated by `beginHydration()` and cleared by `endHydration()`. */
export const hydrationState: HydrationState = {
  root: null,
  ssrElements: new Map(),
  hydratedNodes: new WeakSet(),
  csrFallbackNodes: new WeakSet(),
  teleportAnchorsScanned: false,
  teleportCallsiteAnchors: [],
  teleportTargetStarts: new Map(),
};

export function isHydrating(): boolean {
  return hydrationBridge.active !== null;
}

export function resetHydrationState(root: Element | null): void {
  hydrationState.root = root;
  hydrationState.ssrElements.clear();
  hydrationState.teleportAnchorsScanned = false;
  hydrationState.teleportCallsiteAnchors.length = 0;
  hydrationState.teleportTargetStarts.clear();
}

/**
 * Indexes `[data-hk]` elements within `root` (including `root` itself) into
 * `hydrationState.ssrElements`, preserving the first element for duplicate keys.
 */
export function indexHydrationElements(root: Element): void {
  const rootKey = (root as HTMLElement).dataset?.hk;
  if (rootKey != null && !hydrationState.ssrElements.has(rootKey)) {
    hydrationState.ssrElements.set(rootKey, root);
  }

  const nodes = root.querySelectorAll('[data-hk]');
  for (const node of nodes) {
    const key = (node as HTMLElement).dataset.hk;
    if (key != null && !hydrationState.ssrElements.has(key)) {
      hydrationState.ssrElements.set(key, node);
    }
  }
}

export function markNodeHydrated(node: Node): void {
  hydrationState.hydratedNodes.add(node);
}

export function isNodeHydrated(node: Node): boolean {
  let cursor: Node | null = node;
  while (cursor) {
    if (hydrationState.hydratedNodes.has(cursor)) return true;
    cursor = cursor.parentNode;
  }
  return false;
}

export function isFallbackNode(node: Node): boolean {
  let cursor: Node | null = node;
  while (cursor) {
    if (hydrationState.csrFallbackNodes.has(cursor)) return true;
    cursor = cursor.parentNode;
  }
  return false;
}
