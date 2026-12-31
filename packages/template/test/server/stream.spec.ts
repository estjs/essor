import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { effect, signal } from '@estjs/signals';
import { onDestroy } from '../../src/scope';
import { Suspense, lazy } from '../../src/server/components';
import { ssrComponent } from '../../src/server/render';
import { renderToStream, renderToWebStream } from '../../src/server/stream';
import { getRenderState } from '../../src/server/state';
import { unsafeHTML } from '../../src/server/serialize';

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function suspendedApp(loader: () => Promise<() => unknown>) {
  const Async = lazy(loader);
  return () =>
    Suspense({
      children: () => Async({}),
      fallback: unsafeHTML('<i>loading</i>'),
    });
}

describe('server/renderToStream', () => {
  it('rejects non-component roots before creating an iterator', () => {
    expect(() => renderToStream(null as never)).toThrow(TypeError);
  });

  it('keeps Unicode code points intact when the shell chunk size is one', async () => {
    const chunks: string[] = [];
    for await (const chunk of renderToStream(
      () => unsafeHTML('😀x'),
      {},
      { bootstrapChunkSize: 1 },
    )) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual(['😀', 'x']);
    expect(chunks.join('')).toBe('😀x');
  });

  it('reports shell errors and rethrows the original failure', async () => {
    const failure = new Error('shell failed');
    const onShellError = vi.fn();
    const stream = renderToStream(
      () => {
        throw failure;
      },
      {},
      { onShellError },
    );

    await expect(stream.next()).rejects.toBe(failure);
    expect(onShellError).toHaveBeenCalledWith(failure);
  });

  it('does not invoke a component when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const stream = renderToStream(
      () => {
        calls++;
        return unsafeHTML('<p>unexpected</p>');
      },
      {},
      { signal: controller.signal },
    );

    await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
    expect(calls).toBe(0);
  });

  it('uses the fallback chunk size for invalid sizes and emits an empty shell chunk', async () => {
    const stream = renderToStream(() => unsafeHTML(''), {}, { bootstrapChunkSize: Number.NaN });
    await expect(stream.next()).resolves.toEqual({ done: false, value: '' });
    await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
  });

  it('does not render when the signal aborts after iterator creation but before the first pull', async () => {
    const controller = new AbortController();
    let calls = 0;
    const stream = renderToStream(
      () => {
        calls++;
        return 'shell';
      },
      {},
      { signal: controller.signal },
    );

    controller.abort();
    await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
    expect(calls).toBe(0);
  });

  it('stops emitting shell chunks and disposes the owner after abort', async () => {
    const controller = new AbortController();
    const destroy = vi.fn();
    const stream = renderToStream(
      () => {
        onDestroy(destroy);
        return 'shell';
      },
      {},
      { signal: controller.signal, bootstrapChunkSize: 2 },
    );

    try {
      await expect(stream.next()).resolves.toEqual({ done: false, value: 'sh' });
      controller.abort();
      await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
      expect(destroy).toHaveBeenCalledOnce();
    } finally {
      await stream.return?.();
    }
  });

  it('falls back for zero and infinite bootstrap chunk sizes', async () => {
    for (const bootstrapChunkSize of [0, Number.POSITIVE_INFINITY]) {
      const stream = renderToStream(() => unsafeHTML('shell'), {}, { bootstrapChunkSize });
      await expect(stream.next()).resolves.toEqual({ done: false, value: 'shell' });
      await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
    }
  });

  it('stops waiting for a boundary when the caller aborts', async () => {
    const controller = new AbortController();
    const module = deferred<() => unknown>();
    const stream = renderToStream(
      suspendedApp(() => module.promise),
      {},
      { signal: controller.signal },
    );

    await expect(stream.next()).resolves.toMatchObject({
      done: false,
      value: expect.stringContaining('loading'),
    });
    controller.abort();
    await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
    module.resolve(() => unsafeHTML('<b>late</b>'));
  });

  it('closes a pending iterator pull without waiting for a lazy component', async () => {
    const module = deferred<() => unknown>();
    const destroy = vi.fn();
    const App = suspendedApp(() => module.promise);
    const stream = renderToStream(() => {
      onDestroy(destroy);
      return App();
    });

    await expect(stream.next()).resolves.toMatchObject({ done: false });
    const pending = stream.next();
    const closed = stream.return!();
    const done = { done: true, value: undefined };
    try {
      await expect(Promise.race([closed, setImmediate('still waiting')])).resolves.toEqual(done);
      await expect(pending).resolves.toEqual(done);
      expect(destroy).toHaveBeenCalledOnce();
    } finally {
      module.resolve(() => unsafeHTML('<b>unused</b>'));
      await closed;
    }
  });

  it('propagates an injected iterator error without waiting for a lazy component', async () => {
    const module = deferred<() => unknown>();
    const failure = new Error('destination failed');
    const stream = renderToStream(suspendedApp(() => module.promise));

    await stream.next();
    const pending = stream.next();
    const thrown = stream.throw!(failure);
    try {
      await expect(Promise.race([thrown, setImmediate('still waiting')])).rejects.toBe(failure);
      await expect(pending).resolves.toEqual({ done: true, value: undefined });
    } finally {
      module.resolve(() => 'unused');
      await thrown.catch(() => {});
    }
  });

  it('routes rejected boundaries to the supplied error handler', async () => {
    const failure = new Error('boundary rejected');
    const onBoundaryError = vi.fn();
    const module = deferred<() => unknown>();
    const stream = renderToStream(
      suspendedApp(() => module.promise),
      {},
      { onBoundaryError },
    );

    await stream.next();
    module.promise.catch(() => {});
    module.resolve(() => {
      throw failure;
    });
    await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
    expect(onBoundaryError).toHaveBeenCalledWith(failure);
  });

  it('continues after a boundary handler throws and after a boundary yields no content', async () => {
    const pending = Promise.resolve();
    const handler = vi.fn(() => {
      throw new Error('handler failed');
    });
    const App = () => {
      getRenderState()!.streaming!.deferred.push(
        { id: 'empty', promises: [pending], render: () => null },
        {
          id: 'broken',
          promises: [pending],
          render: () => {
            throw new Error('boundary failed');
          },
        },
      );
      return 'shell';
    };
    const stream = renderToStream(App, {}, { onBoundaryError: handler });

    await expect(stream.next()).resolves.toEqual({ done: false, value: 'shell' });
    await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
    expect(handler).toHaveBeenCalledWith(expect.any(Error));
  });

  it('reports rejected deferred promises through the boundary error path', async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<unknown>((_resolve, rejectPromise) => {
      reject = rejectPromise;
    });
    const failure = new Error('deferred promise rejected');
    const onBoundaryError = vi.fn();
    const App = () => {
      getRenderState()!.streaming!.deferred.push({
        id: 'manual',
        promises: [pending],
        render: () => '<b>unreachable</b>',
      });
      return 'shell';
    };
    const stream = renderToStream(App, {}, { onBoundaryError });
    await expect(stream.next()).resolves.toEqual({ done: false, value: 'shell' });
    const nextChunk = stream.next();
    reject(failure);

    await expect(nextChunk).resolves.toEqual({ done: true, value: undefined });
    expect(onBoundaryError).toHaveBeenCalledWith(failure);
  });

  it('ends a stalled stream when its timeout expires', async () => {
    const stream = renderToStream(
      suspendedApp(() => new Promise(() => {})),
      {},
      { timeout: 0 },
    );

    await expect(stream.next()).resolves.toMatchObject({
      done: false,
      value: expect.stringContaining('loading'),
    });
    await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
  });

  it('releases root and nested component owners when the async iterator is stopped early', async () => {
    const source = signal(0);
    let rootEffectRuns = 0;
    let childEffectRuns = 0;
    let rootDestroyed = 0;
    let childDestroyed = 0;

    const Child = () => {
      onDestroy(() => childDestroyed++);
      effect(() => {
        source.value;
        childEffectRuns++;
      });
      return unsafeHTML('<b>child</b>');
    };
    const App = () => {
      onDestroy(() => rootDestroyed++);
      effect(() => {
        source.value;
        rootEffectRuns++;
      });
      return [
        ssrComponent(Child),
        Suspense({
          children: () => lazy(() => new Promise(() => {}))({}),
          fallback: 'loading',
        }),
      ];
    };
    const stream = renderToStream(App);

    for await (const chunk of stream) {
      expect(chunk).toContain('child');
      expect(chunk).toContain('loading');
      break;
    }

    expect(childDestroyed).toBe(1);
    expect(rootDestroyed).toBe(1);
    source.value = 1;
    expect(childEffectRuns).toBe(1);
    expect(rootEffectRuns).toBe(1);
  });

  it('emits a replacement chunk after a suspended boundary resolves', async () => {
    const module = deferred<() => unknown>();
    const stream = renderToStream(
      suspendedApp(() => module.promise),
      {},
      { bootstrapChunkSize: 4096 },
    );

    await expect(stream.next()).resolves.toMatchObject({
      done: false,
      value: '<!--$!s:s0--><i>loading</i><!--/-->',
    });
    module.resolve(() => unsafeHTML('<b>ready</b>'));
    const replacement = await stream.next();
    expect(replacement.done).toBe(false);
    expect(replacement.value).toContain('$df("s0","\\u003cb>ready\\u003c/b>")');
    await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
  });

  it('keeps retrying the same boundary when a loaded component suspends again', async () => {
    const outer = deferred<() => unknown>();
    const inner = deferred<() => unknown>();
    const loadInner = vi.fn(() => inner.promise);
    const Inner = lazy(loadInner);
    const stream = renderToStream(suspendedApp(() => outer.promise));

    try {
      await expect(stream.next()).resolves.toMatchObject({
        done: false,
        value: '<!--$!s:s0--><i>loading</i><!--/-->',
      });
      outer.resolve(() => Inner({}));
      const replacement = stream.next();
      await expect(Promise.race([replacement, setImmediate('waiting')])).resolves.toBe('waiting');
      expect(loadInner).toHaveBeenCalledOnce();
      inner.resolve(() => 'ready');
      await expect(replacement).resolves.toMatchObject({
        done: false,
        value: expect.stringContaining('$df("s0","ready")'),
      });
      await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
    } finally {
      outer.resolve(() => 'unused');
      inner.resolve(() => 'unused');
      await stream.return?.();
    }
  });

  it('logs boundary errors when no error handler is supplied', async () => {
    const failure = new Error('lazy load failed');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stream = renderToStream(suspendedApp(() => Promise.reject(failure)));

    try {
      await stream.next();
      await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
      expect(log).toHaveBeenCalledWith('[essor] SSR boundary failed:', failure);
    } finally {
      await stream.return?.();
      log.mockRestore();
    }
  });

  it('errors the web stream when shell rendering throws', async () => {
    const failure = new Error('web shell failed');
    const stream = renderToWebStream(() => {
      throw failure;
    });
    const reader = stream.getReader();
    await expect(reader.read()).rejects.toBe(failure);
    reader.releaseLock();
  });

  it('forwards caller abort while a web stream waits on a boundary', async () => {
    const controller = new AbortController();
    const module = deferred<() => unknown>();
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
    const stream = renderToWebStream(
      suspendedApp(() => module.promise),
      {},
      { signal: controller.signal },
    );
    const reader = stream.getReader();

    try {
      await expect(reader.read()).resolves.toMatchObject({ done: false });
      const pendingRead = reader.read();
      controller.abort();
      await expect(pendingRead).resolves.toEqual({ done: true, value: undefined });
      expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    } finally {
      module.resolve(() => unsafeHTML('<b>unused</b>'));
      reader.releaseLock();
    }
  });

  it('cancels a web stream while the renderer is waiting on a boundary', async () => {
    const source = signal(0);
    const module = deferred<() => unknown>();
    let effectRuns = 0;
    const LazyApp = suspendedApp(() => module.promise);
    const App = () => {
      effect(() => {
        source.value;
        effectRuns++;
      });
      return LazyApp();
    };
    const stream = renderToWebStream(App);
    const reader = stream.getReader();

    try {
      const shell = await reader.read();
      expect(new TextDecoder().decode(shell.value)).toContain('loading');
      await reader.cancel();
      source.value = 1;
      expect(effectRuns).toBe(1);
    } finally {
      module.resolve(() => unsafeHTML('<b>unused</b>'));
      reader.releaseLock();
    }
  });
});
