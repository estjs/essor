import * as babel from '@babel/core';
import traverse, { type NodePath } from '@babel/traverse';
import { describe, expect, it } from 'vitest';
import { createContext } from '../src/context';
import { parseJSX } from '../src/parse';
import type * as t from '@babel/types';
import type { CompileMode, IRElement, IRNode } from '../src/types';

type JSXPath = NodePath<t.JSXElement | t.JSXFragment>;

function firstJSXPath(code: string): { programPath: NodePath<t.Program>; path: JSXPath } {
  const ast = babel.parseSync(code, {
    sourceType: 'module',
    parserOpts: { plugins: ['jsx', 'typescript'] },
  });
  if (!ast) throw new Error('Failed to parse JSX test program');

  let programPath: NodePath<t.Program> | undefined;
  let jsxPath: JSXPath | undefined;
  traverse(ast, {
    Program(path) {
      programPath = path;
    },
    JSXElement(path) {
      if (!jsxPath) jsxPath = path;
    },
    JSXFragment(path) {
      if (!jsxPath) jsxPath = path;
    },
  });
  if (!programPath || !jsxPath) throw new Error('Expected program and JSX paths');
  return { programPath, path: jsxPath };
}

function parseFirst(code: string, mode: CompileMode = 'client') {
  const { programPath, path } = firstJSXPath(code);
  const ctx = createContext(programPath, 'parse.spec.tsx', { mode });
  return { ir: parseJSX(path.node, ctx, false, path), ctx, path };
}

function asElement(node: IRNode): IRElement {
  if (node.type !== 'element') throw new Error(`Expected element IR, got ${node.type}`);
  return node;
}

describe('jSX to IR parser', () => {
  it('parses member and namespaced tags and carries SVG namespace through descendants', () => {
    const member = asElement(parseFirst('const view = <UI.Button aria:label="Save" />;').ir);
    expect(member.tag).toBe('UI.Button');
    expect(member.isComponent).toBe(true);
    expect(member.props.static[0]).toMatchObject({ name: 'aria:label', value: { value: 'Save' } });

    const svg = asElement(
      parseFirst('const view = <svg><circle /><foreignObject><div /></foreignObject></svg>;').ir,
    );
    expect(svg.isSVG).toBe(true);
    expect(asElement(svg.children[0]).isSVG).toBe(true);
    const foreignObject = asElement(svg.children[1]);
    expect(foreignObject.isSVG).toBe(true);
    expect(asElement(foreignObject.children[0]).isSVG).toBe(false);
  });

  it('resolves universal builtins and respects local or foreign module bindings', () => {
    const imported = asElement(
      parseFirst("import { For } from 'essor'; const view = <For each={items} />;").ir,
    );
    expect(imported.importName).toBe('For');

    const foreignImport = asElement(
      parseFirst("import { For } from 'other'; const view = <For each={items} />;").ir,
    );
    expect(foreignImport.importName).toBeUndefined();

    const local = asElement(parseFirst('const For = () => null; const view = <For />;').ir);
    expect(local.importName).toBeUndefined();

    const universalShow = asElement(parseFirst('const view = <Show />;', 'client').ir);
    expect(universalShow.importName).toBe('Show');
    expect(asElement(parseFirst('const view = <Show />;', 'server').ir).importName).toBe('Show');
  });

  it('classifies native static, dynamic, event, ref, binding, and spread props', () => {
    const { ir, ctx } = parseFirst(`
      const view = <input
        title={'hello'}
        data-count={1 + 2}
        aria-hidden={false}
        style={{ color: 'red', fontSize: 12 }}
        disabled
        className={className}
        onClick={handleClick}
        ref={elementRef}
        bind:value={model}
        {...rest}
      />;
    `);
    const input = asElement(ir);

    expect(input.props.static).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'title',
          value: { type: 'StringLiteral', value: 'hello' },
        }),
        expect.objectContaining({
          name: 'data-count',
          value: { type: 'StringLiteral', value: '3' },
        }),
        expect.objectContaining({
          name: 'aria-hidden',
          value: { type: 'BooleanLiteral', value: false },
        }),
        expect.objectContaining({
          name: 'style',
          value: { type: 'StringLiteral', value: 'color:red;font-size:12' },
        }),
        expect.objectContaining({
          name: 'disabled',
          value: { type: 'BooleanLiteral', value: true },
        }),
      ]),
    );
    expect(input.props.dynamic).toEqual([expect.objectContaining({ name: 'className' })]);
    expect(input.props.events).toEqual([expect.objectContaining({ name: 'onClick' })]);
    expect(input.props.ref?.value).toMatchObject({ name: 'elementRef' });
    expect(input.props.binds).toEqual([expect.objectContaining({ name: 'value' })]);
    expect(input.props.spreads).toHaveLength(1);
    expect(ctx.delegatedEvents?.has('click')).toBe(true);
  });

  it('serializes constant style bindings and leaves mutable or dynamic style values dynamic', () => {
    const constant = asElement(
      parseFirst(
        'const styles = { color: "red", marginTop: 2 }; const view = <div style={styles} />;',
      ).ir,
    );
    expect(constant.props.static).toEqual([
      expect.objectContaining({
        name: 'style',
        value: { type: 'StringLiteral', value: 'color:red;margin-top:2' },
      }),
    ]);

    const mutable = asElement(
      parseFirst('let styles = getStyles(); const view = <div style={styles} />;').ir,
    );
    expect(mutable.props.dynamic).toEqual([expect.objectContaining({ name: 'style' })]);

    const dynamicStyle = asElement(parseFirst('const view = <div style={{ color }} />;').ir);
    expect(dynamicStyle.props.dynamic).toEqual([expect.objectContaining({ name: 'style' })]);
  });

  it('marks earlier duplicate native props as overridden while preserving source order', () => {
    const input = asElement(
      parseFirst('const view = <input id="first" id={currentId} id="last" />;').ir,
    );
    expect(input.props.static.map((prop) => [prop.order, prop.isOverridden])).toEqual([
      [0, true],
      [2, undefined],
    ]);
    expect(input.props.dynamic).toEqual([
      expect.objectContaining({ name: 'id', order: 1, isOverridden: true }),
    ]);
  });

  it('folds constants according to render mode and preserves signal expressions', () => {
    const client = asElement(
      parseFirst('<div>hello {" world"}{1 + 2}{true}{false}{null}{$count}</div>').ir,
    );
    expect(client.children[0]).toEqual({ type: 'text', value: 'hello  world3', isStatic: true });
    expect(client.children.slice(1).map((child) => child.type)).toEqual([
      'expression',
      'expression',
      'expression',
      'expression',
    ]);

    const server = asElement(
      parseFirst('<div>{true}{false}{null}{undefined}{5n}</div>', 'server').ir,
    );
    expect(server.children).toEqual([{ type: 'text', value: 'true5', isStatic: true }]);
  });

  it('parses fragments, nested JSX expressions, and spread children', () => {
    const fragment = parseFirst('<><span />{condition ? <b /> : null}{...children}</>').ir;
    expect(fragment).toMatchObject({ type: 'element', importName: 'Fragment' });
    expect((fragment as IRElement).children.map((child) => child.type)).toEqual([
      'element',
      'expression',
      'expression',
    ]);

    const fragmentPath = firstJSXPath('const view = <>text</>;').path;
    expect(fragmentPath.isJSXFragment()).toBe(true);
    expect(parseFirst('const view = <>text</>;').ir).toMatchObject({
      type: 'element',
      importName: 'Fragment',
      children: [{ type: 'text', value: 'text' }],
    });
  });

  it.each([
    ['void textContent', '<img textContent="x" />', /Void <img>/],
    ['void innerText', '<input innerText={value} />', /Void <input>/],
    ['JSX inside a whole-text element', '<title><span /></title>', /Only text and primitive/],
    ['unsafe script text', '<script>{"</script>"}</script>', /Unsafe <\/script>/],
    [
      'textarea binding with children',
      '<textarea bind:value={value}>text</textarea>',
      /cannot combine bind:value/,
    ],
    ['dynamic script children', '<script>{source}</script>', /Dynamic <script>/],
  ])('rejects invalid whole-text or void content: %s', (_label, jsx, message) => {
    expect(() => parseFirst(`const view = ${jsx};`)).toThrow(message);
  });
});

describe('jSX parser edge forms', () => {
  it('handles namespaced tags, JSX-valued attributes, empty expressions, and nested direct JSX', () => {
    const namespaced = asElement(parseFirst('<svg:foreign><svg:path /></svg:foreign>').ir);
    expect(namespaced.tag).toBe('svg:foreign');
    expect(namespaced.children[0]).toMatchObject({ type: 'element', tag: 'svg:path' });

    const parsed = asElement(
      parseFirst(`
        const view = <Widget
          slot={<span />}
          value={-count}
        >
          {/* comment */}
          {
            <strong>nested</strong>
          }
        </Widget>;
      `).ir,
    );
    expect(parsed.props.dynamic.map((prop) => prop.name)).toContain('slot');
    expect(parsed.props.dynamic.map((prop) => prop.name)).toContain('value');
    expect(parsed.children).toEqual([expect.objectContaining({ type: 'element', tag: 'strong' })]);
  });

  it('resolves constant style identifiers and mixed component prop values', () => {
    const parsed = asElement(
      parseFirst(`
        const style = { color: 'red', WebkitUserSelect: 'none' };
        const view = <div
          style={style}
          enabled={true}
          count={3}
          empty={null}
          dynamic={value}
        />;
      `).ir,
    );
    expect(parsed.props.static).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'style' }),
        expect.objectContaining({ name: 'enabled' }),
        expect.objectContaining({ name: 'count' }),
      ]),
    );
    expect(parsed.props.dynamic.map((prop) => prop.name)).toEqual(['empty', 'dynamic']);
  });

  it('preserves unary, member, call, binary, logical, and conditional expressions', () => {
    const parsed = asElement(
      parseFirst(`
        const view = <div>
          {!$flag}{-$count}{$user.name}{fn($value)}{$a + b}{$ready && ok}{$x ? yes : no}
        </div>;
      `).ir,
    );
    const expressions = parsed.children.filter((child) => child.type === 'expression');
    expect(expressions).toHaveLength(7);
  });

  it('folds empty primitive values differently for client and server modes', () => {
    const client = asElement(
      parseFirst('<div>{false}{null}{undefined}{0}{"text"}</div>', 'client').ir,
    );
    expect(client.children.map((child) => child.type)).toEqual([
      'expression',
      'expression',
      'expression',
      'text',
    ]);
    const server = asElement(
      parseFirst('<div>{false}{null}{undefined}{0}{"text"}</div>', 'server').ir,
    );
    expect(server.children).toEqual([{ type: 'text', value: '0text', isStatic: true }]);
  });
});
