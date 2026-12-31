/**
 * Shared Babel AST predicates and traversal helpers.
 */
import * as t from '@babel/types';
import { isArray, isBoolean, isNull, isObject, isString } from '@estjs/shared';
import type { NodePath } from '@babel/core';

export type MemberLike = t.MemberExpression | t.OptionalMemberExpression;

export type FnPath = NodePath<
  t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression
>;

export function unwrapTSWrappers(expr: t.Expression): t.Expression {
  let current: t.Expression = expr;
  while (
    t.isTSAsExpression(current) ||
    t.isTSNonNullExpression(current) ||
    t.isTSSatisfiesExpression(current) ||
    t.isTSTypeAssertion(current) ||
    t.isParenthesizedExpression(current)
  ) {
    current = current.expression as t.Expression;
  }
  return current;
}

export function isMemberLike(node: t.Node | null | undefined): node is MemberLike {
  return t.isMemberExpression(node) || t.isOptionalMemberExpression(node);
}

export function isMemberAccessingProperty(node: MemberLike, propertyName: string): boolean {
  if (node.computed) {
    return t.isStringLiteral(node.property) && node.property.value === propertyName;
  }
  return t.isIdentifier(node.property) && node.property.name === propertyName;
}

export function isFunctionLike(node: t.Node | null | undefined): boolean {
  return (
    t.isFunctionExpression(node) ||
    t.isArrowFunctionExpression(node) ||
    t.isFunctionDeclaration(node)
  );
}

export function isStaticValue(node: t.Expression | string | boolean | null): boolean {
  if (isString(node) || isBoolean(node) || isNull(node)) return true;
  return (
    t.isStringLiteral(node) ||
    t.isNumericLiteral(node) ||
    t.isBooleanLiteral(node) ||
    t.isNullLiteral(node) ||
    t.isIdentifier(node, { name: 'undefined' })
  );
}

export function collectIdentifiers(node: t.Node, identifiers: Set<string>): void {
  if (t.isIdentifier(node)) {
    identifiers.add(node.name);
    return;
  }
  for (const key of Object.keys(node)) {
    const value = (node as any)[key];
    if (!isObject(value)) continue;
    if (isArray(value)) {
      for (const child of value) {
        if (child && isString(child.type)) {
          collectIdentifiers(child as t.Node, identifiers);
        }
      }
    } else if (isString(value.type)) {
      collectIdentifiers(value as unknown as t.Node, identifiers);
    }
  }
}

export function createValueAccess(object: t.Expression): t.MemberExpression {
  return t.memberExpression(object, t.identifier('value'));
}

export function isAlreadyValueAccess(path: any): boolean {
  let current = path;
  while (current?.parentPath) {
    const parent = current.parent;
    if (isMemberLike(parent) && parent.object === current.node) {
      return isMemberAccessingProperty(parent, 'value');
    }
    if (
      t.isParenthesizedExpression(parent) ||
      t.isTSAsExpression(parent) ||
      t.isTSNonNullExpression(parent) ||
      t.isTSSatisfiesExpression(parent) ||
      t.isTSTypeAssertion(parent)
    ) {
      current = current.parentPath;
      continue;
    }
    return false;
  }
  return false;
}

function returnsJSXValue(node: t.Node | null | undefined): boolean {
  if (!node) return false;
  if (t.isJSXElement(node) || t.isJSXFragment(node)) return true;
  if (t.isConditionalExpression(node)) {
    return returnsJSXValue(node.consequent) || returnsJSXValue(node.alternate);
  }
  if (t.isLogicalExpression(node)) {
    return returnsJSXValue(node.left) || returnsJSXValue(node.right);
  }
  if (t.isSequenceExpression(node)) {
    return returnsJSXValue(node.expressions.at(-1));
  }
  if (t.isArrayExpression(node)) {
    return node.elements.some((element) =>
      element && t.isExpression(element) ? returnsJSXValue(element) : false,
    );
  }
  if (t.isAssignmentExpression(node)) return returnsJSXValue(node.right);
  if (t.isAwaitExpression(node)) return returnsJSXValue(node.argument);
  if (
    t.isParenthesizedExpression(node) ||
    t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSTypeAssertion(node) ||
    t.isTSNonNullExpression(node)
  ) {
    return returnsJSXValue(node.expression);
  }
  return false;
}

export function checkHasJSXReturn(path: FnPath): boolean {
  if (path.isArrowFunctionExpression() && !t.isBlockStatement(path.node.body)) {
    return returnsJSXValue(path.node.body);
  }
  let found = false;
  path.traverse({
    ReturnStatement(returnPath) {
      if (returnsJSXValue(returnPath.node.argument)) {
        found = true;
        returnPath.stop();
      }
    },
    Function(functionPath) {
      if (functionPath.node !== path.node) functionPath.skip();
    },
  });
  return found;
}
