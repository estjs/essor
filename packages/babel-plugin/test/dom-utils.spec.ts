import * as babel from '@babel/core';
import traverse, { type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { describe, expect, it } from 'vitest';
import {
  type FnPath,
  checkHasJSXReturn,
  collectIdentifiers,
  createValueAccess,
  isAlreadyValueAccess,
  isFunctionLike,
  isMemberAccessingProperty,
  isMemberLike,
  isStaticValue,
  unwrapTSWrappers,
} from '../src/ast';
import { containsJSX, getJSXText } from '../src/text';

function identifierPath(code: string, name: string): NodePath<t.Identifier> {
  const ast = babel.parseSync(code, {
    sourceType: 'module',
    parserOpts: { plugins: ['typescript', 'jsx'], createParenthesizedExpressions: true },
  });
  if (!ast) throw new Error('Failed to parse test program');

  let result: NodePath<t.Identifier> | undefined;
  traverse(ast, {
    Identifier(path) {
      if (path.node.name === name) {
        result = path;
        path.stop();
      }
    },
  });
  if (!result) throw new Error(`Identifier ${name} not found`);
  return result;
}

describe('babel DOM AST and serialization utilities', () => {
  it('unwraps nested TypeScript and parenthesized expression wrappers', () => {
    const value = t.identifier('value');
    const wrapped = t.parenthesizedExpression(
      t.tsNonNullExpression(t.tsAsExpression(value, t.tsTypeReference(t.identifier('string')))),
    );
    expect(unwrapTSWrappers(wrapped)).toBe(value);
    expect(unwrapTSWrappers(t.identifier('plain'))).toMatchObject({ name: 'plain' });
  });

  it('recognizes regular and optional member expressions and their static properties', () => {
    const regular = t.memberExpression(t.identifier('model'), t.identifier('value'));
    const optional = t.optionalMemberExpression(
      t.identifier('model'),
      t.stringLiteral('value'),
      true,
      true,
    );
    expect(isMemberLike(regular)).toBe(true);
    expect(isMemberLike(optional)).toBe(true);
    expect(isMemberLike(null)).toBe(false);
    expect(isMemberLike(undefined)).toBe(false);
    expect(isMemberAccessingProperty(regular, 'value')).toBe(true);
    expect(isMemberAccessingProperty(optional, 'value')).toBe(true);
    expect(isMemberAccessingProperty(optional, 'other')).toBe(false);
    expect(
      isMemberAccessingProperty(
        t.memberExpression(t.identifier('model'), t.identifier('value'), true),
        'value',
      ),
    ).toBe(false);
  });

  it('classifies function-like nodes and static values', () => {
    expect(
      isFunctionLike(t.functionDeclaration(t.identifier('run'), [], t.blockStatement([]))),
    ).toBe(true);
    expect(isFunctionLike(t.functionExpression(null, [], t.blockStatement([])))).toBe(true);
    expect(isFunctionLike(t.arrowFunctionExpression([], t.blockStatement([])))).toBe(true);
    expect(isFunctionLike(t.identifier('run'))).toBe(false);
    expect(isFunctionLike(null)).toBe(false);

    for (const value of [
      'plain',
      true,
      null,
      t.stringLiteral('text'),
      t.numericLiteral(3),
      t.booleanLiteral(false),
      t.nullLiteral(),
      t.identifier('undefined'),
    ]) {
      expect(isStaticValue(value)).toBe(true);
    }
    expect(isStaticValue(t.identifier('dynamic'))).toBe(false);
    expect(isStaticValue(t.callExpression(t.identifier('read'), []))).toBe(false);
  });

  it('collects identifiers recursively and creates signal value access', () => {
    const expression = t.binaryExpression(
      '+',
      t.identifier('count'),
      t.memberExpression(t.identifier('model'), t.identifier('value')),
    );
    const identifiers = new Set<string>();
    collectIdentifiers(expression, identifiers);
    expect(identifiers).toEqual(new Set(['count', 'model', 'value']));

    expect(createValueAccess(t.identifier('count'))).toMatchObject({
      type: 'MemberExpression',
      object: { name: 'count' },
      property: { name: 'value' },
    });
  });

  it('detects direct and wrapped .value access without matching other members', () => {
    expect(isAlreadyValueAccess(identifierPath('const result = count.value;', 'count'))).toBe(true);
    expect(isAlreadyValueAccess(identifierPath("const result = count['value'];", 'count'))).toBe(
      true,
    );
    expect(isAlreadyValueAccess(identifierPath('const result = (count).value;', 'count'))).toBe(
      true,
    );
    expect(
      isAlreadyValueAccess(identifierPath('const result = (count as Signal).value;', 'count')),
    ).toBe(true);
    expect(isAlreadyValueAccess(identifierPath('const result = count.value!;', 'count'))).toBe(
      true,
    );
    expect(isAlreadyValueAccess(identifierPath('const result = count.other;', 'count'))).toBe(
      false,
    );
    expect(isAlreadyValueAccess(identifierPath('const result = count;', 'count'))).toBe(false);
  });
});

function functionPath(code: string): FnPath {
  const ast = babel.parseSync(code, {
    sourceType: 'module',
    parserOpts: { plugins: ['typescript', 'jsx'], createParenthesizedExpressions: true },
  });
  if (!ast) throw new Error('Failed to parse test program');

  let found:
    NodePath<t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression> | undefined;
  traverse(ast, {
    Function(path) {
      found = path as typeof found;
      path.stop();
    },
  });
  if (!found) throw new Error('Function not found');
  return found as FnPath;
}

describe('babel JSX text and return analysis', () => {
  it('preserves inline text while normalizing JSX line breaks and indentation', () => {
    expect(getJSXText('')).toBe('');
    expect(getJSXText('plain text')).toBe('plain text');
    expect(getJSXText('first\n  second')).toBe('first second');
    expect(getJSXText('\n\tfirst  \r\n    second\n')).toBe('first second');
    expect(getJSXText('   ')).toBe('   ');
  });

  it('detects JSX elements and fragments anywhere in an expression tree', () => {
    const element = t.jsxElement(
      t.jsxOpeningElement(t.jsxIdentifier('span'), [], false),
      t.jsxClosingElement(t.jsxIdentifier('span')),
      [t.jsxText('label')],
      false,
    );
    const fragment = t.jsxFragment(t.jsxOpeningFragment(), t.jsxClosingFragment(), [
      t.jsxText('child'),
    ]);

    expect(containsJSX(t.stringLiteral('plain'))).toBe(false);
    expect(containsJSX(element)).toBe(true);
    expect(containsJSX(t.arrowFunctionExpression([], fragment))).toBe(true);
  });

  it.each([
    ['direct JSX', 'const view = () => <div />;', true],
    ['conditional JSX', 'const view = () => ready ? <div /> : null;', true],
    ['logical JSX', 'const view = () => ready && <div />;', true],
    ['sequence JSX', 'const view = () => (trace(), <div />);', true],
    ['array JSX', 'const view = () => [null, <div />];', true],
    ['assignment JSX', 'const view = () => (target = <div />);', true],
    ['awaited JSX', 'const view = async () => await (<div />);', true],
    ['TypeScript wrappers', 'const view = () => (<div /> as JSX.Element)!;', true],
    ['fragment JSX', 'const view = () => <><span /></>;', true],
    ['non-JSX expression', 'const view = () => value;', false],
  ])('classifies %s', (_label, code, expected) => {
    expect(checkHasJSXReturn(functionPath(code))).toBe(expected);
  });

  it('finds JSX returned from a block and ignores nested function returns', () => {
    expect(
      checkHasJSXReturn(
        functionPath(
          'function view() { if (ready) return null; return condition ? <div /> : null; }',
        ),
      ),
    ).toBe(true);
    expect(
      checkHasJSXReturn(
        functionPath('function view() { const nested = () => <div />; return null; }'),
      ),
    ).toBe(false);
  });
});
