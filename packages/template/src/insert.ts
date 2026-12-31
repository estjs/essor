/**
 * Solid 1–style unified reactive child insertion and reconciliation.
 *
 * - Sole-child slots (`marker === undefined`) store raw strings directly in
 *   `current` and patch `parent.firstChild.data` in place with zero `Node[]`
 *   allocation, clearing via `parent.textContent = ''`.
 * - Multi-child/marked slots reconcile DOM `Node[]` ranges via `reconcileArrays`.
 * - Reuses one empty `branchScope` across scalar updates and defers
 *   `withDomUpdate` until non-text DOM reconciliation actually occurs.
 * - Outer boundaries (`createApp`, `reconcileArrays`, `<Portal>`) own DOM
 *   removal; inner `insert()` relies on `EffectScope.stop()` to halt effects.
 */
import { isFunction } from '@estjs/shared';
import { effect, isSignal } from '@estjs/signals';
import { normalizeNode } from './dom';
import { claimHydrationNode, hydrationBridge } from './hydration/bridge';
import { mountNodes, reconcileArrays } from './reconcile';
import {
  type Scope,
  createScope,
  disposeScope,
  getActiveScope,
  holdMounts,
  releaseMounts,
  runWithScope,
  withDomUpdate,
} from './scope';
import type { AnyNode } from './constants';

function toNodeArray(parent: Node, current: string | Node[] | undefined): Node[] {
  if (typeof current === 'string') {
    return current !== '' && parent.firstChild ? [parent.firstChild] : [];
  }
  return current ?? [];
}

function createBranchRunner(owner: Scope | null): (fn: () => void) => void {
  let branchScope: Scope | null = null;
  return (fn: () => void): void => {
    const prevScope = branchScope;
    let activeScope: Scope | null = null;
    let createdNewScope = false;

    if (owner) {
      if (prevScope && !prevScope.isDestroyed && isScopeEmpty(prevScope)) {
        activeScope = prevScope;
      } else {
        activeScope = createScope(owner);
        createdNewScope = true;
      }
    }

    const alreadyHeld = !!activeScope?.mountsHeld;
    if (activeScope && !alreadyHeld) holdMounts(activeScope);
    try {
      if (activeScope) runWithScope(activeScope, fn);
      else fn();
    } catch (error) {
      if (createdNewScope && activeScope && !activeScope.isDestroyed) {
        disposeScope(activeScope);
      }
      throw error;
    }

    if (createdNewScope && activeScope) {
      if (isScopeEmpty(activeScope)) {
        disposeScope(activeScope);
        branchScope = null;
      } else {
        branchScope = activeScope;
      }
      if (prevScope && !prevScope.isDestroyed) disposeScope(prevScope);
    }
    if (activeScope && !alreadyHeld && !activeScope.isDestroyed) {
      releaseMounts(activeScope);
    }
  };
}

/**
 * Inserts reactive or static JSX children into `parent` (before `marker` if
 * provided). When hydrating a marked range, `initial` supplies the already
 * collected DOM nodes between the start and end comments.
 */
export function insert(parent: Node, input: AnyNode, marker?: Node, initial?: Node[]): void {
  if (!parent) return;
  if (!hydrationBridge.active && isStaticInput(input)) {
    mountNodes(parent, flattenNodes(input), marker);
    return;
  }

  const owner = getActiveScope();
  const isSoleChild = marker === undefined;
  const runOuterBranch = createBranchRunner(owner);
  let current: string | Node[] | undefined = initial;
  let firstRun = true;

  const commitValue = (value: unknown): void => {
    if (
      applyScalarFastPath(parent, isSoleChild, current, value, (next) => {
        current = next;
      })
    ) {
      return;
    }
    withDomUpdate(() => {
      const next = flattenNodes(value);
      const oldNodes = toNodeArray(parent, current);
      current =
        oldNodes.length === 0
          ? mountNodes(parent, next, marker)
          : reconcileArrays(parent, oldNodes, next, marker);
    });
  };

  effect(() => {
    if (owner?.isDestroyed) return;
    runOuterBranch(() => {
      if (firstRun && hydrationBridge.active) {
        firstRun = false;
        current = hydrationBridge.active.hydrateChildren(parent, input, marker, initial);
        return;
      }
      firstRun = false;

      const rawValue = isFunction(input) ? input() : input;
      const value = isSignal(rawValue) ? rawValue.value : rawValue;

      // Isolate a returned Reactive Child thunk (`Show`, `For`, `Index`,
      // `Suspense`, `Transition`, or `() => () => cond && <Portal />`) in its
      // own nested effect + branch runner so inner updates never re-invoke
      // `input()` while still disposing inner component/control-flow scopes
      // when branches switch.
      if (isFunction(input) && isFunction(value)) {
        const innerOwner = getActiveScope();
        const runInnerBranch = createBranchRunner(innerOwner);
        effect(() => {
          if (owner?.isDestroyed || innerOwner?.isDestroyed) return;
          runInnerBranch(() => {
            const inner = value();
            commitValue(isSignal(inner) ? inner.value : inner);
          });
        });
        return;
      }

      commitValue(value);
    });
  });
}

function applyScalarFastPath(
  parent: Node,
  isSoleChild: boolean,
  current: string | Node[] | undefined,
  value: unknown,
  setCurrent: (next: string | Node[]) => void,
): boolean {
  const isScalar = value == null || (typeof value !== 'object' && typeof value !== 'function');
  if (!isScalar) return false;
  const str = value == null || value === false ? '' : String(value);
  if (isSoleChild) {
    if (typeof current === 'string') {
      if (current === str) return true;
      const first = parent.firstChild;
      if (current !== '' && first && first.nodeType === 3 && first === parent.lastChild) {
        (first as Text).data = str;
      } else {
        parent.textContent = str;
      }
      setCurrent(str);
      return true;
    }
    if (
      current &&
      current.length === 1 &&
      current[0].nodeType === 3 &&
      current[0] === parent.firstChild &&
      current[0] === parent.lastChild
    ) {
      if ((current[0] as Text).data !== str) (current[0] as Text).data = str;
      setCurrent(str);
      return true;
    }
    if (parent.firstChild === null) {
      parent.textContent = str;
      setCurrent(str);
      return true;
    }
    return false;
  }
  if (Array.isArray(current) && current.length === 1 && current[0].nodeType === 3) {
    if ((current[0] as Text).data !== str) (current[0] as Text).data = str;
    return true;
  }
  return false;
}

function isScopeEmpty(scope: Scope): boolean {
  return (
    scope.effectScope.empty &&
    !scope.cleanup?.length &&
    !scope.onMount?.length &&
    !scope.onDestroy?.length &&
    !scope.provides?.size
  );
}

function isStaticInput(value: unknown): boolean {
  return (
    !isFunction(value) && !isSignal(value) && (!Array.isArray(value) || value.every(isStaticInput))
  );
}

/** Expands fragments, arrays, signals, and reactive thunks into a flat DOM `Node[]`. */
export function flattenNodes(value: unknown, nodes: Node[] = []): Node[] {
  if (value instanceof DocumentFragment) {
    for (let child = value.firstChild; child; ) {
      const next = child.nextSibling;
      nodes.push(claimHydrationNode(child));
      child = next;
    }
  } else if (value instanceof Node) {
    nodes.push(claimHydrationNode(value));
  } else if (isFunction(value)) {
    flattenNodes(value(), nodes);
  } else if (isSignal(value)) {
    flattenNodes(value.value, nodes);
  } else if (Array.isArray(value)) {
    for (const item of value) flattenNodes(item, nodes);
  } else {
    nodes.push(normalizeNode(value));
  }
  return nodes;
}
