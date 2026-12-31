// @vitest-environment node

import * as babel from '@babel/core';
import { types as t } from '@babel/core';
import generate from '@babel/generator';
import traverse, { type NodePath } from '@babel/traverse';
import { describe, expect, it } from 'vitest';
import { escapeHTML } from '@estjs/shared';
import { createContext } from '../src/context';
import { buildComponentProps, generateClient, getDynamicAnchorKind } from '../src/generate/client';
import { generateServer } from '../src/generate/server';
import {
  componentReference,
  propKey,
  serializeStaticAttrs,
  winningAttr,
} from '../src/generate/shared';
import type {
  CompileContext,
  CompileMode,
  IRElement,
  IRNode,
  IRProps,
  IRStaticProp,
} from '../src/types';

function programPath(source = 'const seed = 0;'): NodePath<t.Program> {
  const ast = babel.parseSync(source, {
    sourceType: 'module',
    parserOpts: { plugins: ['jsx', 'typescript'] },
  });
  if (!ast) throw new Error('failed to parse generator fixture');

  let result: NodePath<t.Program> | undefined;
  traverse(ast, {
    Program(path) {
      result = path;
      path.stop();
    },
  });
  if (!result) throw new Error('program path not found');
  return result;
}

function context(mode: CompileMode, options: Record<string, unknown> = {}): CompileContext {
  return createContext(programPath(), `generator-${mode}.tsx`, { mode, ...options });
}

function expr(code: string): t.Expression {
  const ast = babel.parseSync(`const __expr = ${code};`, {
    sourceType: 'module',
    parserOpts: { plugins: ['jsx', 'typescript'] },
  });
  if (!ast) throw new Error('failed to parse expression fixture');
  const declaration = ast.program.body[0];
  if (!t.isVariableDeclaration(declaration) || !declaration.declarations[0]?.init) {
    throw new Error('expression fixture did not produce an initializer');
  }
  return declaration.declarations[0].init as t.Expression;
}

function text(value: string): IRNode {
  return { type: 'text', value, isStatic: true };
}

function dynamic(code: string): IRNode {
  return { type: 'expression', node: expr(code), isSignal: false };
}

function props(overrides: Partial<IRProps> = {}): IRProps {
  return {
    static: [],
    dynamic: [],
    events: [],
    ref: null,
    spreads: [],
    binds: [],
    ...overrides,
  };
}

function element(
  tag: string,
  children: IRNode[] = [],
  overrides: Partial<IRElement> = {},
): IRElement {
  return {
    type: 'element',
    tag,
    props: props(),
    children,
    isSVG: tag === 'svg' || tag === 'path',
    isComponent: /^[A-Z]/.test(tag),
    isDynamic: false,
    ...overrides,
  };
}

function rendered(node: t.Expression): string {
  return generate(node).code;
}

function staticProp(
  name: string,
  value: IRStaticProp['value'],
  order: number,
  isOverridden = false,
): IRStaticProp {
  return { name, value, order, isOverridden };
}

function dynamicProp(name: string, value: t.Expression, order: number) {
  return { name, value, order };
}

describe('shared Babel generator helpers', () => {
  it('escapes attribute strings and serializes static props in a stable order', () => {
    expect(escapeHTML('a&b')).toBe('a&amp;b');
    expect(
      serializeStaticAttrs(
        [
          staticProp('id', t.stringLiteral('a&b'), 0),
          staticProp('className', t.stringLiteral('first'), 1),
          staticProp('class', t.stringLiteral('second'), 2),
          staticProp('title', t.numericLiteral(3), 3),
          staticProp('disabled', t.booleanLiteral(true), 4),
          staticProp('hidden', t.booleanLiteral(false), 5),
          staticProp('aria-expanded', t.booleanLiteral(false), 6),
          staticProp('data-ready', t.booleanLiteral(true), 7),
          staticProp('ignored', t.nullLiteral(), 8),
          staticProp('ignored-too', t.identifier('value'), 9),
          staticProp('skipped', t.stringLiteral('x'), 10),
          staticProp('overridden', t.stringLiteral('x'), 11, true),
        ],
        (name) => name === 'skipped',
      ),
    ).toBe(
      ' class="first second" id="a&amp;b" title="3" disabled aria-expanded="false" data-ready="true"',
    );
  });

  it('creates safe prop keys and component references', () => {
    expect(propKey('value')).toMatchObject({ type: 'Identifier', name: 'value' });
    expect(propKey('aria-label')).toMatchObject({ type: 'StringLiteral', value: 'aria-label' });
    expect(propKey('__proto__')).toMatchObject({ type: 'StringLiteral', value: '__proto__' });

    const ctx = {
      imports: { get: (name: string) => t.identifier(`_${name}`) },
    } as unknown as CompileContext;
    expect(componentReference(element('UI.Button'), ctx)).toMatchObject({
      type: 'MemberExpression',
      object: { name: 'UI' },
      property: { name: 'Button' },
    });
    expect(componentReference(element('For', [], { importName: 'For' }), ctx)).toMatchObject({
      name: '_For',
    });
  });

  it('clones the last winning attribute value', () => {
    const first = t.stringLiteral('old');
    const last = t.identifier('dynamic');
    const ir = element('div', [], {
      props: props({
        static: [staticProp('title', first, 0), staticProp('id', t.stringLiteral('id'), 2)],
        dynamic: [
          { name: 'title', value: last, order: 1 },
          { name: 'class', value: t.stringLiteral('x'), order: 3 },
        ],
      }),
    });

    const winner = winningAttr(ir, 'title');
    expect(winner).toMatchObject({ name: 'dynamic' });
    expect(winner).not.toBe(last);
    expect(winningAttr(ir, 'missing')).toBeNull();
  });
});

describe('generator edge contracts', () => {
  it('classifies dynamic-anchor variants', () => {
    const children = [dynamic('value'), element('span', [text('next')])];
    expect(getDynamicAnchorKind(children, 0, 'server')).toBe('comment');
    expect(getDynamicAnchorKind(children, 0, 'hydrate')).toBe('comment');
    expect(getDynamicAnchorKind(children, 0, 'client')).toBe('comment');
    expect(getDynamicAnchorKind([dynamic('value')], 0, 'server')).toBe('tail');
    expect(getDynamicAnchorKind([text('before'), dynamic('value')], 1, 'server')).toBe('comment');
  });

  it('generates self-closing, whole-text, component, For, and hydration trees', () => {
    const staticTree = element('section', [element('img')], {
      props: props({ static: [staticProp('title', t.stringLiteral('hoisted'), 0)] }),
    });
    const hoistContext = context('client');
    const first = rendered(generateClient(staticTree, hoistContext));
    const second = rendered(generateClient(staticTree, hoistContext));
    expect(first).toBe(second);
    expect(hoistContext.templates.getAll()).toHaveLength(1);

    const childComponent = element('Card', [text('child'), dynamic('item')], {
      isComponent: true,
      props: props({
        static: [staticProp('tone', t.stringLiteral('quiet'), 0)],
        dynamic: [dynamicProp('title', expr('item.label'), 1)],
        spreads: [{ value: expr('extra'), order: 2 }],
      }),
    });
    const loop = element('For', [dynamic('(item) => <li>{item.label}</li>')], {
      isComponent: true,
      importName: 'For',
      props: props({
        dynamic: [
          dynamicProp('each', expr('items'), 0),
          dynamicProp('key', expr('(item) => item.id'), 1),
          dynamicProp('fallback', expr("'empty'"), 2),
        ],
        static: [staticProp('mode', t.stringLiteral('keyed'), 3)],
      }),
    });
    const root = element(
      'div',
      [
        text('prefix'),
        element('img'),
        dynamic('value'),
        childComponent,
        loop,
        element('script', [text('if (a < b) '), dynamic('payload')]),
      ],
      {
        fullyStatic: false,
        props: props({
          static: [
            staticProp('id', t.stringLiteral('root'), 0),
            staticProp('data-after', t.stringLiteral('yes'), 9),
          ],
          dynamic: [
            dynamicProp('class', expr('className'), 3),
            dynamicProp('style', expr('styleValue'), 4),
            dynamicProp('title', expr('title'), 5),
          ],
          events: [
            { name: 'onClick', handler: expr('handleClick'), order: 6 },
            { name: 'onFocus', handler: expr('handleFocus'), order: 7 },
          ],
          ref: { value: expr('refTarget'), order: 8 },
          binds: [
            {
              name: 'value',
              value: t.arrayExpression([
                expr('model'),
                t.objectExpression([
                  t.objectProperty(t.identifier('trim'), t.booleanLiteral(true)),
                ]),
              ]),
              order: 10,
            },
          ],
          spreads: [{ value: expr('rest'), order: 2 }],
        }),
      },
    );

    const clientOutput = rendered(generateClient(root, context('client')));
    expect(clientOutput).toContain('memoEffect');
    expect(clientOutput).toContain('insert');
    expect(clientOutput).toContain('For');

    const hydrateContext = context('hydrate');
    const hydrateOutput = rendered(generateClient(root, hydrateContext));
    expect(hydrateOutput).toContain('getNextMarker');
    expect(hydrateContext.imports.has('getRenderedElement')).toBe(true);

    const forWithPrelude = element(
      'For',
      [dynamic('(item) => { const label = item.label; return <b>{label}</b>; }')],
      {
        isComponent: true,
        importName: 'For',
        props: props({ dynamic: [dynamicProp('each', expr('items'), 0)] }),
      },
    );
    expect(rendered(generateClient(forWithPrelude, context('client')))).toContain('label');

    // Static prop before spread + whole-text child on element exercises client-template branches.
    const spreadAndWholeText = element('div', [element('style', [text('a { color: blue }')])], {
      props: props({
        static: [staticProp('id', t.stringLiteral('s'), 0)],
        spreads: [{ value: expr('attrs'), order: 1 }],
      }),
    });
    expect(rendered(generateClient(spreadAndWholeText, context('client')))).toContain('attrs');
  });

  it('builds component props with getters, string keys, children, and spread segments', () => {
    const node = element('Widget', [text('child')], {
      isComponent: true,
      props: props({
        static: [staticProp('data-value', t.stringLiteral('static'), 0)],
        dynamic: [
          dynamicProp('title', expr('title'), 1),
          dynamicProp('onClick', expr('onClick'), 2),
        ],
        spreads: [{ value: expr('rest'), order: 3 }],
      }),
    });
    const output = rendered(
      buildComponentProps(node, {
        dynamicPropsAsGetters: true,
        forceStringLiteralKeys: false,
        renderedChildren: [t.stringLiteral('child')],
        ctx: context('client'),
      }),
    );
    expect(output).toContain('data-value');
    expect(output).toContain('get title');
    expect(output).toContain('onClick');
    expect(output).toContain('Object.assign');
  });

  it('serializes SSR selects, text-only elements, raw text, binds, spreads, and fragments', () => {
    const selectedOption = element('option', [text('essor')], {
      props: props({
        static: [staticProp('value', t.stringLiteral('essor'), 0)],
        dynamic: [dynamicProp('selected', expr('isSelected'), 1)],
      }),
    });
    const textOnlyOption = element('option', [text('fallback-label')]);
    const select = element(
      'select',
      [
        selectedOption,
        textOnlyOption,
        dynamic('extra'),
        element('Card', [text('card')], { isComponent: true }),
      ],
      {
        props: props({
          binds: [
            {
              name: 'value',
              value: t.arrayExpression([expr('selected'), t.objectExpression([])]),
              order: 0,
            },
          ],
        }),
      },
    );
    expect(rendered(generateServer(select, context('server')))).toContain('withSSRSelectValue');

    const styleCtx = context('server');
    const staticStyleBox = element('div', [element('style', [text('a { color: red }')])]);
    expect(rendered(generateServer(staticStyleBox, styleCtx))).toContain('_ssr$');
    expect(styleCtx.templates.getAllArrays()[0]?.parts.join('')).toContain('a { color: red }');

    const unboundSelect = element('select', [
      element('option', [text('one')], {
        props: props({
          static: [staticProp('value', t.stringLiteral('one'), 0)],
          dynamic: [dynamicProp('selected', expr('flag'), 1)],
        }),
      }),
    ]);
    expect(rendered(generateServer(unboundSelect, context('server')))).toContain('ssrAttr');

    const textarea = element('textarea', [text('ignored')], {
      props: props({
        dynamic: [
          dynamicProp('value', expr('textValue'), 0),
          dynamicProp('style', expr('styleObj'), 1),
          { name: 'id', value: expr('ignored'), order: 2, isOverridden: true },
        ],
      }),
    });
    const textareaOutput = rendered(generateServer(textarea, context('server')));
    expect(textareaOutput).toContain('ssrTextValue');
    expect(textareaOutput).toContain('ssrStyle');

    const textOnly = element('title', [text('prefix'), dynamic('titleValue')], {
      props: props({
        dynamic: [dynamicProp('textContent', expr('content'), 0)],
      }),
    });
    expect(rendered(generateServer(textOnly, context('server')))).toContain('ssrTextContent');

    const textContentElement = element('div', [text('ignored')], {
      props: props({ dynamic: [dynamicProp('textContent', expr('content'), 0)] }),
    });
    expect(rendered(generateServer(textContentElement, context('server')))).toContain(
      'ssrTextContentValue',
    );
    expect(
      rendered(
        generateServer(element('style', [text('a < b'), dynamic('css')]), context('server')),
      ),
    ).toContain('ssrTextContent');

    const input = element('input', [], {
      props: props({
        static: [staticProp('value', t.stringLiteral('own-value'), 0)],
        binds: [
          {
            name: 'checked',
            value: t.arrayExpression([
              expr('checked'),
              t.objectExpression([t.objectProperty(t.identifier('lazy'), t.booleanLiteral(true))]),
            ]),
            order: 1,
          },
        ],
        spreads: [{ value: expr('attrs'), order: 2 }],
      }),
    });
    expect(rendered(generateServer(input, context('server')))).toContain('ssrBind');

    const forNode = element(
      'For',
      [dynamic('(item) => { const label = item.label; return <span>{label}</span>; }')],
      {
        isComponent: true,
        importName: 'For',
        props: props({
          dynamic: [
            dynamicProp('each', expr('items'), 0),
            dynamicProp('key', expr('(item) => item.id'), 1),
          ],
          spreads: [{ value: expr('forProps'), order: 2 }],
        }),
      },
    );
    expect(rendered(generateServer(forNode, context('server')))).toContain('Object.assign');

    const fragments: IRNode[] = [
      { type: 'fragment', children: [text('one')] },
      { type: 'fragment', children: [text('one'), text('two')] },
    ];
    expect(rendered(generateServer(fragments[0], context('server')))).toContain('one');
    expect(rendered(generateServer(fragments[1], context('server')))).toContain('two');
  });
});
