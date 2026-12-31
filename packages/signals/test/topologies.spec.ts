import { describe, expect, it } from 'vitest';
import { type Signal, batch, computed, effect, effectScope, signal } from '../src';

describe('reactive DAG properties', () => {
  it('keeps later direct root dependencies linked after a batched computed update', () => {
    const roots = [signal(0), signal(0), signal(0)];
    const doubled = computed(() => roots[0]!.value + roots[0]!.value);
    const observations: number[][] = [];
    const runner = effect(() =>
      observations.push([...roots.map((root) => root.value), doubled.value]),
    );

    try {
      batch(() => {
        roots[0]!.value = 100;
        roots[2]!.value = -1;
      });
      roots[2]!.value = 0;

      expect(observations).toEqual([
        [0, 0, 0, 0],
        [100, 0, -1, 200],
        [100, 0, 0, 200],
      ]);
    } finally {
      runner.effect.stop();
    }
  });

  it('keeps later signal changes observable regardless of dependency read order', () => {
    for (const order of ['first-then-late', 'late-then-first'] as const) {
      const first = signal(0);
      const late = signal(0);
      const observations: number[][] = [];
      const runner = effect(() =>
        observations.push(
          order === 'first-then-late' ? [first.value, late.value] : [late.value, first.value],
        ),
      );

      try {
        batch(() => {
          first.value = 100;
          late.value = -1;
        });
        expect(observations).toEqual(
          order === 'first-then-late'
            ? [
                [0, 0],
                [100, -1],
              ]
            : [
                [0, 0],
                [-1, 100],
              ],
        );

        batch(() => {
          late.value = 0;
        });
        expect(observations.at(-1)).toEqual(order === 'first-then-late' ? [100, 0] : [0, 100]);
        expect(observations).toHaveLength(3);
      } finally {
        runner.effect.stop();
      }
    }
  });

  it('commits every later direct signal after an earlier computed dependency changes', () => {
    const leading = signal(0);
    const skippedA = signal(0);
    const skippedB = signal(0);
    const doubled = computed(() => leading.value * 2);
    const observations: number[][] = [];
    const runner = effect(() =>
      observations.push([leading.value, doubled.value, skippedA.value, skippedB.value]),
    );

    try {
      batch(() => {
        leading.value = 10;
        skippedA.value = -1;
        skippedB.value = -2;
      });
      expect(observations).toEqual([
        [0, 0, 0, 0],
        [10, 20, -1, -2],
      ]);

      skippedA.value = 0;
      expect(observations.at(-1)).toEqual([10, 20, 0, -2]);
      skippedB.value = 0;
      expect(observations.at(-1)).toEqual([10, 20, 0, 0]);
    } finally {
      runner.effect.stop();
    }
  });

  it('keeps random acyclic computed graphs consistent after batched root updates', () => {
    let state = 0x1a2b3c4d;
    const nextInt = (min: number, max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return min + (state % (max - min + 1));
    };

    for (let run = 0; run < 100; run++) {
      const defCount = nextInt(1, 24);
      const updateCount = nextInt(1, 16);
      const roots = [signal(0), signal(0), signal(0)];
      const nodes: Signal<number>[] = [...roots];
      const edges: Array<[number, number, number]> = [];

      for (let i = 0; i < defCount; i++) {
        const leftIndex = nextInt(0, nodes.length - 1);
        const rightIndex = nextInt(0, nodes.length - 1);
        const offset = nextInt(-20, 20);
        edges.push([leftIndex, rightIndex, offset]);
        const left = nodes[leftIndex]!;
        const right = nodes[rightIndex]!;
        nodes.push(computed(() => left.value + right.value + offset));
      }

      const observations: number[][] = [];
      const runner = effect(() => {
        observations.push(nodes.map((node) => node.value));
      });

      const expectedFor = (rootValues: readonly number[]): number[] => {
        const expected = [...rootValues];
        for (const [left, right, offset] of edges) {
          expected.push(expected[left]! + expected[right]! + offset);
        }
        return expected;
      };

      try {
        expect(observations[0]).toEqual(expectedFor([0, 0, 0]));
        for (let step = 0; step < updateCount; step++) {
          const values: [number, number, number] = [
            nextInt(-100, 100),
            nextInt(-100, 100),
            nextInt(-100, 100),
          ];
          const previous = [roots[0]!.value, roots[1]!.value, roots[2]!.value];
          const changed = values.some((value, index) => value !== previous[index]);
          const previousRuns = observations.length;
          batch(() => {
            roots[0]!.value = values[0];
            roots[1]!.value = values[1];
            roots[2]!.value = values[2];
          });
          expect(observations.at(-1)).toEqual(expectedFor(values));
          expect(observations).toHaveLength(previousRuns + (changed ? 1 : 0));
        }
        for (const snapshot of observations) {
          expect(snapshot).toEqual(expectedFor(snapshot.slice(0, 3)));
        }
      } finally {
        runner.effect.stop();
      }
    }
  });
});

it('deduplicates computed ownership across scopes and releases the scope index', () => {
  const source = signal(1);
  const derived = computed(() => source.value * 2);
  const first = effectScope();
  const second = effectScope();
  const firstRuns: number[] = [];
  const secondRuns: number[] = [];

  first.run(() => effect(() => firstRuns.push(derived.value)));
  first.run(() => effect(() => firstRuns.push(derived.value)));
  second.run(() => effect(() => secondRuns.push(derived.value)));

  expect(firstRuns).toEqual([2, 2]);
  expect(secondRuns).toEqual([2]);

  source.value = 2;
  expect(firstRuns).toEqual([2, 2, 4, 4]);
  expect(secondRuns).toEqual([2, 4]);

  first.stop();
  source.value = 3;
  expect(firstRuns).toEqual([2, 2, 4, 4]);
  expect(secondRuns).toEqual([2, 4, 6]);

  second.stop();
  expect(derived.value).toBe(6);
});

it('tracks a computed read directly by multiple scopes and cleans each owner link', () => {
  const source = signal(2);
  const derived = computed(() => source.value + 1);
  const first = effectScope();
  const second = effectScope();

  expect(first.run(() => derived.value)).toBe(3);
  expect(first.run(() => derived.value)).toBe(3);
  expect(second.run(() => derived.value)).toBe(3);

  source.value = 4;
  expect(first.run(() => derived.value)).toBe(5);
  first.stop();
  source.value = 5;
  expect(second.run(() => derived.value)).toBe(6);
  second.stop();
});
