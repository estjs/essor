import * as babel from '@babel/core';
import generate from '@babel/generator';
import traverse from '@babel/traverse';
import * as t from '@babel/types';
import { describe, expect, it } from 'vitest';
import { createBindingSetter, unwrapBindTuple, validateBindModifiers } from '../src/bind';
import { createContext, emitArtifacts } from '../src/context';
import { transformHMR } from '../src/transforms/hmr';
import { transformMapToFor } from '../src/transforms/map-to-for';
import { transformProps } from '../src/transforms/props';
import { transformSignals } from '../src/transforms/signals';
import { getTransform } from './snaps/transform';
import type { CompileContext, PluginOptions } from '../src/types';

const transform = getTransform('symbol');
const transformTS = getTransform('symbol', {}, 'test.tsx');
const compileSymbol = (source: string, options: Record<string, unknown> = {}): string =>
  getTransform('symbol', options)(source);

function expression(source: string): t.Expression {
  const ast = babel.parseSync(`const value = (${source});`, { sourceType: 'module' });
  if (!ast || !('program' in ast)) throw new Error('Could not parse expression fixture');
  const declaration = ast.program.body[0];
  if (!t.isVariableDeclaration(declaration)) throw new Error('Expected variable declaration');
  const value = declaration.declarations[0]?.init;
  if (!value || !t.isExpression(value)) throw new Error('Expected expression initializer');
  return value;
}

function withContext(
  source: string,
  options: PluginOptions,
  run: (ctx: CompileContext) => void,
): string {
  const ast = babel.parseSync(source, {
    sourceType: 'module',
    parserOpts: { plugins: ['jsx', 'typescript'] },
  });
  if (!ast) throw new Error('Could not parse emit fixture');
  traverse(ast, {
    Program(programPath) {
      const ctx = createContext(programPath, 'emit-fixture.tsx', options);
      run(ctx);
      programPath.stop();
    },
  });
  return generate(ast).code;
}

type PassName = 'signals' | 'props' | 'map-to-for' | 'hmr';
type PassOptions = PluginOptions & { bundler?: string };

function runPass(source: string, pass: PassName, options: PassOptions = {}): string {
  const ast = babel.parseSync(source, {
    sourceType: 'module',
    parserOpts: { plugins: ['jsx', 'typescript'] },
  });
  if (!ast) throw new Error('Failed to parse pass fixture');

  traverse(ast, {
    Program(programPath) {
      const context = createContext(programPath, 'passes.tsx', {
        mode: 'client',
        ...options,
      });
      switch (pass) {
        case 'signals':
          transformSignals(programPath, context);
          break;
        case 'props':
          transformProps(programPath, context);
          break;
        case 'map-to-for':
          transformMapToFor(programPath);
          break;
        case 'hmr':
          transformHMR(programPath, context);
          break;
      }
      programPath.stop();
    },
  });

  return generate(ast).code;
}

describe('bind transform helper edges', () => {
  it('accepts dynamic and computed modifiers but rejects unknown static keys', () => {
    expect(() => validateBindModifiers(expression('modifiers'), 'value')).not.toThrow();
    expect(() =>
      validateBindModifiers(expression('{ trim: true, [dynamicKey]: true, ...extra }'), 'value'),
    ).not.toThrow();
    expect(() => validateBindModifiers(expression("{ 'trimm': true }"), 'value')).toThrow(
      /Unknown bind:value modifier/,
    );
  });

  it('unwraps only the supported two-item tuple and validates its modifier object', () => {
    const tuple = unwrapBindTuple(
      expression('[$form.value, { trim: true, number: true }]'),
      'value',
    );
    expect(t.isMemberExpression(tuple.value)).toBe(true);
    expect(t.isObjectExpression(tuple.modifiers)).toBe(true);

    const malformed = expression('[$value]');
    expect(unwrapBindTuple(malformed, 'value')).toEqual({ value: malformed, modifiers: null });
    const spread = expression('[...values, { lazy: true }]');
    expect(unwrapBindTuple(spread, 'value')).toEqual({ value: spread, modifiers: null });
    expect(() => unwrapBindTuple(expression('[$value, { nope: true }]'), 'value')).toThrow();
  });

  it('builds assignable setters and avoids colliding with target identifiers', () => {
    const generated = ['_value', '_value2'];
    const setter = createBindingSetter(expression('state._value'), () =>
      t.identifier(generated.shift()!),
    );
    expect(t.isArrowFunctionExpression(setter)).toBe(true);
    if (!t.isArrowFunctionExpression(setter)) return;
    expect((setter.params[0] as t.Identifier).name).toBe('_value2');
    expect(t.isAssignmentExpression(setter.body)).toBe(true);
  });

  it('rejects non-assignable and optional-chain targets', () => {
    expect(() =>
      createBindingSetter(expression('count + 1'), (name) => t.identifier(name)),
    ).toThrow(/non-assignable/);
    expect(() =>
      createBindingSetter(expression('state?.value'), (name) => t.identifier(name)),
    ).toThrow(/optional chain/);
  });
});

describe('compiler artifact emission edges', () => {
  it('emits hydrate templates, delegated events, and client imports', () => {
    const output = withContext(
      "import external from 'external';\nconst ready = true;",
      { mode: 'hydrate' },
      (ctx) => {
        ctx.templates.register('<button>ok</button>', false);
        ctx.templates.register('<svg><circle /></svg>', true);
        ctx.imports.get('signal');
        ctx.delegatedEvents?.add('input');
        ctx.delegatedEvents?.add('click');
        emitArtifacts(ctx);
      },
    );

    expect(output).toContain("from 'external'");
    expect(output).toContain('from "essor"');
    expect(output).toContain('getRenderedElement');
    expect(output).toContain('_delegateEvents$(["click", "input"])');
    expect(output).toContain('"<svg><circle /></svg>", true');
  });

  it('splits server and client helpers and emits server template arrays', () => {
    const output = withContext("import external from 'external';", { mode: 'server' }, (ctx) => {
      ctx.templates.add(['<div>', '</div>']);
      ctx.imports.get('ssr');
      ctx.imports.get('signal');
      ctx.imports.get('template');
      emitArtifacts(ctx);
    });

    expect(output).toContain('from "essor/server"');
    expect(output).toContain('from "essor"');
    expect(output).toContain('const _tmpl$');
    expect(output).toContain('["<div>", "</div>"]');
  });

  it('does nothing when registries are empty', () => {
    const empty = withContext('const ready = true;', { mode: 'client' }, (ctx) =>
      emitArtifacts(ctx),
    );
    expect(empty).toBe('const ready = true;');
  });
});

describe('independent compiler AST passes', () => {
  it('lowers a $ binding without requiring the JSX passes', () => {
    const output = runPass('const $count = 1; const read = () => $count;', 'signals');
    expect(output).toContain('const $count = _shallowSignal$(1)');
    expect(output).toContain('const read = () => $count.value');
  });

  it('lowers nested component-prop destructuring without changing JSX', () => {
    const output = runPass(
      'const Card = ({ title, meta: { label }, ...rest }) => <h1 title={title} {...rest}>{label}</h1>;\nconst Box = function({ note = "hi" }) { return <p>{note}</p>; };',
      'props',
    );
    expect(output).toContain('__props.title');
    expect(output).toContain('__props.meta.label');
    expect(output).toContain('omitProps');
    expect(output).toContain('<h1');
    expect(output).toContain('function (__props)');
  });

  it('converts keyed map expressions into a keyed For boundary by itself', () => {
    const output = runPass(
      'const view = () => <ul>{items.map((item) => <li key={item.id}>{item.label}</li>)}</ul>;',
      'map-to-for',
    );
    expect(output).toContain('<For each={items} key={item => item.id}>');
    expect(output).not.toContain('<li key=');
  });

  it('normalizes and registers an anonymous default component and skips type-only exports', () => {
    const output = runPass(
      `
      export type Props = { label: string };
      export interface Meta { id: number }
      export type { Props as PublicProps };
      export default () => {
        const re = /abc/gi;
        const tpl = \`hi \${re}\`;
        const flag = !true || (1 + 2 > 0);
        const hole = [, 1];
        return <main data-tpl={tpl}>{flag}{hole}</main>;
      };
      `,
      'hmr',
      { hmr: true, bundler: 'vite' },
    );
    expect(output).toContain('const _default = () =>');
    expect(output).toContain('export default _default');
    expect(output).toContain('_default.__signature');
    expect(output).toContain('const __$registry$__ = [_default]');
  });
});

describe('map-to-For defensive edges', () => {
  it('extracts expression, string, boolean keys and safely bails out on sync block prelude reads', () => {
    const output = runPass(
      `
      import { For } from 'essor';
      const a = <div>{items.map(item => <li key={item.id}>{item.name}</li>)}</div>;
      const b = <div>{items.map(function (item) { return <li key="fixed" />; })}</div>;
      const c = <div>{items.map(item => <li key />)}</div>;
      const d = <div>{items.map((item, index) => { const key = item.id + index; return <li key={key} />; })}</div>;
    `,
      'map-to-for',
    );
    expect(output.match(/<For/g)?.length).toBe(3);
    expect(output).toContain('key={item => item.id}');
    expect(output).toContain('{item().name}');
    expect(output).toContain('key={item => "fixed"}');
    expect(output).toContain('key={item => true}');
    expect(output).toContain('items.map((item, index) =>');
  });

  it('handles a keyed single-child fragment and leaves non-transformable maps untouched', () => {
    const output = runPass(
      `
      import { For } from 'essor';
      const fragment = <div>{items.map(item => <><Row key={item.id} /></>)}</div>;
      const asyncRows = <div>{items.map(async item => <Row key={item.id} />)}</div>;
      const generatorRows = <div>{items.map(function* (item) { return <Row key={item.id} />; })}</div>;
      const manyParams = <div>{items.map((item, index, extra) => <Row key={item.id} />)}</div>;
      const optional = <div>{items?.map(item => <Row key={item.id} />)}</div>;
    `,
      'map-to-for',
    );
    expect(output).toContain('<For each={items} key={item => item.id}>');
    expect(output).toContain('items.map(async item =>');
    expect(output).toContain('items.map(function*');
    expect(output).toContain('items.map((item, index, extra)');
    expect(output).toContain('items?.map');
  });

  it('does not lower maps in attributes or when For is locally shadowed', () => {
    const output = runPass(
      `
      import { For } from 'essor';
      const shadowed = (For) => <div>{items.map(item => <Row key={item.id} />)}</div>;
      const attribute = <div data-items={items.map(item => item.id)} />;
      const normal = <div>{items.map(item => <Row key={item.id} />)}</div>;
    `,
      'map-to-for',
    );
    expect(output).toContain('items.map(item => <Row key={item.id} />)');
    expect(output).toContain('data-items={items.map(item => item.id)}');
    expect(output).toContain('<For each={items} key={item => item.id}>');
  });
});

describe('signal transform defensive edges', () => {
  it('handles reactive wrappers, shadowed wrappers, and explicit value access', () => {
    const output = compileSymbol(`
      import { signal, computed, reactive, shallowReactive, shallowSignal } from 'essor';
      const $a = signal(1);
      const $b = computed(() => $a);
      const $state = reactive({ count: 1 });
      const $shallow = shallowReactive({ count: 2 });
      const $wrapped = shallowSignal(3);
      function shadowedWrapper() {
        const signal = (value) => value;
        const $shadowed = signal(4);
        return $shadowed;
      }
      console.log($a.value, $b.value, $state.count, $shallow.count, $wrapped.value, shadowedWrapper());
    `);

    expect(output).toContain('const $a = signal(1)');
    expect(output).toContain('const $b = computed(() => $a.value)');
    expect(output).toContain('const $state = reactive({');
    expect(output).toContain('$state.count');
    expect(output).toContain('const $shadowed = _signal$(signal(4))');
  });

  it('classifies primitive vs full signals across unary, binary, logical, conditional, ref, and writes', () => {
    const output = transform(`
      let $num = -1;
      let $pos = +1;
      let $bit = ~1;
      let $not = !false;
      let $type = typeof x;
      let $vd = void 0;
      let $has = 'a' in obj;
      let $inst = obj instanceof Object;
      let $cond = true ? 1 : 2;
      let $logic = 1 && 2;
      let $bin = 1 + 2;
      let $el = null;
      const refView = <div ref={$el} />;
      let $objWrite = 1;
      $objWrite.value = { next: 2 };
      let $reassignObj = 1;
      $reassignObj = { next: 2 };
      try { throw new Error('x'); } catch ($err) { console.log($err); }
      console.log($num, $pos, $bit, $not, $type, $vd, $has, $inst, $cond, $logic, $bin, refView, $objWrite, $reassignObj);
    `);

    expect(output).toContain('let $num = _shallowSignal$(-1)');
    expect(output).toContain('let $pos = _shallowSignal$(+1)');
    expect(output).toContain('let $bit = _shallowSignal$(~1)');
    expect(output).toContain('let $not = _shallowSignal$(!false)');
    expect(output).toContain('let $type = _shallowSignal$(typeof x)');
    expect(output).toContain('let $vd = _shallowSignal$(void 0)');
    expect(output).toContain("let $has = _signal$('a' in obj)");
    expect(output).toContain('let $inst = _signal$(obj instanceof Object)');
    expect(output).toContain('let $cond = _shallowSignal$(true ? 1 : 2)');
    expect(output).toContain('let $logic = _shallowSignal$(1 && 2)');
    expect(output).toContain('let $bin = _shallowSignal$(1 + 2)');
    expect(output).toContain('let $el = _signal$(null)');
    expect(output).toContain('let $objWrite = _signal$(1)');
    expect(output).toContain('let $reassignObj = _signal$(1)');
    expect(output).toContain('catch ($err)');
    expect(output).not.toContain('$err.value');
  });

  it('skips loop bindings and rewrites loop-body reads and writes', () => {
    const output = transform(`
      let $total = 0;
      for (let $key in table) {
        $total += table[$key];
        console.log($key);
      }
      for (const $item of items) {
        $total++;
        console.log($item);
      }
    `);

    expect(output).toContain('for (let $key in table)');
    expect(output).toContain('for (const $item of items)');
    expect(output).toContain('$total.value += table[$key]');
    expect(output).toContain('$total.value++');
  });

  it('lowers nested defaults, computed keys, rest, and array holes', () => {
    const output = transform(`
      let $source = { a: { b: 1 }, c: 2, d: 3 };
      const { a: { $b = 4 }, [$key]: $computed, c, ...$rest } = $source;
      let $array = [1, 2, 3, 4];
      const [, $first = 9, ...$tail] = $array;
      $b += 1;
      $computed++;
      console.log($b, $rest, $first, $tail);
    `);

    expect(output).toContain('computed');
    expect(output).toContain('_rest');
    expect(output).toContain('slice');
    expect(output).toContain('$b.value');
    expect(output).toContain('$computed.value');
  });

  it('preserves binding, label, key, and member-property contexts', () => {
    const output = transform(`
      let $value = 1;
      function read($value, ...$args) {
        label: for (;;) {
          if ($value > 0) break label;
          continue label;
        }
        return { $value, value: $value, [$value]: $value };
      }
      class $Thing { method($value) { return $value; } }
      const store = { $method() {} };
      store.$method();
    `);

    expect(output).toContain('function read($value, ...$args)');
    expect(output).toContain('break label');
    expect(output).toContain('store.$method()');
    expect(output).toContain('$value.value');
  });

  it('supports a non-dollar signal prefix, empty declarations, and underscore prefix safety', () => {
    const custom = compileSymbol(
      `
        let __count;
        __count = 1;
        ++__count;
        const __read = () => __count;
      `,
      { signalPrefix: '__' },
    );
    expect(custom).toContain('let __count = _signal$()');
    expect(custom).toContain('__count.value = 1');
    expect(custom).toContain('++__count.value');
    expect(custom).toContain('__count.value');

    const underscore = compileSymbol('const _count = 0; const _read = () => _count;', {
      signalPrefix: '_',
    });
    expect(underscore).toContain('const _count = _shallowSignal$(0)');
    expect(underscore).toContain('const _read = _computed$(() => _count.value)');
    expect(underscore).not.toContain('_shallowSignal$.value');
  });

  it('handles assignments, for-init destructuring, unrelated wrapper imports, and reactive proxies', () => {
    const assign = transform(`
      let $visible = false;
      function toggle() {
        $visible = !$visible;
        return $visible;
      }
      for (let { $item } = source; ready; step()) console.log($item);
    `);
    expect(assign).toContain('$visible.value = !$visible.value');
    expect(assign).toContain('for (let {\n  $item\n} = source;');
    expect(assign).not.toContain('$item: $item.value');

    const unrelated = transform(`
      import { signal } from 'some-other-runtime';
      const $wrapped = signal(1);
      let $proxy = reactive({ count: 0 });
      $proxy = reactive({ count: 1 });
      console.log($wrapped, $proxy.count);
    `);
    expect(unrelated).toContain('const $wrapped = _signal$(signal(1))');
    expect(unrelated).toContain('$proxy = reactive({');
    expect(unrelated).not.toContain('$proxy.value');
  });

  it('lowers signal-shaped destructuring and preserves explicit TS/parenthesized value reads', () => {
    const output = transformTS(`
      import { signal } from 'essor';
      const source = { a: 1, nested: { b: 2 }, c: 3, d: 4 };
      const { $a = 10, nested: { $b }, [$key]: $computed, ...$rest } = source;
      const list = [1, 2, 3];
      const [$first, , $third = 9, ...$tail] = list;
      $a += $b;
      $computed++;
      const $src = signal({ a: 1, nested: [2] });
      const { $fromValue } = $src.value;
      const [[ $nested ]] = nested;
      const direct = ($a).value;
      const asserted = ($a as number).value;
      const nonNull = ($a!).value;
      const called = getBox($a as number).value;
      console.log($rest, $first, $third, $tail, $fromValue, $nested, direct, asserted, nonNull, called);
    `);

    expect(output).toContain('const $a = _computed$');
    expect(output).toContain('const $fromValue = _computed$');
    expect(output).toContain('$nested = _computed$');
    expect(output).toContain('const direct = $a.value;');
    expect(output).toContain('const asserted = ($a as number).value;');
    expect(output).toContain('const nonNull = $a!.value;');
    expect(output).toContain('getBox($a.value as number).value');
  });

  it('skips C-style for-loop $i, keeps bind:value full signal, and lowers default props', () => {
    const output = compileSymbol(`
      let $sum = 0;
      for (let $i = 0; $i < 3; $i++) {
        $sum += $i;
      }
      let $val = 'a';
      const el = <input bind:value={$val} />;
      console.log($sum, el);
    `);
    expect(output).toContain('for (let $i = 0; $i < 3; $i++)');
    expect(output).toContain('$sum.value += $i');
    expect(output).toContain("let $val = _signal$('a')");

    const propsOut = getTransform('client')(`
      function Comp({ label } = {}) {
        return <div>{label}</div>;
      }
    `);
    expect(propsOut).toContain('function Comp(__props = {})');
    expect(propsOut).toContain('__props.label');
  });
});

describe('parser edge cases', () => {
  it('handles deep JSX member tags, JSX attrs, and const style objects', () => {
    const output = getTransform('client')(`
      const boxStyle = { color: 'red', fontSize: '12px' };
      const view = (
        <UI.Sub.Item icon={<span />}>
          <div style={boxStyle}>ok</div>
        </UI.Sub.Item>
      );
      console.log(view);
    `);
    expect(output).toContain('UI.Sub.Item');
    expect(output).toContain('color:red;font-size:12px');
  });

  it('fixes Phase 4 compiler edge cases (forward reactive ref, exported signal, non-signal destructuring temp, rest default, static attr after spread, index-dependent map)', () => {
    // 1. Forward reference to `const $state = reactive(...)` must not become `$state.value`
    const forwardOut = compileSymbol(`
      import { reactive } from 'essor';
      function read() { return $state.a; }
      const $state = reactive({ a: 1 });
      console.log(read());
    `);
    expect(forwardOut).toContain('return $state.a;');
    expect(forwardOut).not.toContain('$state.value');

    // 2. Exported primitive signal must use `signal()` instead of `shallowSignal()`
    const exportedOut = compileSymbol(`
      export let $count = 0;
    `);
    expect(exportedOut).toContain('export let $count = _signal$(0);');

    // 3. Non-signal call destructuring evaluates source once via temp variable
    const destructOut = compileSymbol(`
      const { $a = 1, $b = 2 } = getConfig();
      console.log($a, $b);
    `);
    expect(destructOut.match(/getConfig\(\)/g)?.length).toBe(1);

    // 4. Single rest param with default value preserves the default
    const restDefaultOut = getTransform('client')(`
      function Button({ ...rest } = {}) {
        return <button {...rest} />;
      }
    `);
    expect(restDefaultOut).toContain('function Button(rest = {})');

    // 5. Static attribute after `{...spread}` stays inside memoEffect after spread
    const spreadAfterOut = getTransform('client')(`
      const view = (props) => <div {...props} class="fixed" />;
    `);
    const spreadPos = spreadAfterOut.indexOf('_$spread$');
    const fixedPos = spreadAfterOut.indexOf('"fixed"');
    expect(spreadPos).toBeGreaterThan(-1);
    expect(fixedPos).toBeGreaterThan(spreadPos);

    // 6. `.map((item, idx) => ...)` rewrites `item()` and `idx()` via scope bindings
    const mapIndexOut = runPass(
      `
      import { For } from 'essor';
      const view = <ul>{items.map((item, idx) => <li key={item.id}>{idx}: {item.name}</li>)}</ul>;
      `,
      'map-to-for',
    );
    expect(mapIndexOut).toContain('<For each={items} key={(item, idx) => item.id}>');
    expect(mapIndexOut).toContain('{idx()}');
    expect(mapIndexOut).toContain('{item().name}');
  });

  it('covers all 11 map-to-For transformation and bailout scenarios', () => {
    // 1-2. Unkeyed & keyed with index
    const unkeyedIdx = runPass(
      `import { For } from 'essor'; const v = <ul>{items.map((item, i) => <li>{i}: {item.name}</li>)}</ul>;`,
      'map-to-for',
    );
    expect(unkeyedIdx).toContain('<For each={items}>');
    expect(unkeyedIdx).toContain('{i()}: {item.name}');

    // 3. Object shorthand `{ item, index }` & spread
    const shorthand = runPass(
      `import { For } from 'essor'; const v = <ul>{items.map((item, index) => <Row key={item.id} data={{ item, index }} {...{ item }} />)}</ul>;`,
      'map-to-for',
    );
    expect(shorthand).toContain('item: item()');
    expect(shorthand).toContain('index: index()');

    // 4. Event closure capture
    const closure = runPass(
      `import { For } from 'essor'; const v = <ul>{items.map((item, index) => <button key={item.id} onClick={() => onRemove(item.id, index)}>x</button>)}</ul>;`,
      'map-to-for',
    );
    expect(closure).toContain('onRemove(item().id, index())');

    // 5. Nested shadowed variable (inner `.map` also converts cleanly without polluting inner `item`)
    const nested = runPass(
      `import { For } from 'essor'; const v = <div>{items.map(item => <div key={item.id}>{item.sub.map(item => <span>{item}</span>)}</div>)}</div>;`,
      'map-to-for',
    );
    expect(nested).toContain('<For each={item().sub}>');
    expect(nested).toContain('<span>{item}</span>');

    // 6. Destructured param: passes through unkeyed without index, bails out when keyed
    const destructUnkeyed = runPass(
      `import { For } from 'essor'; const v = <ul>{items.map(({ id }) => <li>{id}</li>)}</ul>;`,
      'map-to-for',
    );
    expect(destructUnkeyed).toContain('<For each={items}>');
    const destructKeyed = runPass(
      `import { For } from 'essor'; const v = <ul>{items.map(({ id }) => <li key={id}>{id}</li>)}</ul>;`,
      'map-to-for',
    );
    expect(destructKeyed).not.toContain('<For');

    // 7-8. Block prelude side effects & param reassignment bail out
    const sideEffect = runPass(
      `import { For } from 'essor'; const v = <ul>{items.map(item => { const k = genId(item); return <li key={k}>{item.name}</li>; })}</ul>;`,
      'map-to-for',
    );
    expect(sideEffect).not.toContain('<For');
    const reassigned = runPass(
      `import { For } from 'essor'; const v = <ul>{items.map(item => { item = norm(item); return <li key={item.id}>{item.name}</li>; })}</ul>;`,
      'map-to-for',
    );
    expect(reassigned).not.toContain('<For');

    // 9. Non-array / raw-text parent / optional / thisArg / async / non-JSX return bail out
    const bailouts = runPass(
      `
      import { For } from 'essor';
      const a = <title>{items.map(x => <span key={x}>{x}</span>)}</title>;
      const b = <div>{new Map().map(x => <span key={x}>{x}</span>)}</div>;
      const c = <div>{items.map(x => <span key={x}>{x}</span>, ctx)}</div>;
      const d = <div>{items.map(x => x.name)}</div>;
    `,
      'map-to-for',
    );
    expect(bailouts).not.toContain('<For');

    // 10. Single-child Fragment root extracts key & rewrites item()
    const frag = runPass(
      `import { For } from 'essor'; const v = <div>{items.map(item => <><Row key={item.id}>{item.k}</Row></>)}</div>;`,
      'map-to-for',
    );
    expect(frag).toContain('<For each={items} key={item => item.id}>');
    expect(frag).toContain('{item().k}');
  });
});
