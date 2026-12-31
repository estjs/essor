/**
 * Static HTML template serialization and DOM navigation planning for client
 * and hydration code generation.
 *
 * Compiles an `IRElement` tree into:
 * 1. A static HTML/SVG template string (with optional closing-tag omission and
 *    hydration anchor attributes).
 * 2. A flat list of nodes requiring runtime references (`FlatNode[]`).
 * 3. Minimal sibling/child navigation steps (`child`, `next`, `nthChild`),
 *    paired with Solid 1 `getNextMarker()` on hydrated dynamic ranges.
 */

import * as t from '@babel/types';
import { escapeHTML, isSelfClosingTag } from '@estjs/shared';
import { isWholeTextTag, serializeStaticWholeText } from '../text';
import {
  type DynamicAnchorKind,
  getDynamicAnchorKind,
  getPureTextChildren,
  isDynamicChild,
  serializeStaticAttrs,
} from './shared';
import type { CompileContext, CompileMode, IRElement, IRNode } from '../types';

export interface FlatNode {
  id: number;
  kind: 'element' | 'text' | 'anchor';
  irElement?: IRElement;
  dynamicChild?: IRNode;
  anchorKind?: DynamicAnchorKind;
  markerIndex?: number;
  staticIndex?: number;
  parentId: number;
  childIndex: number;
  needsRef: boolean;
  wholeTextChildren?: IRNode[];
}

interface NavStep {
  nodeId: number;
  fromNodeId: number;
}

interface ChildNavStep extends NavStep {
  type: 'child';
}

interface IndexedNavStep extends NavStep {
  type: 'next' | 'nthChild';
  index: number;
}

export type NavigationStep = ChildNavStep | IndexedNavStep;
export type NodeVarMap = Map<number, t.Identifier>;
export type HydrationInitialMap = Map<number, t.Identifier>;

// ── Tag serialization helpers ───────────────────────────────

function openTag(tag: string, attrs: string): string {
  return `<${tag}${attrs}>`;
}

function selfClosingTag(tag: string, attrs: string): string {
  return `<${tag}${attrs} />`;
}

function shouldCloseTag(
  tag: string,
  isLastElement: boolean,
  hasClosingParent: boolean,
  omitClosingTags: boolean,
  isSVG = false,
): boolean {
  if (isSVG) return !isSelfClosingTag(tag);
  return !isSelfClosingTag(tag) && (!omitClosingTags || !isLastElement || hasClosingParent);
}

function closeTag(
  tag: string,
  isLastElement: boolean,
  hasClosingParent: boolean,
  omitClosingTags: boolean,
  isSVG = false,
): string {
  return shouldCloseTag(tag, isLastElement, hasClosingParent, omitClosingTags, isSVG)
    ? `</${tag}>`
    : '';
}

function findLastOmittableElementIndex(children: IRNode[]): number {
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (!child) continue;
    if (child.type === 'element' && !child.isComponent) {
      return i;
    }
    if (isDynamicChild(child)) {
      if (getDynamicAnchorKind(children, i) === 'tail') continue;
      return -1;
    }
    return -1;
  }
  return -1;
}

function hasOwnEffects(element: IRElement): boolean {
  const { props } = element;
  return (
    props.dynamic.some((p) => !p.isOverridden) ||
    props.events.length > 0 ||
    props.binds.length > 0 ||
    props.spreads.length > 0 ||
    props.ref != null
  );
}

/** Returns true when `node` and all of its descendants require zero runtime bindings. */
export function isStaticSubtree(node: IRNode): boolean {
  if (node.type === 'text') return true;
  if (node.type !== 'element') return false;
  if (node.isComponent || node.isDynamic) return false;
  if (hasOwnEffects(node)) return false;
  return node.children.every(isStaticSubtree);
}

/** Serializes a purely static `IRElement` subtree into an HTML template string. */
export function buildStaticTemplateString(
  element: IRElement,
  mode: CompileMode,
  omitClosingTags = false,
  isLast = true,
  hasClosingParent = false,
): string {
  let staticProps = element.props.static;
  if (element.props.spreads.length > 0) {
    const firstSpreadOrder = Math.min(...element.props.spreads.map((s) => s.order));
    staticProps = staticProps.filter((p) => !p.isOverridden && p.order < firstSpreadOrder);
  }
  const attrs = serializeStaticAttrs(staticProps);
  if (isSelfClosingTag(element.tag)) {
    return selfClosingTag(element.tag, attrs);
  }

  const closes = shouldCloseTag(
    element.tag,
    isLast,
    hasClosingParent,
    omitClosingTags,
    element.isSVG,
  );
  let html = openTag(element.tag, attrs);

  if (isWholeTextTag(element.tag)) {
    const text = element.children.map((c) => (c.type === 'text' ? c.value : '')).join('');
    html += serializeStaticWholeText(element.tag, text);
    html += closeTag(element.tag, isLast, hasClosingParent, omitClosingTags, element.isSVG);
    return html;
  }

  const lastIndex = findLastOmittableElementIndex(element.children);
  for (let i = 0; i < element.children.length; i++) {
    const child = element.children[i];
    if (child.type === 'text') {
      html += escapeHTML(child.value);
    } else if (child.type === 'element') {
      html += buildStaticTemplateString(child, mode, omitClosingTags, i === lastIndex, closes);
    }
  }

  html += closeTag(element.tag, isLast, hasClosingParent, omitClosingTags, element.isSVG);
  return html;
}

function getDynamicWholeTextParts(element: IRElement): IRNode[] | null {
  return getPureTextChildren(element);
}

// ── Template construction + node flattening ─────────────────

/**
 * Walks an `IRElement` tree once to produce both its static HTML template and
 * the flattened node descriptor table used for navigation and effect emission.
 */
export function buildTemplateAndFlatten(
  root: IRElement,
  mode: CompileMode,
  omitClosingTags = false,
): { template: string; nodes: FlatNode[] } {
  const nodes: FlatNode[] = [];
  let template = '';
  let nextId = 0;

  function visit(
    element: IRElement,
    parentId: number,
    childIndex: number,
    isLastElement = false,
    hasClosingParent = false,
  ): void {
    const myId = nextId++;
    let staticProps = element.props.static;
    if (element.props.spreads.length > 0) {
      const firstSpreadOrder = Math.min(...element.props.spreads.map((s) => s.order));
      staticProps = staticProps.filter((p) => !p.isOverridden && p.order < firstSpreadOrder);
    }
    const attrs = serializeStaticAttrs(staticProps);

    if (isSelfClosingTag(element.tag)) {
      template += selfClosingTag(element.tag, attrs);
      nodes.push({
        id: myId,
        kind: 'element',
        irElement: element,
        parentId,
        childIndex,
        needsRef: hasOwnEffects(element),
      });
      return;
    }

    const closes = shouldCloseTag(
      element.tag,
      isLastElement,
      hasClosingParent,
      omitClosingTags,
      element.isSVG,
    );
    template += openTag(element.tag, attrs);

    const hasDynamic = element.children.some((child) => isDynamicChild(child));
    const wholeTextChildren = getDynamicWholeTextParts(element);

    nodes.push({
      id: myId,
      kind: 'element',
      irElement: element,
      parentId,
      childIndex,
      needsRef: hasOwnEffects(element) || hasDynamic,
      wholeTextChildren: wholeTextChildren ?? undefined,
    });

    if (wholeTextChildren) {
      template += closeTag(
        element.tag,
        isLastElement,
        hasClosingParent,
        omitClosingTags,
        element.isSVG,
      );
      return;
    }

    if (isWholeTextTag(element.tag)) {
      const text = element.children.map((c) => (c.type === 'text' ? c.value : '')).join('');
      template += serializeStaticWholeText(element.tag, text);
      template += closeTag(
        element.tag,
        isLastElement,
        hasClosingParent,
        omitClosingTags,
        element.isSVG,
      );
      return;
    }

    let templateChildIndex = 0;
    let markerIndex = 0;
    const lastElementIndex = findLastOmittableElementIndex(element.children);

    for (let i = 0; i < element.children.length; i++) {
      const child = element.children[i];
      if (child.type === 'text') {
        template += escapeHTML(child.value);
        nodes.push({
          id: nextId++,
          kind: 'text',
          parentId: myId,
          childIndex: templateChildIndex++,
          needsRef: false,
        });
      } else if (child.type === 'element' && !child.isComponent) {
        visit(child, myId, templateChildIndex++, i === lastElementIndex, closes);
      } else if (isDynamicChild(child)) {
        const anchorKind = getDynamicAnchorKind(element.children, i);
        const index = markerIndex++;
        if (anchorKind === 'comment') {
          template += '<!>';
        }

        nodes.push({
          id: nextId++,
          kind: 'anchor',
          dynamicChild: child,
          anchorKind,
          markerIndex: index,
          parentId: myId,
          childIndex: templateChildIndex,
          needsRef: true,
        });

        if (anchorKind === 'comment') {
          templateChildIndex++;
        }
      }
    }

    template += closeTag(
      element.tag,
      isLastElement,
      hasClosingParent,
      omitClosingTags,
      element.isSVG,
    );
  }

  visit(root, -1, 0, true, false);
  return { template, nodes };
}

// ── DOM navigation planner ──────────────────────────────────

/**
 * Plans the shortest sequence of DOM traversal steps needed to reach every
 * node marked `needsRef`, preferring relative `next()` steps from already
 * resolved siblings and hydration marker/anchor lookups in hydrate mode.
 */
export function planNavigation(nodes: FlatNode[]): NavigationStep[] {
  const steps: NavigationStep[] = [];
  const navigated = new Set<number>([0]);

  const nodeMap = new Map<number, FlatNode>();
  const siblingMap = new Map<number, Map<number, FlatNode[]>>();

  for (const node of nodes) {
    nodeMap.set(node.id, node);
    if (node.parentId !== -1) {
      let siblings = siblingMap.get(node.parentId);
      if (!siblings) {
        siblings = new Map();
        siblingMap.set(node.parentId, siblings);
      }
      const bucket = siblings.get(node.childIndex);
      if (bucket) bucket.push(node);
      else siblings.set(node.childIndex, [node]);
    }
  }

  function ensureNavigated(node: FlatNode): void {
    if (navigated.has(node.id)) return;

    if (node.parentId >= 0 && !navigated.has(node.parentId)) {
      const parent = nodeMap.get(node.parentId);
      if (parent) ensureNavigated(parent);
    }

    // Tail dynamic inserts append to parent directly and need no anchor lookup.
    if (node.kind === 'anchor' && node.anchorKind === 'tail') {
      navigated.add(node.id);
      return;
    }

    if (node.childIndex === 0) {
      steps.push({
        nodeId: node.id,
        type: 'child',
        fromNodeId: node.parentId,
      });
      navigated.add(node.id);
      return;
    }

    const parentSiblings = siblingMap.get(node.parentId);
    let prevNav: FlatNode | null = null;

    if (parentSiblings) {
      for (let i = node.childIndex - 1; i >= 0; i--) {
        const siblings = parentSiblings.get(i);
        if (!siblings) continue;

        for (let j = siblings.length - 1; j >= 0; j--) {
          const sib = siblings[j];
          if (sib && navigated.has(sib.id)) {
            prevNav = sib;
            break;
          }
        }
        if (prevNav) break;
      }
    }

    if (prevNav) {
      steps.push({
        nodeId: node.id,
        type: 'next',
        fromNodeId: prevNav.id,
        index: node.childIndex - prevNav.childIndex,
      });
      navigated.add(node.id);
      return;
    }

    steps.push({
      nodeId: node.id,
      type: 'nthChild',
      fromNodeId: node.parentId,
      index: node.childIndex,
    });
    navigated.add(node.id);
  }

  for (const node of nodes) {
    if (node.id === 0 || !node.needsRef) continue;
    ensureNavigated(node);
  }

  return steps;
}

function createNavigationExpression(
  step: NavigationStep,
  fromExpr: t.Expression,
  ctx: CompileContext,
): t.Expression {
  if (step.type === 'child') {
    return t.callExpression(ctx.imports.get('child'), [fromExpr]);
  }
  if (step.type === 'nthChild') {
    return t.callExpression(ctx.imports.get('nthChild'), [fromExpr, t.numericLiteral(step.index)]);
  }
  return step.index === 1
    ? t.callExpression(ctx.imports.get('next'), [fromExpr])
    : t.callExpression(ctx.imports.get('next'), [fromExpr, t.numericLiteral(step.index)]);
}

/** Emits `const n$ = ...` navigation declarations (plus `getNextMarker` on hydrated ranges). */
export function emitNavigationDeclarations(
  steps: NavigationStep[],
  varMap: NodeVarMap,
  rootId: t.Identifier,
  body: t.Statement[],
  ctx: CompileContext,
  nodes?: FlatNode[],
  initialMap?: HydrationInitialMap,
): void {
  const nodeById = nodes ? new Map(nodes.map((n) => [n.id, n])) : null;
  for (const step of steps) {
    const varName = ctx.uids.generate('n$');
    const fromExpr = varMap.get(step.fromNodeId) ?? rootId;
    const navExpr = createNavigationExpression(step, fromExpr, ctx);
    body.push(t.variableDeclaration('const', [t.variableDeclarator(varName, navExpr)]));

    const flatNode = nodeById?.get(step.nodeId);
    if (
      ctx.mode === 'hydrate' &&
      flatNode?.kind === 'anchor' &&
      flatNode.anchorKind === 'comment'
    ) {
      const markerId = ctx.uids.generate('m$');
      const initialId = ctx.uids.generate('i$');
      body.push(
        t.variableDeclaration('const', [
          t.variableDeclarator(
            t.arrayPattern([markerId, initialId]),
            t.callExpression(ctx.imports.get('getNextMarker'), [varName]),
          ),
        ]),
      );
      varMap.set(step.nodeId, markerId);
      initialMap?.set(step.nodeId, initialId);
    } else {
      varMap.set(step.nodeId, varName);
    }
  }
}
