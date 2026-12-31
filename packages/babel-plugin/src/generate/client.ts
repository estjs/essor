/**
 * Client + hydrate reactive code generation.
 *
 * Emits reactive element effects (attributes, class, style, spreads, events,
 * refs, `bind:*`, merged `memoEffect`s) and dynamic child `insert()` calls.
 * Static HTML template building and DOM navigation planning live in
 * `./client-template`.
 */
import * as t from '@babel/types';
import { SPREAD_NAME, isDelegatedEvent, startsWith } from '@estjs/shared';
import { createBindingSetter, unwrapBindTuple } from '../bind';
import {
  type FlatNode,
  type HydrationInitialMap,
  type NodeVarMap,
  buildStaticTemplateString,
  buildTemplateAndFlatten,
  emitNavigationDeclarations,
  isStaticSubtree,
  planNavigation,
} from './client-template';
import { type GenState, generateComponent } from './component';
import type {
  CompileContext,
  IRBind,
  IRDynamicProp,
  IRElement,
  IREvent,
  IRNode,
  IRRef,
  IRSpread,
} from '../types';
export { buildComponentProps } from './component';
export { type DynamicAnchorKind, getDynamicAnchorKind } from './shared';

const MEMO_STATE_ID = '_p$';
const MEMO_NEXT_VALUE_ID = '_v$';

// ── Code generation entry points ────────────────────────────

export function generateClient(ir: IRNode, ctx: CompileContext): t.Expression {
  const state: GenState = {
    ctx,
    mode: ctx.mode,
    effectIndex: 0,
  };

  return generateNode(ir, state);
}

export function generateNode(node: IRNode, state: GenState): t.Expression {
  switch (node.type) {
    case 'element':
      return node.isComponent ? generateComponent(node, state) : generateElement(node, state);
    case 'fragment':
      return t.arrayExpression(node.children.map((child) => generateNode(child, state)));
    case 'text':
      return t.stringLiteral(node.value);
    case 'expression':
      return t.cloneNode(node.node, true);
  }
}

function generateElement(node: IRElement, state: GenState): t.Expression {
  const { mode, ctx } = state;

  if (isStaticSubtree(node)) {
    const tmplId = ctx.templates.register(
      buildStaticTemplateString(node, mode, ctx.options.omitClosingTags ?? true),
      node.isSVG,
    );
    return t.callExpression(tmplId, []);
  }

  const { template, nodes: flatNodes } = buildTemplateAndFlatten(
    node,
    mode,
    ctx.options.omitClosingTags ?? true,
  );
  const navSteps = planNavigation(flatNodes);

  const body: t.Statement[] = [];
  const tmplId = ctx.templates.register(template, node.isSVG);
  const rootId = ctx.uids.generate('el$');
  body.push(
    t.variableDeclaration('const', [t.variableDeclarator(rootId, t.callExpression(tmplId, []))]),
  );

  const varMap: NodeVarMap = new Map();
  varMap.set(0, rootId);

  // Phase 1: Navigation
  const initialMap: HydrationInitialMap = new Map();
  emitNavigationDeclarations(navSteps, varMap, rootId, body, ctx, flatNodes, initialMap);

  // Phase 2: Effects (events, refs, binds, attrs, spreads)
  const pendingMemoPatches: PendingMemoPatch[] = [];
  emitElementEffects(flatNodes, varMap, state, body, pendingMemoPatches);
  emitMergedMemoEffect(pendingMemoPatches, body, ctx);

  // Phase 3: Dynamic child insertions
  emitDynamicChildInserts(flatNodes, varMap, initialMap, state, body);

  body.push(t.returnStatement(rootId));
  return t.callExpression(t.arrowFunctionExpression([], t.blockStatement(body)), []);
}

interface PendingMemoPatch {
  effectKey: string;
  target: t.Expression;
  attrName: string;
  value: t.Expression;
  isSVG?: boolean;
  forcePatch?: boolean;
}

type ElementOperation =
  | { kind: 'event'; order: number; event: IREvent }
  | { kind: 'ref'; order: number; ref: IRRef }
  | { kind: 'bind'; order: number; bind: IRBind }
  | { kind: 'attr'; order: number; attr: IRDynamicProp }
  | { kind: 'spread'; order: number; spread: IRSpread };

function emitElementEffects(
  flatNodes: FlatNode[],
  varMap: NodeVarMap,
  state: GenState,
  body: t.Statement[],
  pendingMemoPatches: PendingMemoPatch[],
): void {
  for (const flatNode of flatNodes) {
    if (flatNode.kind !== 'element' || !flatNode.irElement) continue;

    const target = varMap.get(flatNode.id);
    if (!target) continue;

    emitElementEffect(flatNode.irElement, target, state, body, pendingMemoPatches);
  }
}

function emitElementEffect(
  element: IRElement,
  target: t.Expression,
  state: GenState,
  body: t.Statement[],
  pendingMemoPatches: PendingMemoPatch[],
): void {
  const { props } = element;
  const operations: ElementOperation[] = [];

  for (const event of props.events) {
    operations.push({ kind: 'event', order: event.order, event });
  }
  if (props.ref) {
    operations.push({ kind: 'ref', order: props.ref.order, ref: props.ref });
  }
  for (const bind of props.binds) {
    operations.push({ kind: 'bind', order: bind.order, bind });
  }
  for (const attr of props.dynamic) {
    if (attr.isOverridden) continue;
    operations.push({ kind: 'attr', order: attr.order, attr });
  }
  for (const spread of props.spreads) {
    operations.push({ kind: 'spread', order: spread.order, spread });
  }
  if (props.spreads.length > 0) {
    const firstSpreadOrder = Math.min(...props.spreads.map((s) => s.order));
    const staticAfterSpread = props.static.filter(
      (p) => !p.isOverridden && p.order > firstSpreadOrder,
    );
    for (const attr of staticAfterSpread) {
      operations.push({
        kind: 'attr',
        order: attr.order,
        attr: {
          name: attr.name,
          value: attr.value,
          order: attr.order,
          isOverridden: false,
        },
      });
    }
  }

  operations.sort((a, b) => a.order - b.order);

  const firstSpreadOrder =
    props.spreads.length > 0 ? Math.min(...props.spreads.map((s) => s.order)) : Infinity;
  for (const op of operations) {
    switch (op.kind) {
      case 'event':
        emitEvent(op.event, target, body, state.ctx);
        break;
      case 'ref':
        body.push(t.expressionStatement(createRefExpression(target, op.ref.value)));
        break;
      case 'bind':
        emitBind(op.bind, target, body, state.ctx);
        break;
      case 'attr':
        emitDynamicAttr(
          op.attr,
          target,
          body,
          state,
          pendingMemoPatches,
          element.isSVG,
          op.order > firstSpreadOrder,
        );
        break;
      case 'spread':
        emitSpread(op.spread, target, body, state, pendingMemoPatches, element.isSVG);
        break;
    }
  }
}

function emitEvent(
  event: IREvent,
  target: t.Expression,
  body: t.Statement[],
  ctx: CompileContext,
): void {
  const eventName = startsWith(event.name, 'on')
    ? event.name.slice(2).toLowerCase()
    : event.name.toLowerCase();
  const delegated = isDelegatedEvent(eventName);

  if (delegated) {
    ctx.delegatedEvents?.add(eventName);
    body.push(
      t.expressionStatement(
        t.assignmentExpression(
          '=',
          t.memberExpression(target, t.stringLiteral(`_$${eventName}`), true),
          event.handler,
        ),
      ),
    );
  } else {
    body.push(
      t.expressionStatement(
        t.callExpression(ctx.imports.get('addEventListener'), [
          target,
          t.stringLiteral(eventName),
          event.handler,
        ]),
      ),
    );
  }
}

function createRefExpression(target: t.Expression, value: t.Expression): t.Expression {
  return t.callExpression(
    t.arrowFunctionExpression(
      [t.identifier('_r$')],
      t.conditionalExpression(
        t.binaryExpression(
          '===',
          t.unaryExpression('typeof', t.identifier('_r$')),
          t.stringLiteral('function'),
        ),
        t.callExpression(t.identifier('_r$'), [target]),
        t.assignmentExpression(
          '=',
          t.memberExpression(t.identifier('_r$'), t.identifier('value')),
          target,
        ),
      ),
    ),
    [value],
  );
}

function emitBind(
  bind: IRBind,
  target: t.Expression,
  body: t.Statement[],
  ctx: CompileContext,
): void {
  const { value: valueExpr, modifiers: modifiersArg } = unwrapBindTuple(bind.value, bind.name);

  const args: t.Expression[] = [
    target,
    t.stringLiteral(bind.name),
    t.arrowFunctionExpression([], t.cloneNode(valueExpr)),
    createBindingSetter(valueExpr, (hint) => ctx.uids.generate(hint), bind.name),
  ];
  if (modifiersArg) args.push(t.cloneNode(modifiersArg));

  body.push(t.expressionStatement(t.callExpression(ctx.imports.get('bindElement'), args)));
}

function getPatchHelperName(attrName: string): 'patchAttr' | 'patchClass' | 'patchStyle' {
  if (attrName === 'class' || attrName === 'className') return 'patchClass';
  if (attrName === 'style') return 'patchStyle';
  return 'patchAttr';
}

function createPatchCall(
  ctx: CompileContext,
  target: t.Expression,
  attrName: string,
  value: t.Expression,
  options: {
    previousValue?: t.Expression | null;
    nextValue?: t.Expression;
    isSVG?: boolean;
    includePreviousValuePlaceholder?: boolean;
  } = {},
): t.CallExpression {
  const helper = getPatchHelperName(attrName);
  const nextVal = options.nextValue ?? value;
  const isAttr = helper === 'patchAttr';
  const emitSVGFlag = helper === 'patchClass' && options.isSVG === true;

  const args: t.Expression[] = isAttr ? [target, t.stringLiteral(attrName)] : [target];

  if (options.previousValue != null || options.includePreviousValuePlaceholder || emitSVGFlag) {
    args.push(options.previousValue ?? t.identifier('undefined'));
  }

  args.push(nextVal);

  if (emitSVGFlag) {
    args.push(t.booleanLiteral(true));
  }

  return t.callExpression(ctx.imports.get(helper), args);
}

function createEffectKey(attrName: string, index: number): string {
  if (attrName === 'class' || attrName === 'className') return `c${index}`;
  if (attrName === 'style') return `s${index}`;
  return `a${index}`;
}

function createSpreadEffectKey(index: number): string {
  return `sp${index}`;
}

function isStaticAttrValue(node: t.Expression): boolean {
  return (
    t.isStringLiteral(node) ||
    t.isNumericLiteral(node) ||
    t.isBooleanLiteral(node) ||
    t.isNullLiteral(node) ||
    t.isIdentifier(node, { name: 'undefined' })
  );
}

function emitDynamicAttr(
  attr: IRDynamicProp,
  target: t.Expression,
  body: t.Statement[],
  state: GenState,
  pendingMemoPatches: PendingMemoPatch[],
  isSVG: boolean,
  afterSpread = false,
): void {
  const attrName = attr.name === 'className' ? 'class' : attr.name;
  if (!afterSpread && isStaticAttrValue(attr.value)) {
    const isNullish =
      t.isNullLiteral(attr.value) || t.isIdentifier(attr.value, { name: 'undefined' });
    if (isNullish) return;
    body.push(
      t.expressionStatement(
        createPatchCall(state.ctx, target, attrName, attr.value, {
          isSVG,
          includePreviousValuePlaceholder: true,
        }),
      ),
    );
    return;
  }
  pendingMemoPatches.push({
    effectKey: createEffectKey(attr.name, state.effectIndex++),
    target,
    attrName,
    value: attr.value,
    isSVG,
    forcePatch: afterSpread,
  });
}

function emitSpread(
  spread: IRSpread,
  target: t.Expression,
  body: t.Statement[],
  state: GenState,
  pendingMemoPatches: PendingMemoPatch[],
  isSVG: boolean,
): void {
  pendingMemoPatches.push({
    effectKey: createSpreadEffectKey(state.effectIndex++),
    target,
    attrName: SPREAD_NAME,
    value: spread.value,
    isSVG,
  });
}

function emitMergedMemoEffect(
  patches: PendingMemoPatch[],
  body: t.Statement[],
  ctx: CompileContext,
): void {
  if (patches.length === 0) return;

  const memoStateId = t.identifier(MEMO_STATE_ID);
  if (patches.length === 1) {
    const patch = patches[0];
    const valueId = ctx.uids.generate(MEMO_NEXT_VALUE_ID);
    const updateCall = createPatchCall(ctx, patch.target, patch.attrName, valueId, {
      previousValue: memoStateId,
      nextValue: valueId,
      isSVG: patch.isSVG,
    });
    const returnExpr =
      patch.attrName === SPREAD_NAME
        ? t.sequenceExpression([updateCall, valueId])
        : t.conditionalExpression(
            t.binaryExpression('!==', valueId, memoStateId),
            t.sequenceExpression([updateCall, valueId]),
            memoStateId,
          );
    body.push(
      t.expressionStatement(
        t.callExpression(ctx.imports.get('memoEffect'), [
          t.arrowFunctionExpression(
            [memoStateId],
            t.blockStatement([
              t.variableDeclaration('const', [
                t.variableDeclarator(valueId, t.cloneNode(patch.value, true)),
              ]),
              t.returnStatement(returnExpr),
            ]),
          ),
        ]),
      ),
    );
    return;
  }

  const effectBody = patches.flatMap((patch) => createMemoPatchStatements(patch, memoStateId, ctx));
  effectBody.push(t.returnStatement(memoStateId));

  body.push(
    t.expressionStatement(
      t.callExpression(ctx.imports.get('memoEffect'), [
        t.arrowFunctionExpression([memoStateId], t.blockStatement(effectBody)),
        t.objectExpression(
          patches.map((patch) =>
            t.objectProperty(t.identifier(patch.effectKey), t.identifier('undefined')),
          ),
        ),
      ]),
    ),
  );
}

function createMemoPatchStatements(
  patch: PendingMemoPatch,
  memoStateId: t.Identifier,
  ctx: CompileContext,
): t.Statement[] {
  const effectState = t.memberExpression(memoStateId, t.identifier(patch.effectKey));
  const valueId = ctx.uids.generate(MEMO_NEXT_VALUE_ID);
  const updateCall = createPatchCall(ctx, patch.target, patch.attrName, valueId, {
    previousValue: patch.forcePatch ? t.identifier('undefined') : effectState,
    nextValue: patch.forcePatch ? valueId : t.assignmentExpression('=', effectState, valueId),
    isSVG: patch.isSVG,
  });

  return [
    t.variableDeclaration('let', [t.variableDeclarator(valueId, t.cloneNode(patch.value, true))]),
    t.expressionStatement(
      patch.attrName === SPREAD_NAME || patch.forcePatch
        ? updateCall
        : t.logicalExpression('&&', t.binaryExpression('!==', valueId, effectState), updateCall),
    ),
  ];
}

// ===== Dynamic Child Inserts =====

function emitDynamicChildInserts(
  flatNodes: FlatNode[],
  varMap: NodeVarMap,
  initialMap: HydrationInitialMap,
  state: GenState,
  body: t.Statement[],
): void {
  const { ctx } = state;

  for (const flatNode of flatNodes) {
    if (flatNode.kind === 'element' && flatNode.wholeTextChildren) {
      const parent = varMap.get(flatNode.id);
      if (!parent) continue;
      const values = flatNode.wholeTextChildren.map((child) => {
        if (child.type === 'text') return t.stringLiteral(child.value);
        if (child.type === 'expression') return t.cloneNode(child.node, true);
        return t.nullLiteral();
      });
      body.push(
        t.expressionStatement(
          t.callExpression(ctx.imports.get('insertText'), [
            parent,
            t.arrowFunctionExpression(
              [],
              values.length === 1 ? values[0] : t.arrayExpression(values),
            ),
          ]),
        ),
      );
      continue;
    }

    if (flatNode.kind !== 'anchor' || !flatNode.dynamicChild) continue;

    const parent = varMap.get(flatNode.parentId);
    const anchor = varMap.get(flatNode.id);
    if (!parent) continue;
    if (flatNode.anchorKind !== 'tail' && !anchor) continue;

    const initial = initialMap.get(flatNode.id);
    body.push(
      t.expressionStatement(
        createInsertCall(parent, flatNode.dynamicChild, anchor, state, initial),
      ),
    );
  }
}

function createInsertCall(
  parent: t.Expression,
  child: IRNode,
  anchor: t.Expression | undefined,
  state: GenState,
  initial?: t.Expression,
): t.CallExpression {
  const { ctx } = state;
  const childExpr = createDynamicChildExpression(child, state);
  const args: t.Expression[] = [parent, childExpr];
  if (initial) args.push(anchor ?? t.identifier('undefined'), initial);
  else if (anchor) args.push(anchor);
  return t.callExpression(ctx.imports.get('insert'), args);
}

function createDynamicChildExpression(child: IRNode, state: GenState): t.Expression {
  switch (child.type) {
    case 'expression':
      return t.arrowFunctionExpression([], t.cloneNode(child.node, true));
    case 'element':
      return child.isComponent ? generateComponent(child, state) : generateElement(child, state);
    case 'fragment':
      return t.arrayExpression(child.children.map((c) => generateNode(c, state)));
    case 'text':
      return t.stringLiteral(child.value);
  }
}
