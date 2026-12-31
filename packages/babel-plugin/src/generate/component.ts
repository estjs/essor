/**
 * Client + hydrate component codegen.
 * Builtin control flows (`For`, `Index`, `Show`, `Suspense`, etc.) skip HMR
 * wrapping and render directly via `createComponent`.
 */
import * as t from '@babel/types';
import { RUNTIME_IDENTIFIER } from '../constants';
import { generateNode } from './client';
import { buildComponentProps, componentReference } from './shared';
import type { CompileContext, CompileMode, IRElement } from '../types';

export { buildComponentProps } from './shared';

export interface GenState {
  ctx: CompileContext;
  mode: CompileMode;
  effectIndex: number;
}

const LIST_CHILD_BUILTINS = new Set(['For', 'Index', 'TransitionGroup']);

export function generateComponent(node: IRElement, state: GenState): t.Expression {
  const { ctx } = state;
  const isBuiltin = node.importName != null;
  const isHMR = !isBuiltin && ctx.options.hmr && ctx.options.mode !== 'server';

  const renderedChildren = node.children
    .map((child) => generateNode(child, state))
    .filter((e) => e != null && !t.isNullLiteral(e));

  const invocation = isHMR
    ? t.identifier(RUNTIME_IDENTIFIER.HMR_COMPONENT)
    : ctx.imports.get('createComponent');
  const callee = componentReference(node, ctx);

  const propsExpr = buildComponentProps(node, {
    dynamicPropsAsGetters: true,
    forceStringLiteralKeys: false,
    renderedChildren,
    childrenAsSingleFn: isBuiltin && LIST_CHILD_BUILTINS.has(node.importName!),
    ctx,
  });

  return t.callExpression(invocation, [callee, propsExpr]);
}
