// @vitest-environment node
import * as babel from '@babel/core';
import { describe, expect, it } from 'vitest';
import * as server from '../../essor/src/server';
import pluginFactory from '../src';
import { SERVER_EXPORTS } from '../src/emit';

function compile(code: string, mode: 'client' | 'hydrate' | 'server' = 'client') {
  const output = babel.transformSync(code, {
    filename: 'contract.tsx',
    sourceType: 'module',
    plugins: [[pluginFactory, { mode, hmr: false }]],
    parserOpts: { plugins: ['jsx', 'typescript'] },
  });
  return output?.code ?? '';
}

describe('compiler package contracts', () => {
  it('generates runtime imports only from the two public Essor entries', () => {
    for (const mode of ['client', 'hydrate', 'server'] as const) {
      const output = compile('const App = () => <div>hello</div>;', mode);
      expect(output).not.toContain('essor/internal');
      expect(output).not.toContain('src/generated');
      expect(output).toContain(mode === 'server' ? 'essor/server' : 'essor');
      if (mode === 'server') expect(output).not.toContain('from "essor"');
    }
  });

  it('keeps generated imports inside the public entries for varied JSX combinations in every mode', () => {
    const childParts = [
      '<span>{item.label}</span>',
      '<button disabled={!$active}>{item.name}</button>',
      '{items.map((item) => <li key={item.id}>{item.name}</li>)}',
      '<For each={items}>{(item) => <b>{item.name}</b>}</For>',
    ];
    const combinations = [
      ...childParts.map((part) => [part]),
      [childParts[0], childParts[1]],
      [childParts[1], childParts[2]],
      [childParts[2], childParts[3]],
      [childParts[0], childParts[3]],
      childParts,
      [...childParts].reverse(),
    ];

    for (const mode of ['client', 'hydrate', 'server'] as const) {
      for (const parts of combinations) {
        const source = `const $active = true; const items = []; export const App = () => <main>${parts.join('')}</main>;`;
        const output = compile(source, mode);
        const imports = [...output.matchAll(/from ["']([^"']+)["']/g)].map((match) => match[1]);

        expect(imports.length).toBeGreaterThan(0);
        expect(imports.every((entry) => entry === 'essor' || entry === 'essor/server')).toBe(true);
        expect(imports).toContain(mode === 'server' ? 'essor/server' : 'essor');
        expect(output).not.toContain('essor/internal');
        expect(output).not.toContain('src/generated');
      }
    }
  });

  it('keeps the compiler server export list equal to the actual server entry', () => {
    for (const name of SERVER_EXPORTS) {
      expect(server, `essor/server is missing compiler helper ${name}`).toHaveProperty(name);
    }
  });

  it('emits native Babel source maps', () => {
    const output = babel.transformSync('const App = () => <div>hello</div>;', {
      filename: '/src/App.tsx',
      sourceType: 'module',
      sourceMaps: true,
      plugins: [[pluginFactory, { mode: 'client', hmr: false }]],
      parserOpts: { plugins: ['jsx', 'typescript'] },
    });
    expect(output?.map?.version).toBe(3);
    expect(output?.map?.sources).toContain('App.tsx');
    expect(output?.map?.mappings).not.toBe('');
  });

  it.each([
    [
      'through For and a component',
      `<For each={['other', 'essor']}>{(value) => <Option value={value} />}</For>`,
    ],
    [
      'inside a static optgroup',
      '<optgroup label="Group"><option value="other" selected>other</option><option value="essor">essor</option></optgroup>',
    ],
  ])('renders the bound selection in SSR %s', async (_, options) => {
    const output = compile(
      `
        const Option = ({ value }) => <option value={value}>{value}</option>;
        const $selected = 'essor';
        export const App = () => <select bind:value={$selected}>${options}</select>;
      `,
      'server',
    );
    const serverEntry = new URL('../../essor/src/server.ts', import.meta.url).href;
    const executable = `${output.replaceAll(
      'from "essor/server"',
      `from "${serverEntry}"`,
    )}\nexport { renderToString as __renderToString } from "${serverEntry}";`;
    const moduleUrl = `data:text/javascript;base64,${Buffer.from(executable).toString('base64')}`;
    const compiled = (await import(moduleUrl)) as {
      App: () => unknown;
      __renderToString: (component: () => unknown) => string;
    };
    const html = compiled.__renderToString(compiled.App);
    expect(html.match(/<option\b[^>]*\sselected(?=[\s>])[^>]*>/g)).toEqual([
      expect.stringContaining('value="essor"'),
    ]);
  });

  it('propagates select value through For and component SSR boundaries', () => {
    const output = compile(
      `
        const Option = ({ value }) => <option value={value}>{value}</option>;
        const $selected = 'essor';
        const App = () => <select bind:value={$selected}>
          <For each={['other', 'essor']}>{(value) => <Option value={value} />}</For>
        </select>;
      `,
      'server',
    );
    expect(output).toContain('withSSRSelectValue');
    expect(output).toContain('getSSRSelectValue');
    expect(output).toContain('ssrSelected');
  });
});
