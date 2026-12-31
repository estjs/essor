/**
 * Pass 3: Scope-aware JSX `.map()` to `<For>` transform in 3 steps:
 *   1. Entry guard (non-raw-text JSX child, non-optional 1-arg `.map()`,
 *      direct JSX return, non-async/non-generator, not obvious non-array).
 *   2. Key extraction (preserve raw `(item, index)` params; strip root `key`).
 *   3. Safe Babel `scope.getBinding(name).referencePaths` rewrite (`item()` when
 *      keyed, `index()` when declared, shorthand `{ item }` -> `{ item: item() }`).
 */
import * as t from '@babel/types';
import { collectIdentifiers } from '../ast';
import { isWholeTextTag } from '../text';
import type { NodePath } from '@babel/core';

type Binding = NonNullable<ReturnType<NodePath['scope']['getBinding']>>;

type MapCallback = t.ArrowFunctionExpression | t.FunctionExpression;

function isRuntimeFor(path: NodePath): boolean {
  const binding = path.scope.getBinding('For');
  if (!binding) return true;
  const decl = binding.path.parentPath?.node;
  return (
    binding.kind === 'module' &&
    t.isImportDeclaration(decl) &&
    (decl.source.value === 'essor' || decl.source.value === 'essor/server')
  );
}

function isObviousNonArrayReceiver(expr: t.Expression): boolean {
  if (
    t.isObjectExpression(expr) ||
    t.isStringLiteral(expr) ||
    t.isNumericLiteral(expr) ||
    t.isBooleanLiteral(expr) ||
    t.isNullLiteral(expr) ||
    t.isTemplateLiteral(expr)
  ) {
    return true;
  }
  if (t.isNewExpression(expr) && t.isIdentifier(expr.callee)) {
    return expr.callee.name === 'Map' || expr.callee.name === 'Set' || expr.callee.name === 'Object';
  }
  return false;
}

function isInRawTextParent(path: NodePath): boolean {
  const parent = path.parentPath;
  if (!parent.isJSXElement()) return false;
  const name = parent.node.openingElement.name;
  return t.isJSXIdentifier(name) && isWholeTextTag(name.name.toLowerCase());
}

function getReturnedElement(node: t.Node): t.JSXElement | t.JSXFragment | null {
  if (t.isJSXElement(node) || t.isJSXFragment(node)) return node;
  if (t.isParenthesizedExpression(node)) return getReturnedElement(node.expression);
  if (t.isBlockStatement(node)) {
    let returnStmt: t.ReturnStatement | null = null;
    for (const stmt of node.body) {
      if (t.isReturnStatement(stmt)) {
        if (returnStmt || !stmt.argument) return null;
        returnStmt = stmt;
      } else if (!t.isVariableDeclaration(stmt)) {
        return null;
      }
    }
    if (returnStmt?.argument) return getReturnedElement(returnStmt.argument);
  }
  return null;
}

function findKeyAttribute(
  element: t.JSXElement,
): { index: number; expr: t.Expression | null } | null {
  const attrs = element.openingElement.attributes;
  const keyIdx = attrs.findIndex((attr) => t.isJSXAttribute(attr) && attr.name.name === 'key');
  if (keyIdx === -1) return null;
  const keyAttr = attrs[keyIdx] as t.JSXAttribute;
  if (t.isJSXExpressionContainer(keyAttr.value)) {
    if (t.isJSXEmptyExpression(keyAttr.value.expression)) return { index: keyIdx, expr: null };
    return { index: keyIdx, expr: keyAttr.value.expression };
  }
  if (t.isStringLiteral(keyAttr.value)) return { index: keyIdx, expr: keyAttr.value };
  if (!keyAttr.value) return { index: keyIdx, expr: t.booleanLiteral(true) };
  return { index: keyIdx, expr: null };
}

function peekKeyInfo(
  callback: MapCallback,
): { element: t.JSXElement; index: number; expr: t.Expression | null } | null {
  const targetElement = getReturnedElement(callback.body);
  if (!targetElement) return null;
  if (t.isJSXElement(targetElement)) {
    const found = findKeyAttribute(targetElement);
    return found ? { element: targetElement, ...found } : null;
  }
  const validChildren = targetElement.children.filter(
    (c) => t.isJSXElement(c) || (t.isJSXText(c) && c.value.trim() !== ''),
  );
  if (validChildren.length === 1 && t.isJSXElement(validChildren[0])) {
    const found = findKeyAttribute(validChildren[0]);
    return found ? { element: validChildren[0], ...found } : null;
  }
  return null;
}

function hasSideEffect(node: t.Node): boolean {
  let found = false;
  t.traverseFast(node, (desc) => {
    if (
      t.isCallExpression(desc) ||
      t.isOptionalCallExpression(desc) ||
      t.isNewExpression(desc) ||
      t.isAssignmentExpression(desc) ||
      t.isUpdateExpression(desc) ||
      t.isAwaitExpression(desc)
    ) {
      found = true;
      return t.traverseFast.stop;
    }
  });
  return found;
}

function collectKeyPrelude(
  callback: MapCallback,
  keyExpr: t.Expression,
): { prelude: t.Statement[]; unsafe: boolean } {
  const prelude: t.Statement[] = [];
  if (!t.isBlockStatement(callback.body)) return { prelude, unsafe: false };
  const allPrelude: t.Statement[] = [];
  for (const stmt of callback.body.body) {
    if (t.isReturnStatement(stmt)) break;
    allPrelude.push(stmt);
  }
  const needed = new Set<string>();
  collectIdentifiers(keyExpr, needed);
  for (let i = allPrelude.length - 1; i >= 0; i--) {
    const stmt = allPrelude[i];
    if (!t.isVariableDeclaration(stmt)) continue;
    const declared = new Set<string>();
    for (const decl of stmt.declarations) collectIdentifiers(decl.id, declared);
    let used = false;
    for (const name of declared) {
      if (needed.has(name)) {
        used = true;
        break;
      }
    }
    if (!used) continue;
    if (hasSideEffect(stmt)) return { prelude: [], unsafe: true };
    prelude.unshift(t.cloneNode(stmt, true));
    for (const name of declared) needed.delete(name);
    for (const decl of stmt.declarations) {
      if (decl.init) collectIdentifiers(decl.init, needed);
    }
  }
  return { prelude, unsafe: false };
}

function isInsideJSXOrClosure(refPath: NodePath, callbackPath: NodePath<MapCallback>): boolean {
  let cur: NodePath | null = refPath.parentPath;
  while (cur && cur !== callbackPath) {
    if (
      cur.isJSXElement() ||
      cur.isJSXFragment() ||
      cur.isArrowFunctionExpression() ||
      cur.isFunctionExpression() ||
      cur.isFunctionDeclaration()
    ) {
      return true;
    }
    cur = cur.parentPath;
  }
  return false;
}

function isInsideNode(refPath: NodePath, target: t.Node | null): boolean {
  if (!target) return false;
  let cur: NodePath | null = refPath;
  while (cur) {
    if (cur.node === target) return true;
    cur = cur.parentPath;
  }
  return false;
}

function validateRewriteBinding(
  binding: Binding | undefined,
  callbackPath: NodePath<MapCallback>,
  keyAttrNode: t.Node | null,
): NodePath[] | null {
  if (!binding) return null;
  if (binding.constantViolations.length > 0) return null;

  const isBlockBody = t.isBlockStatement(callbackPath.node.body);
  const refsToRewrite: NodePath[] = [];
  for (const refPath of binding.referencePaths) {
    if (isInsideNode(refPath, keyAttrNode)) continue;
    if (isBlockBody && !isInsideJSXOrClosure(refPath, callbackPath)) return null;
    refsToRewrite.push(refPath);
  }
  return refsToRewrite;
}

function rewriteRefPath(refPath: NodePath, name: string): void {
  const parent = refPath.parentPath;
  const call = t.callExpression(t.identifier(name), []);
  if (
    parent &&
    parent.isObjectProperty() &&
    parent.node.shorthand &&
    parent.node.value === refPath.node
  ) {
    parent.node.shorthand = false;
    refPath.replaceWith(call);
    return;
  }
  refPath.replaceWith(call);
}

export function transformMapToFor(programPath: NodePath<t.Program>): void {
  programPath.traverse({
    JSXExpressionContainer(path) {
      // Step 1: entry guards.
      if (!path.parentPath.isJSXElement() && !path.parentPath.isJSXFragment()) return;
      if (isInRawTextParent(path)) return;

      const expr = path.node.expression;
      if (!t.isCallExpression(expr) || expr.arguments.length !== 1) return;

      const { callee } = expr;
      if (
        !t.isMemberExpression(callee) ||
        callee.computed ||
        !t.isIdentifier(callee.property, { name: 'map' }) ||
        !t.isExpression(callee.object) ||
        isObviousNonArrayReceiver(callee.object)
      ) {
        return;
      }

      const callbackPath = path.get('expression.arguments.0') as NodePath;
      if (!callbackPath.isArrowFunctionExpression() && !callbackPath.isFunctionExpression()) return;
      const callback = callbackPath.node;
      if (callback.async || callback.generator || callback.params.length > 2) return;
      if (!isRuntimeFor(path)) return;
      if (!getReturnedElement(callback.body)) return;

      // Step 2: inspect `key` without mutating yet.
      const keyInfo = peekKeyInfo(callback);
      const keyExpr = keyInfo?.expr ?? null;
      const keyAttrNode = keyInfo
        ? keyInfo.element.openingElement.attributes[keyInfo.index]
        : null;

      let keyPrelude: t.Statement[] = [];
      if (keyExpr) {
        const collected = collectKeyPrelude(callback, keyExpr);
        if (collected.unsafe) return;
        keyPrelude = collected.prelude;
      }

      // Step 3: validate bindings that must be rewritten to accessors.
      const needsItemRewrite = !!keyExpr;
      const hasIndexParam = callback.params.length > 1;
      const pendingRewrites: Array<{ name: string; refs: NodePath[] }> = [];

      if (needsItemRewrite) {
        const itemParam = callback.params[0];
        if (!t.isIdentifier(itemParam)) return;
        const refs = validateRewriteBinding(
          callbackPath.scope.getBinding(itemParam.name),
          callbackPath,
          keyAttrNode,
        );
        if (!refs) return;
        pendingRewrites.push({ name: itemParam.name, refs });
      }

      if (hasIndexParam) {
        const indexParam = callback.params[1];
        if (!t.isIdentifier(indexParam)) return;
        const refs = validateRewriteBinding(
          callbackPath.scope.getBinding(indexParam.name),
          callbackPath,
          keyAttrNode,
        );
        if (!refs) return;
        pendingRewrites.push({ name: indexParam.name, refs });
      }

      // All checks passed — apply mutations cleanly.
      const forAttrs: (t.JSXAttribute | t.JSXSpreadAttribute)[] = [
        t.jsxAttribute(t.jsxIdentifier('each'), t.jsxExpressionContainer(callee.object)),
      ];

      if (keyExpr) {
        const keyBody =
          keyPrelude.length > 0
            ? t.blockStatement([...keyPrelude, t.returnStatement(t.cloneNode(keyExpr, true))])
            : t.cloneNode(keyExpr, true);

        forAttrs.push(
          t.jsxAttribute(
            t.jsxIdentifier('key'),
            t.jsxExpressionContainer(
              t.arrowFunctionExpression(
                callback.params.map((p) => t.cloneNode(p, true)),
                keyBody,
              ),
            ),
          ),
        );
      }

      if (keyInfo) {
        keyInfo.element.openingElement.attributes.splice(keyInfo.index, 1);
      }

      for (const { name, refs } of pendingRewrites) {
        for (const refPath of refs) {
          rewriteRefPath(refPath, name);
        }
      }

      path.replaceWith(
        t.jsxElement(
          t.jsxOpeningElement(t.jsxIdentifier('For'), forAttrs),
          t.jsxClosingElement(t.jsxIdentifier('For')),
          [t.jsxExpressionContainer(callback)],
        ),
      );
    },
  });
}
