import { effect, signal } from '@estjs/signals';
import { For, isFor } from '../../src/components/For';
import { createComponent } from '../../src/component';
import {
  createScope,
  disposeScope,
  inject,
  onCleanup as onCleanupFromTestScope,
  provide,
  runWithScope,
} from '../../src/scope';
import { mount, resetEnvironment, unmount } from '../test-utils';
import type { Scope } from '../../src/scope';

describe('for component', () => {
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
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
  });

  it('toggles fallback correctly', async () => {
    const $items = signal<number[]>([]);

    scope = mount(
      () =>
        For({
          each: $items,
          fallback: () => {
            const empty = document.createElement('p');
            empty.textContent = 'empty';
            return empty;
          },
          children: (item) => {
            const div = document.createElement('div');
            div.textContent = String(item);
            return div;
          },
        }),
      container,
    );

    expect(container.textContent).toBe('empty');

    $items.value = [1, 2, 3];
    await Promise.resolve();
    expect(container.textContent).toBe('123');

    $items.value = [];
    await Promise.resolve();
    expect(container.textContent).toBe('empty');
  });

  it('reorders keyed multi-node rows as a single block', async () => {
    const $items = signal([
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C' },
    ]);

    scope = mount(
      () =>
        For({
          each: $items,
          key: (item) => item.id,
          children: (item) => {
            const head = document.createElement('span');
            head.textContent = `${item().label}h`;
            const tail = document.createElement('span');
            tail.textContent = `${item().label}t`;
            return [head, tail];
          },
        }),
      container,
    );

    const textList = () =>
      Array.from(container.querySelectorAll('span')).map((node) => node.textContent);

    expect(textList()).toEqual(['Ah', 'At', 'Bh', 'Bt', 'Ch', 'Ct']);

    $items.value = [
      { id: 'c', label: 'C' },
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ];
    await Promise.resolve();
    expect(textList()).toEqual(['Ch', 'Ct', 'Ah', 'At', 'Bh', 'Bt']);

    $items.value = [
      { id: 'c', label: 'C' },
      { id: 'b', label: 'B' },
    ];
    await Promise.resolve();
    expect(textList()).toEqual(['Ch', 'Ct', 'Bh', 'Bt']);
  });

  it('passes item index to key functions', async () => {
    const $items = signal([
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ]);
    const keyCalls: Array<[string, number]> = [];

    scope = mount(
      () =>
        For({
          each: $items,
          key: (item, index) => {
            keyCalls.push([item.id, index]);
            return item.id;
          },
          children: (item) => {
            const div = document.createElement('div');
            div.textContent = item().label;
            return div;
          },
        }),
      container,
    );

    expect(keyCalls).toEqual([
      ['a', 0],
      ['b', 1],
    ]);

    keyCalls.length = 0;
    $items.value = [
      { id: 'b', label: 'B' },
      { id: 'a', label: 'A' },
    ];
    await Promise.resolve();

    expect(keyCalls).toEqual([
      ['b', 0],
      ['a', 1],
    ]);
  });

  it('warns in dev when keyed rows contain duplicate keys', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const items = signal([
      { id: 'a', label: 'A1' },
      { id: 'a', label: 'A2' },
    ]);

    scope = mount(
      () =>
        For({
          each: items,
          key: (item) => item.id,
          children: (item) => {
            const div = document.createElement('div');
            div.textContent = item().label;
            return div;
          },
        }),
      container,
    );

    expect(warnSpy).toHaveBeenCalledWith(
      '[Essor warn]: [For] duplicate key "a" detected. Duplicate keys may cause rows to remount or lose state.',
    );

    warnSpy.mockRestore();
  });

  it('refreshes row content when key is stable but item object changes', async () => {
    const $items = signal([{ id: 'x', label: 'old' }]);
    const latestItem = $items.value[0];

    scope = mount(
      () =>
        For({
          each: $items,
          key: (item) => item.id,
          children: (item) => {
            const div = document.createElement('div');
            effect(() => {
              div.textContent = item().label;
            });
            return div;
          },
        }),
      container,
    );

    expect(container.textContent).toBe('old');

    // Mutate the existing item reference — triggers reactive binding.
    latestItem.label = 'new';
    $items.value = [latestItem];
    await Promise.resolve();

    expect(container.textContent).toBe('new');
  });

  it('updates keyed rows in place when the key stays stable and item identity changes', async () => {
    const $items = signal([{ id: 'x', label: 'old' }]);
    let mounts = 0;

    scope = mount(
      () =>
        For({
          each: $items,
          key: (item) => item.id,
          children: (item) => {
            mounts++;
            const div = document.createElement('div');
            effect(() => {
              div.textContent = item().label;
            });
            return div;
          },
        }),
      container,
    );

    const firstNode = container.firstElementChild;
    expect(container.textContent).toBe('old');
    expect(mounts).toBe(1);

    $items.value = [{ id: 'x', label: 'new' }];
    await Promise.resolve();

    expect(container.textContent).toBe('new');
    expect(container.firstElementChild).toBe(firstNode);
    expect(mounts).toBe(1);
  });

  it('refreshes multi-node row content when key is stable but item object changes', async () => {
    const $items = signal([{ id: 'x', label: 'old' }]);
    const latestItem = $items.value[0];

    scope = mount(
      () =>
        For({
          each: $items,
          key: (item) => item.id,
          children: (item) => {
            const head = document.createElement('span');
            const tail = document.createElement('span');
            effect(() => {
              const current = item();
              head.textContent = `${current.label}-head`;
              tail.textContent = `${current.label}-tail`;
            });
            return [head, tail];
          },
        }),
      container,
    );

    expect(container.textContent).toBe('old-headold-tail');

    latestItem.label = 'new';
    $items.value = [latestItem];
    await Promise.resolve();

    expect(container.textContent).toBe('new-headnew-tail');
  });

  it('updates by index when no key is provided', async () => {
    const $items = signal(['a', 'b']);

    scope = mount(
      () =>
        For({
          each: $items,
          children: (item) => {
            const div = document.createElement('div');
            div.textContent = item;
            return div;
          },
        }),
      container,
    );

    expect(container.textContent).toBe('ab');

    $items.value = ['x', 'y', 'z'];
    await Promise.resolve();
    expect(container.textContent).toBe('xyz');

    $items.value = ['m'];
    await Promise.resolve();
    expect(container.textContent).toBe('m');
  });

  it('cleans up multi-node fallback content when switching to rendered rows', async () => {
    const $items = signal<number[]>([]);

    scope = mount(
      () =>
        For({
          each: $items,
          fallback: () => {
            const first = document.createElement('span');
            first.textContent = 'A';
            const second = document.createElement('span');
            second.textContent = 'B';
            return [first, second];
          },
          children: (item) => {
            const div = document.createElement('div');
            div.textContent = String(item);
            return div;
          },
        }),
      container,
    );

    await Promise.resolve();
    expect(container.textContent).toBe('AB');

    $items.value = [1];
    await Promise.resolve();

    expect(container.textContent).toBe('1');
  });

  it('destroys component fallback scope when switching to rendered rows', async () => {
    const $items = signal<number[]>([]);
    const fallbackCleaned: string[] = [];

    const Empty = () => {
      onCleanupFromTestScope(() => fallbackCleaned.push('empty'));
      const p = document.createElement('p');
      p.textContent = 'empty';
      return p;
    };

    scope = mount(
      () =>
        For({
          each: $items,
          fallback: () => createComponent(Empty),
          children: (item) => {
            const div = document.createElement('div');
            div.textContent = String(item);
            return div;
          },
        }),
      container,
    );

    expect(container.textContent).toBe('empty');
    expect(fallbackCleaned).toEqual([]);

    $items.value = [1];
    await Promise.resolve();

    expect(container.textContent).toBe('1');
    expect(fallbackCleaned).toEqual(['empty']);
  });

  it('disposes row effects on scope dispose', async () => {
    const $items = signal([1, 2]);
    const cleaned: number[] = [];

    scope = mount(
      () =>
        For({
          each: $items,
          children: (item) => {
            onCleanupFromTestScope(() => cleaned.push(item));
            const div = document.createElement('div');
            div.textContent = String(item);
            return div;
          },
        }),
      container,
    );

    await Promise.resolve();
    expect(container.childNodes.length).toBeGreaterThan(0);

    unmount(scope);
    scope = null;

    expect(cleaned).toEqual([1, 2]);
  });

  it('disposes all multi-node row scopes on scope dispose', async () => {
    const $items = signal([
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ]);
    const cleaned: string[] = [];

    scope = mount(
      () =>
        For({
          each: () => $items.value,
          key: (item) => item.id,
          children: (item) => {
            const id = item().id;
            onCleanupFromTestScope(() => cleaned.push(id));
            const head = document.createElement('span');
            head.textContent = `${item().label}h`;
            const tail = document.createElement('span');
            tail.textContent = `${item().label}t`;
            return [head, tail];
          },
        }),
      container,
    );

    await Promise.resolve();
    expect(container.querySelectorAll('span').length).toBe(4);

    unmount(scope);
    scope = null;

    expect(cleaned).toEqual(['a', 'b']);
  });
  // it should work with reactive data object update
  it('should work with reactive data object update', async () => {
    const $items = signal([{ id: 'a', label: 'A' }]);

    scope = mount(
      () =>
        For({
          get each() {
            return $items.value;
          },
          key: (item) => item.id,
          children: (item) => {
            const div = document.createElement('div');
            // Use effect to create a reactive binding, like compiled _insert$ does
            effect(() => {
              div.textContent = item().label;
            });
            return div;
          },
        }),
      container,
    );

    await Promise.resolve();
    expect(container.textContent).toBe('A');

    $items.value[0].label = 'C';
    await Promise.resolve();
    expect(container.textContent).toBe('C');
  });

  it('should perfectly simulate benchmark update every 10th row', async () => {
    // 1. Setup the exact same structure as the benchmark
    const data = signal(Array.from({ length: 25 }, (_, i) => ({ id: i, label: `Row ${i}` })));

    let renderCount = 0;

    scope = mount(
      () =>
        For({
          get each() {
            return data.value;
          },
          key: (item: any) => item.id,
          children: (item: any) => {
            renderCount++;
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            // This is exactly what the Babel plugin outputs: _insert$(..., () => props.item.label)
            // It creates a binding for the label property
            // _insert$ internally wraps the function in an effect
            effect(() => {
              td.textContent = item().label;
            });
            tr.appendChild(td);
            return tr;
          },
        }),
      container,
    );

    // Initial mount check
    await Promise.resolve();
    expect(renderCount).toBe(25);
    const rows = container.querySelectorAll('tr');
    expect(rows.length).toBe(25);
    expect(rows[0].textContent).toBe('Row 0');
    expect(rows[10].textContent).toBe('Row 10');

    // 2. Simulate "Update every 10th row"
    for (let i = 0; i < data.value.length; i += 10) {
      // Must mutate via data.value to trigger the proxy!
      data.value[i].label += ' !!!';
    }

    await Promise.resolve();

    // 3. Verify exactly how the dom changes
    const updatedRows = container.querySelectorAll('tr');
    expect(updatedRows[0].textContent).toBe('Row 0 !!!');
    expect(updatedRows[1].textContent).toBe('Row 1');
    expect(updatedRows[10].textContent).toBe('Row 10 !!!');
    expect(updatedRows[20].textContent).toBe('Row 20 !!!');

    // 4. Verify that Row rendering function was NOT run again! (i.e. we correctly reused everything and just re-ran effects)
    expect(renderCount).toBe(25);
  });

  // Component children
  //
  // The For renderer added support for rows that return a Component instance
  // (e.g. `<For>{(item) => <Row item={item}/>}</For>` after Babel transform).
  // These tests pin the contract:
  //   1. Initial mount renders the component's DOM in order.
  //   2. Reorder via key reuses the mounted instances (no remount) and the DOM
  //      order matches.
  //   3. Removing a row destroys the component scope so onCleanup runs.
  describe('component children', () => {
    it('mounts each row through Component.mount and renders DOM in order', () => {
      const items = signal([1, 2, 3]);
      const Row = (props: { value: number }) => {
        const div = document.createElement('div');
        div.className = 'row';
        div.textContent = `r${props.value}`;
        return div;
      };

      scope = mount(
        () =>
          For({
            each: items,
            key: (v) => v,
            children: (v) => createComponent(Row, { value: v() }),
          }),
        container,
      );

      const rows = container.querySelectorAll('.row');
      expect(rows.length).toBe(3);
      expect([...rows].map((n) => n.textContent)).toEqual(['r1', 'r2', 'r3']);
    });

    it('reorder reuses component instances and only moves their DOM', async () => {
      const items = signal([1, 2, 3]);
      const renderCalls: number[] = [];
      const Row = (props: { value: number }) => {
        renderCalls.push(props.value);
        const div = document.createElement('div');
        div.className = 'row';
        div.textContent = `r${props.value}`;
        return div;
      };

      scope = mount(
        () =>
          For({
            each: items,
            key: (v) => v,
            children: (v) => createComponent(Row, { value: v() }),
          }),
        container,
      );

      const initialNodes = [...container.querySelectorAll('.row')];
      expect(renderCalls).toEqual([1, 2, 3]);

      items.value = [3, 1, 2];
      await Promise.resolve();

      const afterNodes = [...container.querySelectorAll('.row')];
      expect(afterNodes.map((n) => n.textContent)).toEqual(['r3', 'r1', 'r2']);
      // Same instances reused — no second Row() render call
      expect(renderCalls).toEqual([1, 2, 3]);
      // Node identity preserved (reused, not recreated)
      expect(afterNodes.includes(initialNodes[0])).toBe(true);
      expect(afterNodes.includes(initialNodes[1])).toBe(true);
      expect(afterNodes.includes(initialNodes[2])).toBe(true);
    });

    it('removing a row disposes the row scope so onCleanup runs', async () => {
      const items = signal([1, 2]);
      const cleanups: number[] = [];
      const Row = (props: { value: number }) => {
        // Register a cleanup on the row's scope (the active scope when the
        // component renders is the per-row For scope)
        onCleanupFromTestScope(() => cleanups.push(props.value));
        const div = document.createElement('div');
        div.textContent = `r${props.value}`;
        return div;
      };

      scope = mount(
        () =>
          For({
            each: items,
            key: (v) => v,
            children: (v) => createComponent(Row, { value: v() }),
          }),
        container,
      );

      items.value = [2];
      await Promise.resolve();
      expect(cleanups).toEqual([1]);
    });
  });

  // Mixed / edge-case children
  //
  // The single-pass `mount` helper accepts arrays of arbitrary depth, mixed
  // Component + Element children, falsy short-circuits, and very large
  // reorders. These tests pin the boundaries.
  describe('mixed / edge-case children', () => {
    it('handles nested arrays in children() (recursive walk)', () => {
      const items = signal([1, 2]);
      scope = mount(
        () =>
          For({
            each: items,
            key: (n) => n,
            children: (n) => {
              const value = n();
              const a = document.createElement('span');
              a.className = 'a';
              a.textContent = `a${value}`;
              const b = document.createElement('span');
              b.className = 'b';
              b.textContent = `b${value}`;
              return [a, b];
            },
          }),
        container,
      );

      expect([...container.querySelectorAll('span')].map((s) => s.textContent)).toEqual([
        'a1',
        'b1',
        'a2',
        'b2',
      ]);
    });

    it('skips null/false children without inserting nodes', () => {
      const items = signal([1, 2, 3]);
      scope = mount(
        () =>
          For({
            each: items,
            key: (n) => n,
            children: (n) => {
              const value = n();
              if (value === 2) return null as any;
              const div = document.createElement('div');
              div.textContent = String(value);
              return div;
            },
          }),
        container,
      );
      const text = container.textContent ?? '';
      expect(text.includes('1')).toBe(true);
      expect(text.includes('3')).toBe(true);
      // No DOM node was inserted for n=2
      expect(container.querySelectorAll('div').length).toBe(2);
    });

    it('mixes Component and Element rows in the same list', () => {
      const items = signal([1, 2, 3, 4]);
      const Row = (props: { value: number }) => {
        const div = document.createElement('div');
        div.className = 'cmp';
        div.textContent = `c${props.value}`;
        return div;
      };
      scope = mount(
        () =>
          For({
            each: items,
            key: (n) => n,
            children: (n) => {
              const value = n();
              return value % 2 === 0
                ? createComponent(Row, { value })
                : (() => {
                    const div = document.createElement('div');
                    div.className = 'el';
                    div.textContent = `e${value}`;
                    return div;
                  })();
            },
          }),
        container,
      );

      const all = [...container.querySelectorAll('div')];
      expect(all.length).toBe(4);
      expect(all.map((d) => d.textContent)).toEqual(['e1', 'c2', 'e3', 'c4']);
      expect(all[0].className).toBe('el');
      expect(all[1].className).toBe('cmp');
    });

    it('handles a large keyed shuffle (50 items) with identity preservation', async () => {
      const initial = Array.from({ length: 50 }, (_, i) => ({ id: i, label: `i${i}` }));
      const items = signal(initial);
      scope = mount(
        () =>
          For({
            each: items,
            key: (it) => it.id,
            children: (it) => {
              const div = document.createElement('div');
              div.dataset.id = String(it().id);
              div.textContent = it().label;
              return div;
            },
          }),
        container,
      );

      const before = new Map<number, HTMLElement>();
      for (const el of container.querySelectorAll<HTMLElement>('[data-id]')) {
        before.set(Number(el.dataset.id), el);
      }
      expect(before.size).toBe(50);

      // Deterministic shuffle: reverse the list.
      items.value = [...initial].reverse();
      await Promise.resolve();

      const after = [...container.querySelectorAll<HTMLElement>('[data-id]')];
      expect(after.length).toBe(50);
      // Order should now be reversed.
      expect(after.map((el) => Number(el.dataset.id))).toEqual(
        Array.from({ length: 50 }, (_, i) => 49 - i),
      );
      // Every element identity is preserved — no remount.
      for (const el of after) {
        const id = Number(el.dataset.id);
        expect(el).toBe(before.get(id));
      }
    });

    it('toggles fallback ↔ items, then back, without leaking nodes', async () => {
      const items = signal<number[]>([]);
      scope = mount(
        () =>
          For({
            each: items,
            key: (n) => n,
            fallback: () => {
              const p = document.createElement('p');
              p.textContent = 'empty';
              return p;
            },
            children: (n) => {
              const div = document.createElement('div');
              div.textContent = String(n);
              return div;
            },
          }),
        container,
      );

      expect(container.textContent).toBe('empty');

      items.value = [1, 2];
      await Promise.resolve();
      expect(container.querySelector('p')).toBeNull();
      expect(container.querySelectorAll('div').length).toBe(2);

      items.value = [];
      await Promise.resolve();
      expect(container.textContent).toBe('empty');
      expect(container.querySelectorAll('div').length).toBe(0);

      items.value = [3, 4, 5];
      await Promise.resolve();
      expect(container.querySelector('p')).toBeNull();
      expect(container.querySelectorAll('div').length).toBe(3);
    });

    it('updates an entry in place whose key matches but identity differs', async () => {
      let mountCount = 0;
      const items = signal([{ id: 1, v: 'a' }]);
      scope = mount(
        () =>
          For({
            each: items,
            key: (it) => it.id,
            children: (it) => {
              mountCount++;
              const div = document.createElement('div');
              effect(() => {
                div.textContent = it().v;
              });
              return div;
            },
          }),
        container,
      );
      expect(mountCount).toBe(1);
      expect(container.textContent).toBe('a');

      items.value = [{ id: 1, v: 'b' }];
      await Promise.resolve();
      // Same key, different identity → updated in place via item().
      expect(mountCount).toBe(1);
      expect(container.textContent).toBe('b');
    });

    it('throws TypeError when children is not a function (after array unwrap)', () => {
      // The babel pipeline unwraps a 1-element function array, but anything
      // else (a raw value, a 2-element array, an empty array) is a misuse
      // and should fail loudly at construction rather than mid-effect.
      expect(() =>
        For({
          each: [1, 2],
          // Plain value — not a function, not an unwrappable array.
          children: 'oops' as any,
        }),
      ).toThrow(TypeError);
    });
  });

  describe('scope inheritance on reactive updates', () => {
    it('lets rows added during a reactive update inject from an ancestor scope', async () => {
      const KEY = Symbol('theme');
      const $items = signal<number[]>([1]);
      const injected: Array<string | undefined> = [];

      scope = mount(() => {
        // provide() in the owner scope, above <For>.
        provide(KEY, 'dark');
        return For({
          each: $items,
          children: (item) => {
            // inject() must resolve through the row scope → owner scope chain,
            // even for rows created during a later reactive flush.
            injected.push(inject<string>(KEY));
            const div = document.createElement('div');
            div.textContent = `${item}:${inject<string>(KEY)}`;
            return div;
          },
        });
      }, container);

      // Initial synchronous mount.
      expect(container.textContent).toBe('1:dark');
      expect(injected).toEqual(['dark']);

      // Reactive update adds new rows — these are created inside the scheduler
      // flush, where the template active scope is not set. Before the fix they
      // would inject `undefined`.
      $items.value = [1, 2, 3];
      await Promise.resolve();

      expect(container.textContent).toBe('1:dark2:dark3:dark');
      expect(injected).toEqual(['dark', 'dark', 'dark']);
    });

    it('disposes row scopes as children of the owner scope (no leak on update)', async () => {
      const $items = signal<number[]>([1, 2]);
      const cleaned: number[] = [];

      scope = mount(
        () =>
          For({
            each: $items,
            key: (item) => item,
            children: (item) => {
              const value = item();
              onCleanupFromTestScope(() => cleaned.push(value));
              const div = document.createElement('div');
              div.textContent = String(value);
              return div;
            },
          }),
        container,
      );

      expect(container.textContent).toBe('12');

      // Remove item 1; its row scope must dispose and fire onCleanup.
      $items.value = [2];
      await Promise.resolve();
      expect(container.textContent).toBe('2');
      expect(cleaned).toContain(1);

      // Remaining row 2 disposed when the whole For is torn down.
      unmount(scope);
      scope = null;
      expect(cleaned).toContain(2);
    });
  });
});

describe('for edge paths', () => {
  it('cleans a row scope when the row renderer throws', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const owner = createScope(null);
    let cleaned = 0;
    try {
      runWithScope(owner, () => {
        expect(() =>
          For({
            each: [1],
            children: () => {
              onCleanupFromTestScope(() => cleaned++);
              throw new Error('row failed');
            },
          }),
        ).toThrow('row failed');
      });
      expect(cleaned).toBe(1);
    } finally {
      disposeScope(owner);
      root.remove();
    }
  });

  it('cleans a fallback scope when the fallback renderer throws', () => {
    const owner = createScope(null);
    let cleaned = 0;
    try {
      runWithScope(owner, () => {
        expect(() =>
          For({
            each: [],
            children: () => document.createElement('i'),
            fallback: () => {
              onCleanupFromTestScope(() => cleaned++);
              throw new Error('fallback failed');
            },
          }),
        ).toThrow('fallback failed');
      });
      expect(cleaned).toBe(1);
    } finally {
      disposeScope(owner);
    }
  });

  it('recognizes the public For marker and stops updates after scope dispose', async () => {
    const items = signal([1]);
    const root = document.createElement('div');
    document.body.append(root);
    const owner = mount(
      () => For({ each: items, children: (item) => document.createTextNode(String(item)) }),
      root,
    );

    expect(isFor(For)).toBe(true);
    expect(isFor({})).toBe(false);
    unmount(owner);
    items.value = [2];
    await Promise.resolve();
    expect(root.textContent).toBe('1');

    root.remove();
  });

  it('tracks and cleans up DocumentFragment rows cleanly', async () => {
    const $items = signal(['a', 'b']);
    const root = document.createElement('div');
    document.body.append(root);

    const owner = mount(
      () =>
        For({
          each: $items,
          key: (item) => item,
          children: (item) => {
            const frag = document.createDocumentFragment();
            const first = document.createElement('span');
            first.textContent = `${item()}1`;
            const second = document.createElement('span');
            second.textContent = `${item()}2`;
            frag.append(first, second);
            return frag;
          },
        }),
      root,
    );

    expect(root.textContent).toBe('a1a2b1b2');

    $items.value = ['b'];
    await Promise.resolve();
    expect(root.textContent).toBe('b1b2');

    unmount(owner);
    root.remove();
  });

  it('mounts and destroys Component rows cleanly', async () => {
    const $items = signal(['x', 'y']);
    const destroyed: string[] = [];
    const root = document.createElement('div');
    document.body.append(root);

    const Row = (props: { label: string }) => {
      onCleanupFromTestScope(() => destroyed.push(props.label));
      const el = document.createElement('em');
      el.textContent = props.label;
      return el;
    };

    const owner = mount(
      () =>
        For({
          each: $items,
          key: (item) => item,
          children: (item) => createComponent(Row, { label: item() }),
        }),
      root,
    );

    expect(root.textContent).toBe('xy');

    $items.value = ['y'];
    await Promise.resolve();
    expect(root.textContent).toBe('y');
    expect(destroyed).toEqual(['x']);

    unmount(owner);
    root.remove();
  });
});
