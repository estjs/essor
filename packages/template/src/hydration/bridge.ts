import type { AnyNode } from '../constants';

/**
 * Operations registered on `hydrationBridge.active` between `beginHydration()`
 * and `endHydration()`.
 */
export interface HydrationOps {
  // Component fallthrough attribute adoption (`component.ts`)
  adoptAttr(el: Element, key: string, next: unknown): void;
  adoptClass(el: Element, next: unknown, isSVG?: boolean): void;
  adoptStyle(el: HTMLElement, next: unknown): void;

  // Dynamic child range claiming & node adoption (`insert.ts`, `dom.ts`, `text.ts`)
  hydrateChildren(parent: Node, input: AnyNode, before?: Node, initial?: Node[]): Node[];
  claimHydrationNode(node: Node): Node;
  isHydrationNodeClaimed(node: Node): boolean;
  isNodeHydrated(node: Node): boolean;

  // Portal SSR anchor & target block claiming (`components/Portal.ts`)
  consumeTeleportAnchor(): Comment | null;
  consumeTeleportBlock(target: Element): { start: Comment; end: Comment; nodes: Node[] } | null;
}

/** Active hydration operations table (`null` during normal CSR rendering). */
export const hydrationBridge: { active: HydrationOps | null } = { active: null };

export function claimHydrationNode(node: Node): Node {
  return hydrationBridge.active?.claimHydrationNode(node) ?? node;
}
