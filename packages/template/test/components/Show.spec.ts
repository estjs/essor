import { signal } from '@estjs/signals';
import { For } from '../../src/components/For';
import { Show, isShow } from '../../src/components/Show';
import { insert } from '../../src/insert';
import { onCleanup } from '../../src/scope';
import { mount, resetEnvironment, unmount } from '../test-utils';
import type { Scope } from '../../src/scope';

describe('show', () => {
  let container: HTMLElement;
  let scope: Scope | null = null;

  beforeEach(() => {
    resetEnvironment();
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    if (scope) unmount(scope);
    scope = null;
    container.remove();
  });

  it('switches between content and fallback while keeping an unkeyed branch alive', async () => {
    const value = signal<{ label: string } | null>({ label: 'first' });
    let childMounts = 0;
    let childCleanups = 0;

    scope = mount(
      () =>
        Show({
          when: value,
          children: (getValue) => {
            childMounts++;
            onCleanup(() => childCleanups++);
            return () => getValue().label;
          },
          fallback: () => 'empty',
        }),
      container,
    );

    expect(container.textContent).toBe('first');
    value.value = { label: 'second' };
    await Promise.resolve();
    expect(container.textContent).toBe('second');
    expect(childMounts).toBe(1);
    expect(childCleanups).toBe(0);

    value.value = null;
    await Promise.resolve();
    expect(container.textContent).toBe('empty');
    expect(childCleanups).toBe(1);

    value.value = { label: 'third' };
    await Promise.resolve();
    expect(container.textContent).toBe('third');
    expect(childMounts).toBe(2);
  });

  it('recreates a keyed branch when its value changes and disposes it once', async () => {
    const value = signal('first' as string | null);
    const cleanups: string[] = [];

    scope = mount(
      () =>
        Show({
          when: value,
          keyed: true,
          children: (item) => {
            onCleanup(() => cleanups.push(item));
            const node = document.createElement('span');
            node.textContent = item;
            return node;
          },
        }),
      container,
    );

    const first = container.querySelector('span');
    value.value = 'second';
    await Promise.resolve();

    expect(container.textContent).toBe('second');
    expect(container.querySelector('span')).not.toBe(first);
    expect(cleanups).toEqual(['first']);

    unmount(scope);
    unmount(scope);
    scope = null;
    expect(cleanups).toEqual(['first', 'second']);
  });

  it('tracks a visibility signal when its keyed For row mounts', () => {
    const rows = signal<number[]>([]);
    const visible = Array.from({ length: 8 }, () => signal(false));
    visible[4]!.value = true;
    let fallbackRenders = 0;

    scope = mount(
      () =>
        For({
          each: rows,
          key: (id) => id,
          children: (id) => {
            const row = document.createElement('li');
            row.dataset.id = String(id());
            insert(
              row,
              Show({
                when: visible[id()],
                children: () => document.createElement('span'),
                fallback: () => {
                  fallbackRenders++;
                  return document.createElement('small');
                },
              }),
            );
            return row;
          },
        }),
      container,
    );

    rows.value = [4];
    expect(container.querySelector('span')).not.toBeNull();
    expect(visible[4]!.value).toBe(true);

    visible[4]!.value = false;
    expect(visible[4]!.value).toBe(false);
    expect(fallbackRenders).toBe(1);
    expect(container.querySelector('span')).toBeNull();
    expect(container.querySelector('small')).not.toBeNull();
  });
});

describe('show uncommon inputs', () => {
  it('accepts a scalar condition and the compiler single-function child shape', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const scope = mount(
      () =>
        Show({
          when: true,
          children: [() => document.createTextNode('shown')] as any,
          fallback: document.createTextNode('hidden'),
        }),
      root,
    );

    expect(root.textContent).toBe('shown');
    expect(isShow(Show)).toBe(true);
    expect(isShow({})).toBe(false);
    unmount(scope);
    root.remove();
  });

  it('accepts accessor conditions and disposes the new branch scope when rendering throws', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const visible = signal(false);
    let cleaned = 0;
    const scope = mount(
      () =>
        Show({
          when: () => visible.value,
          children: () => {
            onCleanup(() => cleaned++);
            if (visible.value) throw new Error('branch render failed');
            return document.createElement('i');
          },
          fallback: document.createElement('small'),
        }),
      root,
    );

    expect(root.querySelector('small')).not.toBeNull();
    // The signal effect rethrows synchronously after cleaning up its new branch.
    expect(() => {
      visible.value = true;
    }).toThrow('branch render failed');
    expect(cleaned).toBe(1);

    unmount(scope);
    root.remove();
  });

  it('cleans up dynamic branch effects when scope is disposed', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const visible = signal(true);
    let runs = 0;
    const scope = mount(
      () =>
        Show({
          when: visible,
          children: () => {
            runs++;
            return document.createElement('b');
          },
          fallback: 'hidden',
        }),
      root,
    );
    expect(runs).toBe(1);
    unmount(scope);
    visible.value = false;
    await Promise.resolve();
    expect(runs).toBe(1);
    expect(root.querySelector('b')).not.toBeNull();
    root.remove();
  });
});
