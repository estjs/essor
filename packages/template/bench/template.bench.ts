import { describe, test } from 'vitest';
import { reactive, shallowSignal } from '@estjs/signals';
import { For, Index, createComponent, insert, insertText } from '../src';
import { renderToString, ssr } from '../src/server';

const OPTS = { time: 200, warmupTime: 50 };

describe('template runtime benchmarks', () => {
  test('insert() sole-child text updates (1k)', async ({ bench }) => {
    await bench('insert() sole-child text updates (1k)', OPTS, () => {
      const el = document.createElement('span');
      const count = shallowSignal(0);
      insert(el, () => count.value);
      for (let i = 1; i <= 1000; i++) count.value = i;
    }).run();
  });

  test('insertText() updates (1k)', async ({ bench }) => {
    await bench('insertText() updates (1k)', OPTS, () => {
      const el = document.createElement('span');
      const count = shallowSignal(0);
      insertText(el, () => `Count: ${count.value}`);
      for (let i = 1; i <= 1000; i++) count.value = i;
    }).run();
  });

  test('<For> create + clear 1k rows (reactive)', async ({ bench }) => {
    await bench('<For> create + clear 1k rows (reactive)', OPTS, () => {
      const tbody = document.createElement('tbody');
      const items = reactive(Array.from({ length: 1000 }, (_, i) => ({ id: i, label: `Row ${i}` })));
      insert(
        tbody,
        For({
          each: items,
          children: (item) => {
            const tr = document.createElement('tr');
            tr.textContent = item.label;
            return tr;
          },
        }),
      );
      items.length = 0;
    }).run();
  });

  test('<For> keyed swap 2 of 1k rows', async ({ bench }) => {
    await bench('<For> keyed swap 2 of 1k rows', OPTS, () => {
      const tbody = document.createElement('tbody');
      const items = shallowSignal(
        Array.from({ length: 1000 }, (_, i) => ({ id: i, label: `Row ${i}` })),
      );
      insert(
        tbody,
        For({
          each: items,
          key: (item) => item.id,
          children: (item) => {
            const tr = document.createElement('tr');
            tr.textContent = item().label;
            return tr;
          },
        }),
      );
      const next = items.value.slice();
      const tmp = next[1];
      next[1] = next[998];
      next[998] = tmp;
      items.value = next;
    }).run();
  });

  test('<Index> create + update 1k primitives', async ({ bench }) => {
    await bench('<Index> create + update 1k primitives', OPTS, () => {
      const ul = document.createElement('ul');
      const items = shallowSignal(Array.from({ length: 1000 }, (_, i) => `item-${i}`));
      insert(
        ul,
        Index({
          each: items,
          children: (item) => {
            const li = document.createElement('li');
            insert(li, item);
            return li;
          },
        }),
      );
      items.value = items.value.map((v, i) => (i % 10 === 0 ? `${v}!` : v));
    }).run();
  });

  test('createComponent 1k simple elements', async ({ bench }) => {
    const Comp = (props: { label: string }) => {
      const el = document.createElement('div');
      el.textContent = props.label;
      return el;
    };
    await bench('createComponent 1k simple elements', OPTS, () => {
      for (let i = 0; i < 1000; i++) {
        createComponent(Comp, { label: `item-${i}` });
      }
    }).run();
  });

  test('renderToString 1k rows', async ({ bench }) => {
    const rowTmpl = ['<li>', '</li>'];
    const rows = Array.from({ length: 1000 }, (_, i) => `Row ${i}`);
    await bench('renderToString 1k rows', OPTS, () => {
      renderToString(() => rows.map((label) => ssr(rowTmpl, label)));
    }).run();
  });
});
