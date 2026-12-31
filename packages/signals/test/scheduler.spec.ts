import { describe, expect, it, vi } from 'vitest';
import { batch, effect, nextTick, signal, watch } from '../src';

describe('batch public contract', () => {
  it('coalesces nested writes until the outer batch closes', () => {
    const source = signal(0);
    const runs: number[] = [];
    const stop = effect(() => runs.push(source.value));

    batch(() => {
      source.value = 1;
      batch(() => {
        source.value = 2;
        expect(runs).toEqual([0]);
      });
      expect(runs).toEqual([0]);
    });

    expect(runs).toEqual([0, 2]);
    stop.effect.stop();
  });

  it('flushes pending effects before rethrowing a batch body error', () => {
    const source = signal(0);
    const run = vi.fn(() => source.value);
    const stop = effect(run);
    run.mockClear();

    expect(() =>
      batch(() => {
        source.value = 1;
        throw new Error('batch body failed');
      }),
    ).toThrow('batch body failed');

    expect(run).toHaveBeenCalledOnce();
    stop.effect.stop();
  });

  it('rethrows an effect flush error when the batch body succeeds', () => {
    const source = signal(0);
    const failure = new Error('batched effect failed');
    const stop = effect(() => {
      if (source.value === 1) throw failure;
    });

    expect(() => {
      batch(() => {
        source.value = 1;
      });
    }).toThrow(failure);
    stop.effect.stop();
  });

  it('does not rerun effect if signal value is rolled back to original within batch', () => {
    const source = signal(0);
    const run = vi.fn(() => source.value);
    const stop = effect(run);
    run.mockClear();

    batch(() => {
      source.value = 1;
      source.value = 0;
    });

    expect(run).not.toHaveBeenCalled();
    stop.effect.stop();
  });

  it('does not rerun effect if signal value is read and then rolled back to original within batch', () => {
    const source = signal(0);
    const run = vi.fn(() => source.value);
    const stop = effect(run);
    run.mockClear();

    batch(() => {
      source.value = 1;
      expect(source.value).toBe(1);
      source.value = 0;
    });

    expect(run).not.toHaveBeenCalled();
    stop.effect.stop();
  });
});

describe('post flush scheduling', () => {
  it('runs an effect once after a batch and deduplicates writes', async () => {
    const count = signal(0);
    const seen: number[] = [];
    effect(() => seen.push(count.value), { flush: 'post' });

    batch(() => {
      count.value = 1;
      count.value = 2;
    });

    expect(seen).toEqual([0]);
    await nextTick();
    expect(seen).toEqual([0, 2]);
  });

  it('stops a queued post effect before it runs', async () => {
    const count = signal(0);
    let runs = 0;
    const runner = effect(
      () => {
        count.value;
        runs++;
      },
      { flush: 'post' },
    );

    count.value++;
    runner.effect.stop();
    await nextTick();
    expect(runs).toBe(1);
  });

  it('flushes the remaining effects and rethrows the first error', () => {
    const tasks: VoidFunction[] = [];
    const schedule = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((task) => {
      tasks.push(task);
    });
    const count = signal(0);
    const failure = new Error('post effect failed');
    const throwing = effect(
      () => {
        if (count.value === 1) throw failure;
      },
      { flush: 'post' },
    );
    const alsoThrowing = effect(
      () => {
        if (count.value === 1) throw new Error('second failure');
      },
      { flush: 'post' },
    );
    const seen: number[] = [];
    const recording = effect(() => seen.push(count.value), { flush: 'post' });

    try {
      count.value = 1;
      expect(tasks.shift()).toThrow(failure);
      expect(seen).toEqual([0, 1]);

      count.value = 2;
      tasks.shift()!();
      expect(seen).toEqual([0, 1, 2]);
    } finally {
      schedule.mockRestore();
      throwing.effect.stop();
      alsoThrowing.effect.stop();
      recording.effect.stop();
    }
  });

  it('supports post-flush watchers and cleanup', async () => {
    const count = signal(0);
    const values: number[] = [];
    const stop = watch(count, (value) => values.push(value), { flush: 'post' });

    count.value = 1;
    expect(values).toEqual([]);
    await nextTick();
    expect(values).toEqual([1]);

    stop();
    count.value = 2;
    await nextTick();
    expect(values).toEqual([1]);
  });
});
