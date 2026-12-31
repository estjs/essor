import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reactive, signal } from '@estjs/signals';
import { Index, isIndex } from '../../src/components/Index';
import { insert } from '../../src/insert';
import { onCleanup } from '../../src/scope';
import { renderToString } from '../../src/server';
import { mount, resetEnvironment, unmount } from '../test-utils';
import type { Scope } from '../../src/scope';

describe('index component', () => {
  let container: HTMLElement;
  let scope: Scope | null = null;

  beforeEach(() => {
    resetEnvironment();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    if (scope) {
      unmount(scope);
      scope = null;
    }
    container.remove();
  });

  it('reuses row DOM nodes by index and updates primitive item signals in place', async () => {
    const items = signal(['a', 'b', 'c']);
    let created = 0;

    scope = mount(
      () =>
        Index({
          each: items,
          children: (item, index) => {
            created++;
            const li = document.createElement('li');
            insert(li, () => `${index}:${item()}`);
            return li;
          },
        }),
      container,
    );

    const initial = [...container.querySelectorAll('li')];
    expect(created).toBe(3);
    expect(initial.map((n) => n.textContent)).toEqual(['0:a', '1:b', '2:c']);

    items.value = ['x', 'b', 'z'];
    await Promise.resolve();

    const updated = [...container.querySelectorAll('li')];
    expect(created).toBe(3);
    expect(updated).toEqual(initial);
    expect(updated.map((n) => n.textContent)).toEqual(['0:x', '1:b', '2:z']);
  });

  it('grows, shrinks, cleans removed row scopes, and toggles fallback', async () => {
    const items = reactive<string[]>(['one', 'two']);
    const cleaned: number[] = [];

    scope = mount(
      () =>
        Index({
          each: items,
          fallback: () => {
            const p = document.createElement('p');
            p.textContent = 'empty';
            return p;
          },
          children: (item, index) => {
            onCleanup(() => cleaned.push(index));
            const span = document.createElement('span');
            insert(span, () => item());
            return span;
          },
        }),
      container,
    );

    expect(container.textContent).toBe('onetwo');

    items.push('three');
    await Promise.resolve();
    expect(container.textContent).toBe('onetwothree');

    items.length = 1;
    await Promise.resolve();
    expect(container.textContent).toBe('one');
    expect(cleaned).toEqual([1, 2]);

    items.length = 0;
    await Promise.resolve();
    expect(container.textContent).toBe('empty');
    expect(cleaned).toEqual([1, 2, 0]);
  });

  it('renders via SSR renderToString and exposes isIndex marker', () => {
    expect(isIndex(Index)).toBe(true);
    expect(isIndex({})).toBe(false);

    const html = renderToString(() =>
      Index({
        each: ['a', 'b'],
        children: (item, index) => `<li>${index}:${item()}</li>`,
      }),
    );
    expect(html).toContain('0:a');
    expect(html).toContain('1:b');
  });
});
