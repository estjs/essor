/**
 * Pass 2: Reactive component props destructuring transform.
 *
 * Rewrites destructured component parameters (`({ a, b = 1, ...rest }) => <div/>`)
 * into live property reads against a single `__props` parameter (`__props.a`,
 * single-read default temp vars, and `omitProps(__props, [...])`) so reactivity
 * is preserved across prop updates.
 */
import * as t from '@babel/types';
import { isNull, startsWith, warn } from '@estjs/shared';
import { TRANSFORM_PROPERTY_NAME } from '../constants';
import { CompileErrors } from '../errors';
import { type FnPath, checkHasJSXReturn } from '../ast';
import type { NodePath } from '@babel/core';
import type { CompileContext } from '../context';

// ============================================================================
// PROPS TRANSFORM
// ============================================================================

interface LeafBinding {
  name: string;
  accessor: t.Expression;
}

interface RestBinding {
  name: string;
  init: t.Expression;
}

function clone<N extends t.Node>(node: N): N {
  return t.cloneNode(node, true);
}

function applyDefault(
  access: t.Expression,
  def: t.Expression,
  defaultTemps?: t.Identifier[],
  generateTemp?: () => t.Identifier,
): t.Expression {
  if (defaultTemps && generateTemp) {
    const temp = generateTemp();
    defaultTemps.push(temp);
    return t.conditionalExpression(
      t.binaryExpression(
        '===',
        t.assignmentExpression('=', temp, clone(access)),
        t.identifier('undefined'),
      ),
      def,
      t.identifier(temp.name),
    );
  }
  return t.conditionalExpression(
    t.binaryExpression('===', clone(access), t.identifier('undefined')),
    def,
    clone(access),
  );
}

function resolveKey(prop: t.ObjectProperty): {
  keyExpr: t.Expression;
  computed: boolean;
  excludeKey: t.Expression | null;
} {
  const key = prop.key;
  if (prop.computed) {
    return { keyExpr: key as t.Expression, computed: true, excludeKey: key as t.Expression };
  }
  if (t.isIdentifier(key)) {
    return {
      keyExpr: t.identifier(key.name),
      computed: false,
      excludeKey: t.stringLiteral(key.name),
    };
  }
  if (t.isStringLiteral(key)) {
    return {
      keyExpr: t.stringLiteral(key.value),
      computed: true,
      excludeKey: t.stringLiteral(key.value),
    };
  }
  if (t.isNumericLiteral(key)) {
    return {
      keyExpr: t.numericLiteral(key.value),
      computed: true,
      excludeKey: t.stringLiteral(String(key.value)),
    };
  }
  return { keyExpr: key as t.Expression, computed: true, excludeKey: null };
}

function restName(argument: t.RestElement['argument'], node: t.RestElement): string {
  if (!t.isIdentifier(argument)) {
    CompileErrors.invalidPropsRestPattern(node);
    return '';
  }
  return argument.name;
}

function buildObjectRestInit(
  base: t.Expression,
  excludeKeys: t.Expression[],
  ctx: CompileContext,
): t.Expression {
  if (excludeKeys.length === 0) return clone(base);
  return t.callExpression(ctx.imports.get('omitProps'), [
    clone(base),
    t.arrayExpression(excludeKeys.map((key) => clone(key))),
  ]);
}

function collectTarget(
  target: t.Node,
  access: t.Expression,
  leaves: LeafBinding[],
  rests: RestBinding[],
  ctx: CompileContext,
  defaultTemps?: t.Identifier[],
  generateTemp?: () => t.Identifier,
): void {
  if (t.isAssignmentPattern(target)) {
    collectTarget(
      target.left,
      applyDefault(access, target.right, defaultTemps, generateTemp),
      leaves,
      rests,
      ctx,
      defaultTemps,
      generateTemp,
    );
    return;
  }
  if (t.isIdentifier(target)) {
    leaves.push({ name: target.name, accessor: access });
    return;
  }
  if (t.isObjectPattern(target)) {
    collectObjectPattern(target, access, leaves, rests, ctx, defaultTemps, generateTemp);
    return;
  }
  if (t.isArrayPattern(target)) {
    collectArrayPattern(target, access, leaves, rests, ctx, defaultTemps, generateTemp);
    return;
  }
}

function collectObjectPattern(
  pattern: t.ObjectPattern,
  base: t.Expression,
  leaves: LeafBinding[],
  rests: RestBinding[],
  ctx: CompileContext,
  defaultTemps?: t.Identifier[],
  generateTemp?: () => t.Identifier,
): void {
  const excludeKeys: t.Expression[] = [];

  for (const prop of pattern.properties) {
    if (t.isRestElement(prop)) {
      const name = restName(prop.argument, prop);
      rests.push({ name, init: buildObjectRestInit(base, excludeKeys, ctx) });
      continue;
    }

    const { keyExpr, computed, excludeKey } = resolveKey(prop);
    if (!isNull(excludeKey)) excludeKeys.push(excludeKey);

    const access = t.memberExpression(clone(base), keyExpr, computed);
    collectTarget(prop.value, access, leaves, rests, ctx, defaultTemps, generateTemp);
  }
}

function spreadOf(base: t.Expression): t.ArrayExpression {
  return t.arrayExpression([t.spreadElement(clone(base))]);
}

function collectArrayPattern(
  pattern: t.ArrayPattern,
  base: t.Expression,
  leaves: LeafBinding[],
  rests: RestBinding[],
  ctx: CompileContext,
  defaultTemps?: t.Identifier[],
  generateTemp?: () => t.Identifier,
): void {
  pattern.elements.forEach((element, index) => {
    if (element == null) return;

    if (t.isRestElement(element)) {
      const name = restName(element.argument, element);
      const init = t.callExpression(t.memberExpression(spreadOf(base), t.identifier('slice')), [
        t.numericLiteral(index),
      ]);
      rests.push({ name, init });
      return;
    }

    const access = t.memberExpression(spreadOf(base), t.numericLiteral(index), true);
    collectTarget(element, access, leaves, rests, ctx, defaultTemps, generateTemp);
  });
}

function ensureBlockBody(path: FnPath): t.BlockStatement {
  if (t.isBlockStatement(path.node.body)) return path.node.body;
  const block = t.blockStatement([t.returnStatement(path.node.body)]);
  path.node.body = block;
  return block;
}

function isInsidePattern(ref: NodePath, pattern: t.Node): boolean {
  return !!ref.findParent((p) => p.node === pattern);
}

function accessorFor(
  pattern: t.ObjectPattern,
  base: t.Expression,
  name: string,
  ctx: CompileContext,
): t.Expression | undefined {
  const leaves: LeafBinding[] = [];
  collectObjectPattern(pattern, base, leaves, [], ctx);
  return leaves.find((leaf) => leaf.name === name)?.accessor;
}

function transformFnProps(path: FnPath, ctx: CompileContext): void {
  const rawFirstParam = path.node.params[0];
  if (!rawFirstParam) return;
  const paramDefault = t.isAssignmentPattern(rawFirstParam) ? rawFirstParam.right : null;
  const firstParam = t.isAssignmentPattern(rawFirstParam) ? rawFirstParam.left : rawFirstParam;
  if (!t.isObjectPattern(firstParam) || !checkHasJSXReturn(path)) return;

  const signalPrefix = ctx.options.signalPrefix || '$';

  let hasExistingProps = path.scope.hasBinding(TRANSFORM_PROPERTY_NAME);
  if (!hasExistingProps) {
    path.traverse({
      Identifier(idPath) {
        if (idPath.node.name === TRANSFORM_PROPERTY_NAME) {
          hasExistingProps = true;
          idPath.stop();
        }
      },
      Function(fnPath) {
        if (fnPath.node !== path.node) fnPath.skip();
      },
    });
  }

  const baseName = hasExistingProps
    ? path.scope.generateUidIdentifier('props').name
    : TRANSFORM_PROPERTY_NAME;
  const base = t.identifier(baseName);

  const hoistedDecls: t.VariableDeclarator[] = [];
  for (const prop of firstParam.properties) {
    if (t.isObjectProperty(prop) && prop.computed) {
      const key = prop.key;
      if (!t.isStringLiteral(key) && !t.isNumericLiteral(key) && !t.isIdentifier(key)) {
        const tempKey = path.scope.generateUidIdentifier('key');
        hoistedDecls.push(t.variableDeclarator(tempKey, clone(key as t.Expression)));
        prop.key = tempKey;
      }
    }
  }

  const initLeaves: LeafBinding[] = [];
  const initRests: RestBinding[] = [];
  collectObjectPattern(firstParam, base, initLeaves, initRests, ctx);

  const conflicts = [...initLeaves, ...initRests]
    .map((b) => b.name)
    .filter((name) => startsWith(name, signalPrefix));
  if (conflicts.length > 0) {
    warn('transformProps', 'Property names cannot start with signal prefix', conflicts);
  }

  if (
    initLeaves.length === 0 &&
    initRests.length === 1 &&
    firstParam.properties.length === 1 &&
    t.isRestElement(firstParam.properties[0])
  ) {
    path.node.params[0] = paramDefault
      ? t.assignmentPattern(t.identifier(initRests[0].name), paramDefault)
      : t.identifier(initRests[0].name);
    return;
  }

  const inPatternRefs = new Map<string, NodePath[]>();
  const bodyRefs = new Map<string, NodePath[]>();
  for (const leaf of initLeaves) {
    const inside: NodePath[] = [];
    const outside: NodePath[] = [];
    for (const ref of path.scope.getBinding(leaf.name)?.referencePaths ?? []) {
      (isInsidePattern(ref, firstParam) ? inside : outside).push(ref);
    }
    if (inside.length > 0) inPatternRefs.set(leaf.name, inside);
    bodyRefs.set(leaf.name, outside);
  }

  const defaultTemps: t.Identifier[] = [];
  const generateTemp = () => path.scope.generateUidIdentifier('d$');

  for (const leaf of initLeaves) {
    const refs = inPatternRefs.get(leaf.name);
    if (!refs) continue;
    const accessor = accessorFor(firstParam, base, leaf.name, ctx);
    if (!accessor) continue;
    for (const ref of refs) ref.replaceWith(clone(accessor));
  }

  const leaves: LeafBinding[] = [];
  const rests: RestBinding[] = [];
  collectObjectPattern(firstParam, base, leaves, rests, ctx, defaultTemps, generateTemp);
  const accessorByName = new Map(leaves.map((leaf) => [leaf.name, leaf.accessor]));

  path.node.params[0] = paramDefault
    ? t.assignmentPattern(t.identifier(baseName), paramDefault)
    : t.identifier(baseName);

  for (const [name, refs] of bodyRefs) {
    const accessor = accessorByName.get(name);
    if (!accessor) continue;
    for (const ref of refs) ref.replaceWith(clone(accessor));
  }

  if (hoistedDecls.length > 0 || rests.length > 0 || defaultTemps.length > 0) {
    const body = ensureBlockBody(path);
    const declarations = [
      ...hoistedDecls.map((d) => t.variableDeclaration('const', [d])),
      ...defaultTemps.map((temp) => t.variableDeclaration('let', [t.variableDeclarator(temp)])),
      ...rests.map((rest) =>
        t.variableDeclaration('const', [t.variableDeclarator(t.identifier(rest.name), rest.init)]),
      ),
    ];
    body.body.unshift(...declarations);
  }
}

export function transformProps(programPath: NodePath<t.Program>, ctx: CompileContext): void {
  programPath.traverse({
    FunctionDeclaration(path) {
      transformFnProps(path, ctx);
    },
    FunctionExpression(path) {
      transformFnProps(path, ctx);
    },
    ArrowFunctionExpression(path) {
      transformFnProps(path, ctx);
    },
  });
}
