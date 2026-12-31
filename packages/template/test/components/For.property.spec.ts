import { signal } from '@estjs/signals';
import { insert } from '../../src/insert';
import { For } from '../../src/components/For';
import { Show } from '../../src/components/Show';
import { onCleanup } from '../../src/scope';
import { mount, resetEnvironment, unmount } from '../test-utils';
import type { Scope } from '../../src/scope';

function createIntRng(seed: number) {
  let state = seed >>> 0;
  return (min: number, max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return min + (state % (max - min + 1));
  };
}

function uniqueSample(
  nextInt: (min: number, max: number) => number,
  min: number,
  max: number,
  maxLength: number,
) {
  const targetLen = nextInt(0, maxLength);
  const picked = new Set<number>();
  while (picked.size < targetLen) {
    picked.add(nextInt(min, max));
  }
  return [...picked];
}

describe('for reconciliation properties', () => {
  it('preserves keyed nodes in order and cleans removed rows exactly once', async () => {
    const nextInt = createIntRng(0x4f012345);

    for (let run = 0; run < 50; run++) {
      const stepCount = nextInt(1, 16);
      const lists = Array.from({ length: stepCount }, () => uniqueSample(nextInt, -20, 20, 12));

      resetEnvironment();
      const container = document.createElement('div');
      document.body.append(container);
      let scope: Scope | null = null;
      const items = signal([...lists[0]!]);
      const cleanupCounts = new Map<number, number>();

      try {
        scope = mount(
          () =>
            For({
              each: items,
              key: (item) => item,
              children: (item) => {
                const value = item();
                onCleanup(() => cleanupCounts.set(value, (cleanupCounts.get(value) ?? 0) + 1));
                const row = document.createElement('span');
                row.dataset.key = String(value);
                return row;
              },
            }),
          container,
        );

        let activeNodes = new Map(
          Array.from(container.querySelectorAll<HTMLElement>('span')).map((node) => [
            Number(node.dataset.key),
            node,
          ]),
        );
        let activeItems = [...lists[0]!];

        for (const nextItems of lists.slice(1)) {
          const removed = activeItems.filter((item) => !nextItems.includes(item));
          const previousNodes = activeNodes;
          const previousCleanupCounts = new Map(cleanupCounts);

          items.value = nextItems;
          await Promise.resolve();

          const nodes = Array.from(container.querySelectorAll<HTMLElement>('span'));
          expect(nodes.map((node) => Number(node.dataset.key))).toEqual(nextItems);
          const nextNodes = new Map(nodes.map((node) => [Number(node.dataset.key), node]));

          for (const item of nextItems) {
            if (previousNodes.has(item)) expect(nextNodes.get(item)).toBe(previousNodes.get(item));
          }
          for (const item of removed) {
            expect(cleanupCounts.get(item)).toBe((previousCleanupCounts.get(item) ?? 0) + 1);
          }
          for (const item of nextItems) {
            if (previousNodes.has(item)) {
              expect(cleanupCounts.get(item)).toBe(previousCleanupCounts.get(item));
            }
          }

          activeNodes = nextNodes;
          activeItems = [...nextItems];
        }

        const beforeUnmount = new Map(cleanupCounts);
        unmount(scope);
        scope = null;
        for (const item of activeItems) {
          expect(cleanupCounts.get(item)).toBe((beforeUnmount.get(item) ?? 0) + 1);
        }
      } finally {
        if (scope) unmount(scope);
        container.remove();
      }
    }
  });

  it('keeps nested Show branches aligned while keyed rows move, toggle, and unmount', async () => {
    const nextInt = createIntRng(0x6b7c8d9e);

    for (let run = 0; run < 50; run++) {
      const stepCount = nextInt(1, 14);
      const states = Array.from({ length: stepCount }, () => ({
        ids: uniqueSample(nextInt, 0, 7, 6),
        visible: Array.from({ length: 8 }, () => nextInt(0, 1) === 1),
      }));

      resetEnvironment();
      const container = document.createElement('div');
      document.body.append(container);
      let scope: Scope | null = null;
      const items = signal<number[]>([]);
      const visible = Array.from({ length: 8 }, () => signal(false));
      const branchCleanups = new Map<string, number>();
      const recordCleanup = (key: string) =>
        branchCleanups.set(key, (branchCleanups.get(key) ?? 0) + 1);

      try {
        scope = mount(
          () =>
            For({
              each: items,
              key: (id) => id,
              children: (id) => {
                const value = id();
                const row = document.createElement('li');
                row.dataset.id = String(value);
                insert(
                  row,
                  Show({
                    when: visible[value],
                    children: () => {
                      onCleanup(() => recordCleanup(`shown:${value}`));
                      const node = document.createElement('span');
                      node.textContent = `item-${value}`;
                      return node;
                    },
                    fallback: () => {
                      onCleanup(() => recordCleanup(`hidden:${value}`));
                      const node = document.createElement('small');
                      node.textContent = `hidden-${value}`;
                      return node;
                    },
                  }),
                );
                return row;
              },
            }),
          container,
        );

        let previousIds: number[] = [];
        let previousRows = new Map<number, HTMLLIElement>();
        let previousVisibility = new Map<number, boolean>();

        for (const state of states) {
          const previousCleanups = new Map(branchCleanups);
          items.value = [...state.ids];
          for (const [id, nextVisible] of state.visible.entries()) {
            visible[id]!.value = nextVisible;
          }
          await Promise.resolve();
          await Promise.resolve();

          const rows = Array.from(container.querySelectorAll<HTMLLIElement>('li'));
          expect(rows.map((row) => Number(row.dataset.id))).toEqual(state.ids);
          const nextRows = new Map(rows.map((row) => [Number(row.dataset.id), row]));

          for (const id of state.ids) {
            if (previousRows.has(id)) expect(nextRows.get(id)).toBe(previousRows.get(id));
            const row = nextRows.get(id)!;
            const isVisible = state.visible[id]!;
            expect(row.querySelector('span') !== null).toBe(isVisible);
            expect(row.querySelector('small') !== null).toBe(!isVisible);
          }

          for (const id of previousIds) {
            const wasVisible = previousVisibility.get(id)!;
            const isVisible = state.ids.includes(id) ? state.visible[id]! : wasVisible;
            const oldBranch = `${wasVisible ? 'shown' : 'hidden'}:${id}`;
            const shouldCleanup = !state.ids.includes(id) || wasVisible !== isVisible;
            expect(branchCleanups.get(oldBranch) ?? 0).toBe(
              (previousCleanups.get(oldBranch) ?? 0) + Number(shouldCleanup),
            );
          }

          previousIds = [...state.ids];
          previousRows = nextRows;
          previousVisibility = new Map(state.ids.map((id) => [id, state.visible[id]!]));
        }

        const activeBranches = previousIds.map(
          (id) => `${previousVisibility.get(id) ? 'shown' : 'hidden'}:${id}`,
        );
        const beforeUnmount = new Map(branchCleanups);
        unmount(scope);
        unmount(scope);
        scope = null;
        for (const branch of activeBranches) {
          expect(branchCleanups.get(branch)).toBe((beforeUnmount.get(branch) ?? 0) + 1);
        }
      } finally {
        if (scope) unmount(scope);
        container.remove();
      }
    }
  });
});
