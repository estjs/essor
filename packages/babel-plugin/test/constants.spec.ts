import * as t from '@babel/types';
import { describe, expect, it } from 'vitest';
import { CANNOT_EVALUATE, evaluateConstant } from '../src/eval';

describe('compile-time constant evaluation', () => {
  it('evaluates primitive literals and caches values including undefined', () => {
    const expressions = [
      [t.stringLiteral('text'), 'text'],
      [t.numericLiteral(3), 3],
      [t.booleanLiteral(false), false],
      [t.nullLiteral(), null],
      [t.identifier('undefined'), undefined],
    ] as const;

    for (const [expression, expected] of expressions) {
      expect(evaluateConstant(expression)).toBe(expected);
      expect(evaluateConstant(expression)).toBe(expected);
    }
  });

  it('evaluates supported unary operators and rejects unknown or dynamic operands', () => {
    const cases: Array<[t.UnaryExpression, unknown]> = [
      [t.unaryExpression('!', t.booleanLiteral(false)), true],
      [t.unaryExpression('-', t.numericLiteral(2)), -2],
      [t.unaryExpression('+', t.numericLiteral(2)), 2],
      [t.unaryExpression('~', t.numericLiteral(2)), -3],
      [t.unaryExpression('void', t.numericLiteral(2)), undefined],
      [t.unaryExpression('typeof', t.stringLiteral('value')), 'string'],
      [t.unaryExpression('delete', t.numericLiteral(2), true), CANNOT_EVALUATE],
      [t.unaryExpression('-', t.identifier('dynamic')), CANNOT_EVALUATE],
    ];

    for (const [expression, expected] of cases) {
      expect(evaluateConstant(expression)).toBe(expected);
    }
  });

  it('evaluates BigInt arithmetic and safely rejects invalid numeric operations', () => {
    expect(evaluateConstant(t.unaryExpression('-', t.bigIntLiteral(5n)))).toBe(-5n);
    expect(
      evaluateConstant(t.binaryExpression('+', t.bigIntLiteral(5n), t.bigIntLiteral(3n))),
    ).toBe(8n);
    expect(evaluateConstant(t.unaryExpression('+', t.bigIntLiteral(5n)))).toBe(CANNOT_EVALUATE);
    expect(
      evaluateConstant(t.binaryExpression('+', t.bigIntLiteral(5n), t.numericLiteral(3))),
    ).toBe(CANNOT_EVALUATE);
  });

  it('evaluates supported binary and logical operators', () => {
    const left = t.numericLiteral(6);
    const right = t.numericLiteral(3);
    const cases: Array<[t.Expression, unknown]> = [
      [t.binaryExpression('+', left, right), 9],
      [t.binaryExpression('-', left, right), 3],
      [t.binaryExpression('*', left, right), 18],
      [t.binaryExpression('/', left, right), 2],
      [t.binaryExpression('%', left, right), 0],
      [t.binaryExpression('==', left, t.stringLiteral('6')), true],
      [t.binaryExpression('===', left, t.stringLiteral('6')), false],
      [t.binaryExpression('!=', left, t.stringLiteral('6')), false],
      [t.binaryExpression('!==', left, t.stringLiteral('6')), true],
      [t.binaryExpression('<', left, right), false],
      [t.binaryExpression('>', left, right), true],
      [t.binaryExpression('<=', left, right), false],
      [t.binaryExpression('>=', left, right), true],
      [t.logicalExpression('&&', left, right), 3],
      [t.logicalExpression('||', left, right), 6],
      [t.logicalExpression('??', left, right), CANNOT_EVALUATE],
      [t.binaryExpression('+', t.identifier('dynamic'), right), CANNOT_EVALUATE],
    ];

    for (const [expression, expected] of cases) {
      expect(evaluateConstant(expression)).toBe(expected);
    }
  });

  it('evaluates either branch of constant conditionals and rejects dynamic tests', () => {
    expect(
      evaluateConstant(
        t.conditionalExpression(
          t.booleanLiteral(true),
          t.stringLiteral('yes'),
          t.stringLiteral('no'),
        ),
      ),
    ).toBe('yes');
    expect(
      evaluateConstant(
        t.conditionalExpression(
          t.booleanLiteral(false),
          t.stringLiteral('yes'),
          t.stringLiteral('no'),
        ),
      ),
    ).toBe('no');
    expect(
      evaluateConstant(
        t.conditionalExpression(t.identifier('dynamic'), t.numericLiteral(1), t.numericLiteral(2)),
      ),
    ).toBe(CANNOT_EVALUATE);
  });

  it('evaluates template literals and rejects dynamic substitutions', () => {
    expect(
      evaluateConstant(
        t.templateLiteral([t.templateElement({ raw: 'plain', cooked: 'plain' }, true)], []),
      ),
    ).toBe('plain');
    expect(
      evaluateConstant(
        t.templateLiteral(
          [
            t.templateElement({ raw: 'count=', cooked: 'count=' }, false),
            t.templateElement({ raw: '!', cooked: '!' }, true),
          ],
          [t.numericLiteral(4)],
        ),
      ),
    ).toBe('count=4!');
    expect(
      evaluateConstant(
        t.templateLiteral(
          [
            t.templateElement({ raw: '', cooked: '' }, false),
            t.templateElement({ raw: '', cooked: '' }, true),
          ],
          [t.identifier('dynamic')],
        ),
      ),
    ).toBe(CANNOT_EVALUATE);
  });

  it('evaluates arrays and objects while rejecting holes, spreads, methods, and computed keys', () => {
    expect(
      evaluateConstant(t.arrayExpression([t.numericLiteral(1), t.stringLiteral('two')])),
    ).toEqual([1, 'two']);
    expect(evaluateConstant(t.arrayExpression([null]))).toBe(CANNOT_EVALUATE);
    expect(evaluateConstant(t.arrayExpression([t.spreadElement(t.identifier('items'))]))).toBe(
      CANNOT_EVALUATE,
    );
    expect(evaluateConstant(t.arrayExpression([t.identifier('dynamic')]))).toBe(CANNOT_EVALUATE);

    const object = t.objectExpression([
      t.objectProperty(t.identifier('name'), t.stringLiteral('essor')),
      t.objectProperty(t.stringLiteral('count'), t.numericLiteral(2)),
      t.objectProperty(t.numericLiteral(3), t.booleanLiteral(true)),
    ]);
    expect(evaluateConstant(object)).toEqual({ 'name': 'essor', 'count': 2, '3': true });
    expect(
      evaluateConstant(
        t.objectExpression([
          t.objectProperty(t.identifier('name'), t.stringLiteral('essor'), true),
        ]),
      ),
    ).toBe(CANNOT_EVALUATE);
    expect(
      evaluateConstant(
        t.objectExpression([t.objectProperty(t.identifier('name'), t.identifier('dynamic'))]),
      ),
    ).toBe(CANNOT_EVALUATE);
    expect(evaluateConstant(t.objectExpression([t.spreadElement(t.identifier('props'))]))).toBe(
      CANNOT_EVALUATE,
    );
    expect(
      evaluateConstant(
        t.objectExpression([
          t.objectMethod('method', t.identifier('run'), [], t.blockStatement([])),
        ]),
      ),
    ).toBe(CANNOT_EVALUATE);
    expect(
      evaluateConstant(
        t.objectExpression([t.objectProperty(t.stringLiteral(''), t.numericLiteral(1))]),
      ),
    ).toBe(CANNOT_EVALUATE);
  });

  it('returns the sentinel for expressions outside its safe evaluation subset', () => {
    expect(evaluateConstant(t.thisExpression())).toBe(CANNOT_EVALUATE);
    expect(
      evaluateConstant(
        t.binaryExpression(
          'in',
          t.privateName(t.identifier('field')) as unknown as t.Expression,
          t.identifier('value'),
        ),
      ),
    ).toBe(CANNOT_EVALUATE);
  });
});
