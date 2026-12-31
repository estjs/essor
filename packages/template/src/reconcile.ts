/**
 * Mount and reconcile pure DOM child arrays.
 * A failed new range removes nodes already inserted by that mount.
 */
import { insertNode, removeNode } from './dom';

function resolveInsertAnchor(parent: Node, candidate?: Node | null): Node | null {
  return candidate && candidate.parentNode === parent ? candidate : null;
}

function findAnchorFrom(
  parent: Node,
  nodes: Node[],
  fromIndex: number,
  fallback?: Node | null,
): Node | null {
  for (let i = fromIndex; i < nodes.length; i++) {
    const resolved = resolveInsertAnchor(parent, nodes[i]);
    if (resolved) return resolved;
  }
  return resolveInsertAnchor(parent, fallback);
}

/** Mount a new range, appending if its anchor has already left the parent. */
export function mountNodes(parent: Node, nodes: Node[], before?: Node | null): Node[] {
  const anchor = resolveInsertAnchor(parent, before);
  let mounted = 0;
  try {
    for (; mounted < nodes.length; mounted++) insertNode(parent, nodes[mounted], anchor);
  } catch (error) {
    // The caller only takes ownership after a successful mount. Leave unvisited siblings alone.
    while (mounted > 0) removeNode(nodes[--mounted]);
    throw error;
  }
  return nodes;
}

function removeFromParent(parent: Node, node: Node): void {
  if (node.parentNode === parent) removeNode(node);
}

/**
 * Reconcile two DOM node arrays by reusing and moving existing nodes.
 * Uses `parent.textContent = ''` when clearing the sole children of `parent`.
 */
export function reconcileArrays(
  parent: Node,
  oldNodes: Node[],
  newNodes: Node[],
  anchor?: Node | null,
): Node[] {
  const oldLength = oldNodes.length;
  const newLength = newNodes.length;

  if (oldLength === 0) return mountNodes(parent, newNodes, anchor);

  if (newLength === 0) {
    if (
      oldNodes[0].parentNode === parent &&
      oldNodes[0].previousSibling === null &&
      oldNodes[oldLength - 1].nextSibling === null
    ) {
      parent.textContent = '';
    } else {
      for (let i = 0; i < oldLength; i++) {
        removeFromParent(parent, oldNodes[i]);
      }
    }
    return [];
  }

  const fallbackAnchor = resolveInsertAnchor(parent, anchor);
  let start = 0;
  let oldEnd = oldLength - 1;
  let newEnd = newLength - 1;

  while (start <= oldEnd && start <= newEnd) {
    if (oldNodes[start] === newNodes[start]) {
      start++;
    } else {
      break;
    }
  }

  while (oldEnd >= start && newEnd >= start) {
    if (oldNodes[oldEnd] === newNodes[newEnd]) {
      oldEnd--;
      newEnd--;
    } else {
      break;
    }
  }

  if (start > oldEnd) {
    if (start <= newEnd) {
      const nextNode = findAnchorFrom(parent, newNodes, newEnd + 1, fallbackAnchor);
      for (let i = start; i <= newEnd; i++) {
        insertNode(parent, newNodes[i], nextNode);
      }
    }
  } else if (start > newEnd) {
    for (let i = start; i <= oldEnd; i++) {
      removeFromParent(parent, oldNodes[i]);
    }
  } else {
    reconcileUnknownSequence(parent, oldNodes, newNodes, start, oldEnd, newEnd, fallbackAnchor);
  }

  return newNodes;
}

function reconcileUnknownSequence(
  parent: Node,
  oldNodes: Node[],
  newNodes: Node[],
  start: number,
  oldEnd: number,
  newEnd: number,
  anchor?: Node | null,
): void {
  const newLength = newEnd - start + 1;
  const keyToNewIndexMap = new Map<Node, number>();
  for (let i = start; i <= newEnd; i++) {
    if (!keyToNewIndexMap.has(newNodes[i])) keyToNewIndexMap.set(newNodes[i], i);
  }

  const newIndexToOldIndexMap = new Int32Array(newLength);

  let patched = 0;
  let moved = false;
  let maxNewIndexSoFar = 0;

  for (let i = start; i <= oldEnd; i++) {
    const oldNode = oldNodes[i];

    if (patched >= newLength) {
      removeFromParent(parent, oldNode);
      continue;
    }

    const newIndex = keyToNewIndexMap.get(oldNode);

    if (newIndex === undefined) {
      removeFromParent(parent, oldNode);
    } else {
      newIndexToOldIndexMap[newIndex - start] = i + 1;

      if (newIndex >= maxNewIndexSoFar) {
        maxNewIndexSoFar = newIndex;
      } else {
        moved = true;
      }
      patched++;
    }
  }

  const increasingNewIndexSequence = moved ? getSequence(newIndexToOldIndexMap) : [];
  let j = increasingNewIndexSequence.length - 1;
  let anchorNode = findAnchorFrom(parent, newNodes, newEnd + 1, anchor);

  for (let i = newLength - 1; i >= 0; i--) {
    const nextIndex = start + i;
    const nextNode = newNodes[nextIndex];

    if (newIndexToOldIndexMap[i] === 0) {
      insertNode(parent, nextNode, anchorNode);
    } else if (moved) {
      if (j < 0 || i !== increasingNewIndexSequence[j]) {
        insertNode(parent, nextNode, anchorNode);
      } else {
        j--;
      }
    }
    const resolved = resolveInsertAnchor(parent, nextNode);
    if (resolved) anchorNode = resolved;
  }
}

/**
 * Compute the Longest Increasing Subsequence using patience sorting.
 * O(n log n) time, O(n) space.
 */
export function getSequence(arr: Int32Array): number[] {
  const len = arr.length;
  const p = new Int32Array(len);
  const result: number[] = [];
  let i: number;
  let j: number;
  let u: number;
  let v: number;
  let c: number;

  for (i = 0; i < len; i++) {
    const arrI = arr[i];
    if (arrI === 0) continue;
    if (result.length === 0) {
      result.push(i);
      continue;
    }
    j = result[result.length - 1];
    if (arr[j] < arrI) {
      p[i] = j;
      result.push(i);
      continue;
    }
    u = 0;
    v = result.length - 1;
    while (u < v) {
      c = (u + v) >> 1;
      if (arr[result[c]] < arrI) u = c + 1;
      else v = c;
    }
    if (arrI < arr[result[u]]) {
      if (u > 0) p[i] = result[u - 1];
      result[u] = i;
    }
  }

  u = result.length;
  if (u === 0) return result;
  v = result[u - 1];
  while (u-- > 0) {
    result[u] = v;
    v = p[v];
  }
  return result;
}
