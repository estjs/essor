/**
 * Pass 1: `$`-prefixed reactive binding transform.
 *
 * Turns `$`-prefixed bindings into `signal(init)` (or `shallowSignal(init)` when
 * provably primitive and never mutated with non-primitives, or `computed(fn)` for
 * `const $x = () => ...`), and rewrites reads/writes of `$x` to `$x.value`.
 */
import * as t from '@babel/types';
import { startsWith } from '@estjs/shared';
import { DEFAULT_SIGNAL_PREFIX } from '../constants';
import {
  type MemberLike,
  collectIdentifiers,
  createValueAccess,
  isAlreadyValueAccess,
  isFunctionLike,
  isMemberAccessingProperty,
  isMemberLike,
} from '../ast';
import type { NodePath } from '@babel/core';
import type { Binding } from '@babel/traverse';
import type { CompileContext } from '../context';

export function isSignal(name: string, ctx: CompileContext): boolean {
  const prefix = ctx.options.signalPrefix ?? DEFAULT_SIGNAL_PREFIX;
  return !!name && name.length > prefix.length && startsWith(name, prefix);
}

function stripSignalPrefix(name: string, ctx: CompileContext): string {
  const prefix = ctx.options.signalPrefix ?? DEFAULT_SIGNAL_PREFIX;
  return startsWith(name, prefix) ? name.slice(prefix.length) : name;
}

function isPlainBinding(path: NodePath<t.VariableDeclarator>): boolean {
  const declaration = path.parentPath;
  if (!declaration?.isVariableDeclaration()) return false;
  const parent = declaration.parentPath;
  return !!(parent?.isForStatement() && parent.node.init === declaration.node);
}

function isForInOrOfBinding(path: NodePath<t.VariableDeclarator>): boolean {
  const declaration = path.parentPath;
  const loop = declaration?.parentPath;
  return !!(
    declaration?.isVariableDeclaration() &&
    loop &&
    (loop.isForInStatement() || loop.isForOfStatement()) &&
    loop.node.left === declaration.node
  );
}

function isInsideJSXEventHandler(path: NodePath): boolean {
  const jsxAttr = path.findParent((p) => p.isJSXAttribute());
  if (!jsxAttr || !jsxAttr.isJSXAttribute()) return false;
  const nameNode = jsxAttr.node.name;
  return t.isJSXIdentifier(nameNode) && startsWith(nameNode.name, 'on');
}

function shouldProcessIdentifier(path: NodePath<t.Identifier>): boolean {
  const parentPath = path.parentPath;
  if (!parentPath) return false;

  const binding = path.scope.getBinding(path.node.name);
  if (binding?.kind === 'param' && isInsideJSXEventHandler(binding.path)) return false;

  const parent = parentPath.node;
  const node = path.node;
  if (binding?.identifier === node) return false;

  if (
    t.isVariableDeclarator(parent) ||
    t.isArrayPattern(parent) ||
    t.isObjectPattern(parent) ||
    t.isRestElement(parent) ||
    t.isImportSpecifier(parent) ||
    t.isImportDefaultSpecifier(parent) ||
    t.isImportNamespaceSpecifier(parent) ||
    t.isExportSpecifier(parent)
  ) {
    return false;
  }

  if (t.isFunctionDeclaration(parent) || t.isFunctionExpression(parent)) {
    if (parent.id === node || (parent.params as t.Node[]).includes(node)) return false;
  }
  if (t.isArrowFunctionExpression(parent) && (parent.params as t.Node[]).includes(node)) {
    return false;
  }
  if (t.isClassDeclaration(parent) && parent.id === node) return false;
  if (t.isObjectMethod(parent) || t.isClassMethod(parent)) return false;
  if (t.isObjectProperty(parent) && parent.key === node && !parent.computed) return false;
  if (t.isLabeledStatement(parent) && parent.label === node) return false;
  if ((t.isBreakStatement(parent) || t.isContinueStatement(parent)) && parent.label === node) {
    return false;
  }

  return true;
}

const RUNTIME_WRAPPERS = new Set([
  'signal',
  'shallowSignal',
  'computed',
  'reactive',
  'shallowReactive',
]);

function isAlreadyWrapped(init: t.Expression | null | undefined): boolean {
  if (!init || !t.isCallExpression(init) || !t.isIdentifier(init.callee)) return false;
  const name = init.callee.name;
  return (
    RUNTIME_WRAPPERS.has(name) ||
    startsWith(name, '_signal$') ||
    startsWith(name, '_shallowSignal$') ||
    startsWith(name, '_computed$') ||
    startsWith(name, '_reactive$') ||
    startsWith(name, '_shallowReactive$')
  );
}

function isReactiveWrapped(init: t.Expression | null | undefined): boolean {
  if (!init || !t.isCallExpression(init) || !t.isIdentifier(init.callee)) return false;
  const name = init.callee.name;
  return (
    name === 'reactive' ||
    name === 'shallowReactive' ||
    startsWith(name, '_reactive$') ||
    startsWith(name, '_shallowReactive$')
  );
}

function isShadowedRuntimeWrapper(
  path: NodePath<t.VariableDeclarator>,
  init: t.Expression | null,
): boolean {
  if (!t.isCallExpression(init) || !t.isIdentifier(init.callee)) return false;
  if (!RUNTIME_WRAPPERS.has(init.callee.name)) return false;
  const binding = path.scope.getBinding(init.callee.name);
  if (!binding) return false;
  const declaration = binding.path.parentPath;
  return !(
    declaration?.isImportDeclaration() &&
    ['essor', '@estjs/signals'].includes(String(declaration.node.source.value))
  );
}

function isAlreadyWrappedForPath(
  path: NodePath<t.VariableDeclarator>,
  init: t.Expression | null,
): boolean {
  return !isShadowedRuntimeWrapper(path, init) && isAlreadyWrapped(init);
}

function isPrimitiveExpr(expr: t.Node | null | undefined, selfName?: string): boolean {
  if (!expr) return false;
  if (
    t.isStringLiteral(expr) ||
    t.isNumericLiteral(expr) ||
    t.isBooleanLiteral(expr) ||
    t.isNullLiteral(expr) ||
    t.isBigIntLiteral(expr) ||
    t.isTemplateLiteral(expr)
  ) {
    return true;
  }
  if (t.isIdentifier(expr)) {
    return expr.name === 'undefined' || (selfName !== undefined && expr.name === selfName);
  }
  if (t.isUnaryExpression(expr)) {
    return (
      expr.operator === '!' ||
      expr.operator === '-' ||
      expr.operator === '+' ||
      expr.operator === '~' ||
      expr.operator === 'typeof' ||
      expr.operator === 'void'
    );
  }
  if (t.isBinaryExpression(expr)) {
    return (
      !t.isPrivateName(expr.left) &&
      expr.operator !== 'in' &&
      expr.operator !== 'instanceof' &&
      isPrimitiveExpr(expr.left, selfName) &&
      isPrimitiveExpr(expr.right, selfName)
    );
  }
  if (t.isLogicalExpression(expr)) {
    return isPrimitiveExpr(expr.left, selfName) && isPrimitiveExpr(expr.right, selfName);
  }
  if (t.isConditionalExpression(expr)) {
    return isPrimitiveExpr(expr.consequent, selfName) && isPrimitiveExpr(expr.alternate, selfName);
  }
  return false;
}

const PRIMITIVE_ASSIGN_OPS = new Set([
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '**=',
  '<<=',
  '>>=',
  '>>>=',
  '&=',
  '|=',
  '^=',
]);

function isUsedAsRefOrBindAttr(refPath: NodePath): boolean {
  const jsxAttr = refPath.findParent((p) => p.isJSXAttribute());
  if (!jsxAttr?.isJSXAttribute()) return false;
  const attrName = jsxAttr.node.name;
  if (t.isJSXIdentifier(attrName, { name: 'ref' })) return true;
  return t.isJSXNamespacedName(attrName) && attrName.namespace.name === 'bind';
}

function isNonPrimitiveValueWrite(refPath: NodePath, name: string): boolean {
  const parent = refPath.parentPath;
  if (
    !parent ||
    !isMemberLike(parent.node) ||
    parent.node.object !== refPath.node ||
    !isMemberAccessingProperty(parent.node, 'value')
  ) {
    return false;
  }
  const grandParent = parent.parentPath;
  if (!grandParent?.isAssignmentExpression() || grandParent.node.left !== parent.node) {
    return false;
  }
  const op = grandParent.node.operator;
  if (PRIMITIVE_ASSIGN_OPS.has(op)) return false;
  return !(op === '=' && isPrimitiveExpr(grandParent.node.right, name));
}

function isExportedBinding(path: NodePath<t.VariableDeclarator>, binding: Binding): boolean {
  if (path.parentPath?.parentPath?.isExportNamedDeclaration()) return true;
  for (const ref of binding.referencePaths) {
    if (ref.parentPath?.isExportSpecifier() || ref.parentPath?.isExportDefaultDeclaration()) {
      return true;
    }
  }
  return false;
}

/**
 * True when a `$` binding is initialized to a primitive literal, never exported,
 * never passed to `ref={...}` or `bind:*={...}`, and every mutation is provably primitive.
 */
function isProvablyPrimitiveSignal(
  path: NodePath<t.VariableDeclarator>,
  name: string,
  init: t.Expression | null | undefined,
): boolean {
  if (!init || !isPrimitiveExpr(init)) return false;
  const binding = path.scope.getBinding(name);
  if (!binding) return false;
  if (isExportedBinding(path, binding)) return false;

  for (const ref of binding.referencePaths) {
    if (isUsedAsRefOrBindAttr(ref) || isNonPrimitiveValueWrite(ref, name)) return false;
  }

  for (const violation of binding.constantViolations) {
    if (violation.isUpdateExpression()) continue;
    if (violation.isAssignmentExpression()) {
      const op = violation.node.operator;
      if (PRIMITIVE_ASSIGN_OPS.has(op)) continue;
      if (op === '=' && isPrimitiveExpr(violation.node.right, name)) continue;
    }
    return false;
  }

  return true;
}

function createRefRewriteVisitors(ctx: CompileContext) {
  const isCompilerImport = (node: t.Identifier): boolean => {
    for (const id of ctx.imports.getAll().values()) {
      if (id === node) return true;
    }
    return false;
  };
  const isNonSignalBinding = (path: NodePath, name: string): boolean => {
    const binding = path.scope.getBinding(name);
    if (!binding) return false;
    if (binding.kind === 'hoisted') return true;
    if (binding.path.isClassDeclaration() || binding.path.isCatchClause()) return true;
    if (binding.path.isVariableDeclarator()) {
      if (isPlainBinding(binding.path) || isForInOrOfBinding(binding.path)) return true;
      const declInit = binding.path.node.init ?? null;
      if (isAlreadyWrappedForPath(binding.path, declInit) && isReactiveWrapped(declInit)) {
        return true;
      }
    }
    return false;
  };
  return {
    AssignmentExpression(path: NodePath<t.AssignmentExpression>) {
      const { left } = path.node;
      if (
        !t.isIdentifier(left) ||
        !isSignal(left.name, ctx) ||
        isNonSignalBinding(path, left.name)
      ) {
        return;
      }
      path.node.left = createValueAccess(t.identifier(left.name));
    },
    UpdateExpression(path: NodePath<t.UpdateExpression>) {
      const { argument } = path.node;
      if (
        !t.isIdentifier(argument) ||
        !isSignal(argument.name, ctx) ||
        isNonSignalBinding(path, argument.name)
      ) {
        return;
      }
      path.node.argument = createValueAccess(t.identifier(argument.name));
    },
    Identifier(path: NodePath<t.Identifier>) {
      const { node, parent } = path;
      if (
        !isSignal(node.name, ctx) ||
        isCompilerImport(node) ||
        isNonSignalBinding(path, node.name)
      ) {
        return;
      }
      if (!shouldProcessIdentifier(path) || isAlreadyValueAccess(path)) return;
      if (isMemberLike(parent) && parent.property === node && !parent.computed) return;
      path.replaceWith(createValueAccess(t.identifier(node.name)));
      path.skip();
    },
  };
}

export function transformSignals(programPath: NodePath<t.Program>, ctx: CompileContext): void {
  let loweredDestructuring = false;
  const refVisitors = createRefRewriteVisitors(ctx);

  programPath.traverse({
    VariableDeclarator(path) {
      const { id, init } = path.node;
      if (isForInOrOfBinding(path)) {
        path.skip();
        return;
      }
      if (isPlainBinding(path)) return;
      if (t.isObjectPattern(id) || t.isArrayPattern(id)) {
        loweredDestructuring = transformDestructuring(path, ctx) || loweredDestructuring;
        return;
      }
      if (t.isIdentifier(id) && isSignal(id.name, ctx)) {
        if (isAlreadyWrappedForPath(path, init ?? null)) {
          return;
        }
        const isComputed =
          isFunctionLike(init) && (path.parent as t.VariableDeclaration).kind === 'const';
        const wrapper = isComputed
          ? 'computed'
          : isProvablyPrimitiveSignal(path, id.name, init)
            ? 'shallowSignal'
            : 'signal';
        path.node.init = t.callExpression(ctx.imports.get(wrapper), init ? [init] : []);
      }
    },
    ...refVisitors,
  });

  if (loweredDestructuring) {
    programPath.scope.crawl();
    programPath.traverse(refVisitors);
  }
}

function patternHasSignalBinding(node: t.Node, ctx: CompileContext): boolean {
  if (t.isIdentifier(node)) return isSignal(node.name, ctx);
  if (t.isObjectPattern(node)) {
    return node.properties.some((p) =>
      t.isRestElement(p)
        ? patternHasSignalBinding(p.argument, ctx)
        : patternHasSignalBinding(p.value, ctx),
    );
  }
  if (t.isArrayPattern(node)) {
    return node.elements.some((el) => el != null && patternHasSignalBinding(el, ctx));
  }
  if (t.isAssignmentPattern(node)) return patternHasSignalBinding(node.left, ctx);
  if (t.isRestElement(node)) return patternHasSignalBinding(node.argument, ctx);
  return false;
}

function isSignalSource(init: t.Expression, ctx: CompileContext): boolean {
  if (t.isIdentifier(init)) return isSignal(init.name, ctx);
  if (isMemberLike(init) && t.isIdentifier(init.object) && isSignal(init.object.name, ctx)) {
    return isMemberAccessingProperty(init as MemberLike, 'value');
  }
  return false;
}

function signalSourceBase(init: t.Expression, ctx: CompileContext): t.Expression {
  if (t.isIdentifier(init) && isSignal(init.name, ctx)) {
    return createValueAccess(t.identifier(init.name));
  }
  return t.cloneNode(init, true);
}

function transformDestructuring(
  path: NodePath<t.VariableDeclarator>,
  ctx: CompileContext,
): boolean {
  const { init, id } = path.node;
  const pattern = id as t.ObjectPattern | t.ArrayPattern;

  if (!init) {
    if (patternHasSignalBinding(pattern, ctx)) path.skip();
    return false;
  }
  if (!isSignalSource(init, ctx) && !patternHasSignalBinding(pattern, ctx)) return false;

  const declPath = path.parentPath;
  if (!declPath || !declPath.isVariableDeclaration()) return false;
  if (declPath.parentPath?.isForStatement()) {
    path.skip();
    return false;
  }

  const initIds = new Set<string>();
  collectIdentifiers(init, initIds);
  let initHasSignal = false;
  for (const idName of initIds) {
    if (isSignal(idName, ctx)) {
      initHasSignal = true;
      break;
    }
  }
  const needsTempSource =
    !initHasSignal && !isSignalSource(init, ctx) && !t.isIdentifier(init) && !isMemberLike(init);
  let base: t.Expression;
  const prefixDecls: t.VariableDeclarator[] = [];
  if (needsTempSource) {
    const tempId = ctx.uids.generate('src$');
    prefixDecls.push(t.variableDeclarator(tempId, t.cloneNode(init, true)));
    base = tempId;
  } else {
    base = signalSourceBase(init, ctx);
  }
  const declarators = [...prefixDecls, ...bindPattern(pattern, base, ctx)];
  const declaration = declPath.node;
  const index = declaration.declarations.indexOf(path.node);
  declaration.declarations.splice(index, 1, ...declarators);
  path.skip();
  return true;
}

function bindPattern(
  pattern: t.ObjectPattern | t.ArrayPattern,
  base: t.Expression,
  ctx: CompileContext,
): t.VariableDeclarator[] {
  return t.isObjectPattern(pattern)
    ? bindObjectPattern(pattern, base, ctx)
    : bindArrayPattern(pattern, base, ctx);
}

function bindObjectPattern(
  pattern: t.ObjectPattern,
  base: t.Expression,
  ctx: CompileContext,
): t.VariableDeclarator[] {
  const out: t.VariableDeclarator[] = [];
  const handledKeys: Array<{ key: t.Expression; computed: boolean }> = [];

  for (const prop of pattern.properties) {
    if (t.isRestElement(prop)) {
      out.push(buildObjectRest(prop, base, handledKeys, ctx));
      continue;
    }
    const { keyExpr, computed, target } = resolveObjectProp(prop, ctx);
    handledKeys.push({ key: t.cloneNode(keyExpr, true), computed });
    out.push(
      ...bindTarget(target, t.memberExpression(t.cloneNode(base, true), keyExpr, computed), ctx),
    );
  }
  return out;
}

function resolveObjectProp(
  prop: t.ObjectProperty,
  ctx: CompileContext,
): { keyExpr: t.Expression; computed: boolean; target: t.Node } {
  const target: t.Node = prop.value;
  const shorthandId = t.isAssignmentPattern(target) ? target.left : target;
  if (prop.shorthand && t.isIdentifier(shorthandId) && isSignal(shorthandId.name, ctx)) {
    return {
      keyExpr: t.identifier(stripSignalPrefix(shorthandId.name, ctx)),
      computed: false,
      target,
    };
  }
  if (prop.computed) return { keyExpr: prop.key as t.Expression, computed: true, target };
  return { keyExpr: prop.key as t.Expression, computed: !t.isIdentifier(prop.key), target };
}

function bindArrayPattern(
  pattern: t.ArrayPattern,
  base: t.Expression,
  ctx: CompileContext,
): t.VariableDeclarator[] {
  const out: t.VariableDeclarator[] = [];
  pattern.elements.forEach((el, i) => {
    if (el == null) return;
    if (t.isRestElement(el)) {
      const slice = t.callExpression(
        t.memberExpression(t.cloneNode(base, true), t.identifier('slice')),
        [t.numericLiteral(i)],
      );
      out.push(...bindTarget(el.argument, slice, ctx));
      return;
    }
    out.push(
      ...bindTarget(
        el,
        t.memberExpression(t.cloneNode(base, true), t.numericLiteral(i), true),
        ctx,
      ),
    );
  });
  return out;
}

function bindTarget(
  target: t.Node,
  access: t.Expression,
  ctx: CompileContext,
): t.VariableDeclarator[] {
  if (t.isAssignmentPattern(target)) {
    return bindTarget(target.left, applyDefaultValue(access, target.right as t.Expression), ctx);
  }
  if (t.isIdentifier(target)) {
    const value = isSignal(target.name, ctx)
      ? t.callExpression(ctx.imports.get('computed'), [t.arrowFunctionExpression([], access)])
      : access;
    return [t.variableDeclarator(t.identifier(target.name), value)];
  }
  if (t.isObjectPattern(target)) return bindObjectPattern(target, access, ctx);
  if (t.isArrayPattern(target)) return bindArrayPattern(target, access, ctx);
  return [t.variableDeclarator(target as any, access)];
}

function applyDefaultValue(access: t.Expression, def: t.Expression): t.Expression {
  return t.conditionalExpression(
    t.binaryExpression('===', t.cloneNode(access, true), t.identifier('undefined')),
    def,
    t.cloneNode(access, true),
  );
}

function buildObjectRest(
  rest: t.RestElement,
  base: t.Expression,
  handledKeys: Array<{ key: t.Expression; computed: boolean }>,
  ctx: CompileContext,
): t.VariableDeclarator {
  const omits = (target: t.RestElement['argument']): t.ObjectPattern =>
    t.objectPattern([
      ...handledKeys.map(({ key, computed }) =>
        t.objectProperty(key, ctx.uids.generate('_omit$'), computed),
      ),
      t.restElement(target),
    ]);

  const arg = rest.argument;
  if (t.isIdentifier(arg) && isSignal(arg.name, ctx)) {
    const inner = ctx.uids.generate('_rest');
    const body = t.blockStatement([
      t.variableDeclaration('const', [t.variableDeclarator(omits(inner), t.cloneNode(base, true))]),
      t.returnStatement(t.cloneNode(inner, true)),
    ]);
    return t.variableDeclarator(
      t.identifier(arg.name),
      t.callExpression(ctx.imports.get('computed'), [t.arrowFunctionExpression([], body)]),
    );
  }
  return t.variableDeclarator(omits(arg), t.cloneNode(base, true));
}
