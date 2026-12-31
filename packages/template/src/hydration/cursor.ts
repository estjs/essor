/**
 * Solid 1–style single-marker hydration walker (`getNextMarker`) and
 * two-phase unmarked range adoption (`claimUnmarkedNodes`).
 */

import { warn } from '@estjs/shared';
import { flattenNodes } from '../insert';
import { mountNodes } from '../reconcile';
import { hydrationBridge } from './bridge';
import { isHydrating, markNodeHydrated } from './state';
import type { AnyNode } from '../constants';

const STREAM_SUSPENSE_PREFIX = '$!s:';

/**
 * Solid 1 depth-counting marker walker: starting at a `<!--$-->` or
 * `<!--$!s:s0-->` comment, collects sibling nodes until the matching `<!--/-->`.
 */
export function getNextMarker(start: Node): [Comment | null, Node[]] {
  const nodes: Node[] = [];
  let depth = 0;
  let cursor = start.nextSibling;

  while (cursor) {
    if (cursor.nodeType === 8 /* COMMENT_NODE */) {
      const data = (cursor as Comment).data;
      if (data === '$' || data.startsWith(STREAM_SUSPENSE_PREFIX)) {
        depth++;
      } else if (data === '/') {
        if (depth === 0) return [cursor as Comment, nodes];
        depth--;
      }
    }
    nodes.push(cursor);
    cursor = cursor.nextSibling;
  }

  return [null, nodes];
}

export function isHydrationNodeClaimed(): boolean {
  return false;
}

export function claimHydrationNode(node: Node): Node {
  return node;
}

/** Suspends hydration while `fn` runs so fallback remounts never consume sibling keys. */
export function runWithoutHydration<T>(fn: () => T): T {
  const activeOps = hydrationBridge.active;
  if (!activeOps) return fn();
  hydrationBridge.active = null;
  try {
    return fn();
  } finally {
    hydrationBridge.active = activeOps;
  }
}

/**
 * Two-phase backward-scanning claim for unmarked hydration ranges (sole dynamic
 * children, `<Portal>` target blocks, root `hydrate()`, and hand-written `insert()`).
 * Splits merged adjacent text nodes from the tail as needed; returns `null` on mismatch.
 */
export function claimUnmarkedNodes(parent: Node, expected: Node[], before?: Node): Node[] | null {
  if (!isHydrating() || (before && before.parentNode !== parent)) return null;
  if (expected.length === 0) return [];

  type PlanItem =
    | { kind: 'reuse'; node: Node }
    | { kind: 'empty' }
    | { kind: 'split-tail'; source: Text; text: string }
    | { kind: 'split-head'; source: Text; text: string };

  const plan = new Array<PlanItem>(expected.length);
  let cursor: Node | null = before ? before.previousSibling : parent.lastChild;
  let pendingTextNode: Text | null = null;
  let pendingText = '';

  const failClaim = (matchedFrom: number): null => {
    for (let j = matchedFrom; j < expected.length; j++) {
      const step = plan[j];
      if (step?.kind === 'reuse' && step.node.parentNode === parent) {
        (step.node as ChildNode).remove();
      }
    }
    if (__DEV__) {
      warn(
        '[essor] hydration mismatch: SSR nodes did not match client render; replaced with CSR nodes',
      );
    }
    return null;
  };

  for (let i = expected.length - 1; i >= 0; i--) {
    const expectedNode = expected[i];
    const expectedType = expectedNode.nodeType;
    if (expectedType === Node.TEXT_NODE) {
      const expectedText = expectedNode.textContent ?? '';
      if (expectedText === '') {
        if (pendingTextNode) {
          plan[i] = { kind: 'empty' };
        } else if (cursor?.nodeType === Node.TEXT_NODE && (cursor.textContent ?? '') === '') {
          plan[i] = { kind: 'reuse', node: cursor };
          cursor = cursor.previousSibling;
        } else {
          plan[i] = { kind: 'empty' };
        }
        continue;
      }

      const sourceNode =
        pendingTextNode ?? (cursor?.nodeType === Node.TEXT_NODE ? (cursor as Text) : null);
      if (!sourceNode) return failClaim(i + 1);
      const available = pendingTextNode ? pendingText : (sourceNode.textContent ?? '');

      if (available === expectedText) {
        if (pendingTextNode) {
          plan[i] = { kind: 'split-head', source: sourceNode, text: expectedText };
          pendingTextNode = null;
          pendingText = '';
        } else {
          plan[i] = { kind: 'reuse', node: sourceNode };
        }
        cursor = sourceNode.previousSibling;
        continue;
      }

      if (!available.endsWith(expectedText)) return failClaim(i + 1);
      const prefix = available.slice(0, available.length - expectedText.length);
      if (!prefix) return failClaim(i + 1);
      plan[i] = { kind: 'split-tail', source: sourceNode, text: expectedText };
      pendingTextNode = sourceNode;
      pendingText = prefix;
      continue;
    }

    if (pendingTextNode) return failClaim(i + 1);
    if (!cursor || cursor.nodeType !== expectedType) return failClaim(i + 1);
    if (expectedType === Node.ELEMENT_NODE) {
      if ((cursor as Element).tagName !== (expectedNode as Element).tagName) {
        return failClaim(i + 1);
      }
    } else if (
      expectedType === Node.COMMENT_NODE &&
      (cursor as Comment).data !== (expectedNode as Comment).data
    ) {
      return failClaim(i + 1);
    }
    plan[i] = { kind: 'reuse', node: cursor };
    cursor = cursor.previousSibling;
  }

  const claimed = new Array<Node>(expected.length);
  for (let i = expected.length - 1; i >= 0; i--) {
    const step = plan[i];
    const nextAnchor = i + 1 < expected.length ? claimed[i + 1] : (before ?? null);
    if (step.kind === 'reuse') {
      claimed[i] = step.node;
    } else if (step.kind === 'empty') {
      const emptyNode = document.createTextNode('');
      parent.insertBefore(emptyNode, nextAnchor);
      claimed[i] = emptyNode;
    } else if (step.kind === 'split-head') {
      step.source.textContent = step.text;
      claimed[i] = step.source;
    } else {
      const tailNode = document.createTextNode(step.text);
      parent.insertBefore(tailNode, nextAnchor);
      claimed[i] = tailNode;
    }
  }
  if (pendingTextNode) pendingTextNode.textContent = pendingText;

  for (let i = 0; i < claimed.length; i++) markNodeHydrated(claimed[i]);
  return claimed;
}

/**
 * First-pass child hydration invoked by `insert()` via `hydrationBridge`.
 * Adopts already-in-place SSR nodes (or `initial` nodes collected by
 * `getNextMarker()`), falling back to `claimUnmarkedNodes` or fresh mount.
 */
export function hydrateChildren(
  parent: Node,
  input: AnyNode,
  before?: Node,
  initial?: Node[],
): Node[] {
  const nodes: Node[] = [];
  flattenNodes(input, nodes);

  if (nodes.length > 0 && nodes.every((node) => node.parentNode === parent)) {
    return nodes;
  }

  if (initial && initial.length > 0) {
    if (
      nodes.length === initial.length &&
      nodes.every((n, i) => {
        const candidate = initial[i];
        if (n === candidate) return true;
        if (n.nodeType !== candidate.nodeType) return false;
        return n.nodeType !== Node.ELEMENT_NODE || (n as Element).tagName === (candidate as Element).tagName;
      })
    ) {
      for (let i = 0; i < initial.length; i++) markNodeHydrated(initial[i]);
      return initial;
    }
    const claimed = claimUnmarkedNodes(parent, nodes, before);
    if (claimed) return claimed;
    for (const node of initial) {
      if (node.parentNode === parent && !nodes.includes(node)) (node as ChildNode).remove();
    }
    return mountNodes(parent, nodes, before);
  }

  const claimed = claimUnmarkedNodes(parent, nodes, before);
  if (claimed) return claimed;
  return mountNodes(parent, nodes, before);
}
