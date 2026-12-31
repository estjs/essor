import { isFunction, isString, warn } from '@estjs/shared';
import { effect } from '@estjs/signals';
import { type AnyNode, PORTAL_COMPONENT } from '../constants';
import { hydrationBridge } from '../hydration/bridge';
import { insert } from '../insert';
import {
  type Scope,
  createScope,
  disposeScope,
  getActiveScope,
  onCleanup,
  onMount,
  runWithScope,
} from '../scope';

export interface PortalProps {
  children?: AnyNode | AnyNode[];
  target?: string | Element | (() => string | Element | null | undefined);
  disabled?: boolean | (() => boolean);
}

function resolveTarget(props: PortalProps): Element | null {
  const raw = isFunction(props.target) ? (props.target as () => unknown)() : props.target;
  if (raw == null) return null;
  if (isString(raw)) return document.querySelector(raw as string);
  return raw as Element;
}

function evalDisabled(props: PortalProps): boolean {
  return isFunction(props.disabled) ? !!(props.disabled as () => boolean)() : !!props.disabled;
}

interface TeleportBlock {
  start: Comment;
  end: Comment;
  nodes: Node[];
}

function removeMarkers(block: { start: Comment; end: Comment }): void {
  block.start.remove();
  block.end.remove();
}

function removeBlock(block: TeleportBlock): void {
  for (const node of block.nodes) {
    if (node.parentNode) (node as ChildNode).remove();
  }
  removeMarkers(block);
}

/**
 * Classless Portal:
 * - `disabled=true` returns `props.children` directly so the call-site `insert()`
 *   renders and relocates them inline with zero extra comment anchors.
 * - `disabled=false` mounts children into `target` in an isolated scope and
 *   returns `[]` at the call site.
 */
export function Portal(props: PortalProps): () => AnyNode {
  const adopted = hydrationBridge.active ? tryHydratePortal(props) : null;
  const childrenDesc = Object.getOwnPropertyDescriptor(props, 'children');
  const hasGetterChildren = !!childrenDesc?.get;
  if (!hasGetterChildren && props.children == null) {
    if (adopted?.block) removeBlock(adopted.block);
    return () => [];
  }

  const parentScope = getActiveScope();
  let innerScope: Scope | null = null;
  let targetBlock: TeleportBlock | null = adopted?.block ?? null;
  const adoptedTarget = adopted?.target ?? null;
  let disposed = false;
  let pendingMicrotask = false;
  let mounted = false;
  let lastDisabled = false;
  let lastTarget: Element | null = null;

  const discardAdoptedBlock = (): void => {
    if (!targetBlock) return;
    removeBlock(targetBlock);
    targetBlock = null;
  };

  const clearTeleported = (): void => {
    if (innerScope) {
      disposeScope(innerScope);
      innerScope = null;
    }
  };

  const removeBetween = (start: Comment, end: Comment): void => {
    let cursor = start.nextSibling;
    while (cursor && cursor !== end) {
      const next = cursor.nextSibling;
      (cursor as ChildNode).remove();
      cursor = next;
    }
    start.remove();
    end.remove();
  };

  const apply = (disabled: boolean, target: Element | null): void => {
    if (disposed) return;
    pendingMicrotask = false;
    clearTeleported();

    if (disabled) {
      discardAdoptedBlock();
      return;
    }

    if (!target) {
      if (__DEV__) warn(`[Portal] Target element not found: ${String(props.target)}`);
      return;
    }

    if (targetBlock) {
      if (target === adoptedTarget && hydrationBridge.active) {
        const block = targetBlock;
        targetBlock = null;
        innerScope = createScope(parentScope);
        runWithScope(innerScope, () => {
          insert(target, () => props.children, block.end, block.nodes);
          onCleanup(() => removeBetween(block.start, block.end));
        });
        return;
      }
      discardAdoptedBlock();
    }

    if (disposed || parentScope?.isDestroyed) return;
    const start = document.createComment('');
    const end = document.createComment('');
    target.append(start, end);
    innerScope = createScope(parentScope);
    runWithScope(innerScope, () => {
      insert(target, () => props.children, end);
      onCleanup(() => removeBetween(start, end));
    });
  };

  const effectRunner = effect(() => {
    lastDisabled = evalDisabled(props);
    lastTarget = lastDisabled ? null : resolveTarget(props);
    if (mounted) apply(lastDisabled, lastTarget);
  });

  if (targetBlock) {
    mounted = true;
    apply(lastDisabled, lastTarget);
  } else {
    onMount(() => {
      mounted = true;
      const disabled = lastDisabled;
      const target = disabled ? null : (lastTarget ?? resolveTarget(props));
      if (disabled || target) {
        apply(disabled, target);
        return;
      }
      pendingMicrotask = true;
      queueMicrotask(() => {
        if (disposed || !pendingMicrotask) return;
        pendingMicrotask = false;
        apply(evalDisabled(props), resolveTarget(props));
      });
    });
  }

  onCleanup(() => {
    disposed = true;
    pendingMicrotask = false;
    effectRunner.effect.stop();
    discardAdoptedBlock();
    clearTeleported();
  });

  return () => (evalDisabled(props) ? props.children : []);
}

/*@__PURE__*/ Object.assign(Portal, { [PORTAL_COMPONENT]: true });

interface AdoptedPortal {
  anchor: Comment | null;
  target: Element;
  block: TeleportBlock;
}

function tryHydratePortal(props: PortalProps): AdoptedPortal | null {
  if (evalDisabled(props)) return null;
  const anchor = hydrationBridge.active?.consumeTeleportAnchor() ?? null;
  const target = resolveTarget(props);
  if (!target) {
    if (__DEV__) warn(`[Portal] hydration mismatch: target not found: ${String(props.target)}`);
    return null;
  }
  const block = hydrationBridge.active?.consumeTeleportBlock(target);
  if (!block) {
    if (__DEV__) {
      warn(
        `[Portal] hydration mismatch: no <!--teleport-start--> in target ${String(props.target)}`,
      );
    }
    return null;
  }
  return { anchor, target, block };
}

export function isPortal(node: unknown): boolean {
  return !!node && !!(node as Record<symbol, boolean>)[PORTAL_COMPONENT];
}
