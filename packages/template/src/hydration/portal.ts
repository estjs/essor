import { warn } from '@estjs/shared';
import { TELEPORT_ANCHOR_DATA, TELEPORT_END_DATA, TELEPORT_START_DATA } from '../constants';
import { hydrationState, indexHydrationElements, isHydrating } from './state';

/** Claims the next `<!--teleport-anchor-->` comment inside the hydrated root. */
export function consumeTeleportAnchor(): Comment | null {
  scanCallsiteTeleportAnchors();
  return hydrationState.teleportCallsiteAnchors.shift() ?? null;
}

/**
 * Claims the next `<!--teleport-start-->...<!--teleport-end-->` block among
 * `target`'s direct children and indexes its `[data-hk]` elements.
 */
export function consumeTeleportBlock(
  target: Element,
): { start: Comment; end: Comment; nodes: Node[] } | null {
  if (!isHydrating()) return null;
  const start = getTargetTeleportStarts(target).shift();
  if (!start) return null;

  const nodes: Node[] = [];
  let cursor: Node | null = start.nextSibling;
  while (cursor) {
    if (cursor.nodeType === Node.COMMENT_NODE && (cursor as Comment).data === TELEPORT_END_DATA) {
      for (const node of nodes) {
        if (node instanceof Element) indexHydrationElements(node);
      }
      return { start, end: cursor as Comment, nodes };
    }
    nodes.push(cursor);
    cursor = cursor.nextSibling;
  }

  if (__DEV__) {
    warn('[Portal] hydration: orphaned <!--teleport-start--> without matching <!--teleport-end-->');
  }
  return null;
}

function scanCallsiteTeleportAnchors(): void {
  if (!isHydrating() || hydrationState.teleportAnchorsScanned || !hydrationState.root) return;
  hydrationState.teleportAnchorsScanned = true;
  const walker = document.createNodeIterator(hydrationState.root, NodeFilter.SHOW_COMMENT);
  let node: Comment | null;
  while ((node = walker.nextNode() as Comment | null)) {
    if (node.data === TELEPORT_ANCHOR_DATA) hydrationState.teleportCallsiteAnchors.push(node);
  }
}

function getTargetTeleportStarts(target: Element): Comment[] {
  let bucket = hydrationState.teleportTargetStarts.get(target);
  if (bucket) return bucket;
  bucket = [];
  let cursor = target.firstChild;
  while (cursor) {
    if (cursor.nodeType === Node.COMMENT_NODE && (cursor as Comment).data === TELEPORT_START_DATA) {
      bucket.push(cursor as Comment);
    }
    cursor = cursor.nextSibling;
  }
  hydrationState.teleportTargetStarts.set(target, bucket);
  return bucket;
}
