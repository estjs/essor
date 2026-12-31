import { Suspense, lazy, renderToStream, renderToStringAsync, unsafeHTML } from 'essor/server';
import { provide } from 'essor';
import { App, PageDataKey, type Todo, fakeFetchTodos } from './main';
import type { ComponentFn } from 'essor';

export interface RenderResult {
  html: string;
  /** Resolved page data, serialized into the document for client hydration. */
  data: Todo[];
}

/**
 * Async SSR entry. The root component awaits its data source and calls
 * `provide()` AFTER the await — `renderToStringAsync` keeps the request's
 * reactive scope alive across await boundaries, so descendants can still
 * `inject()` the value. The whole tree is awaited before any HTML is
 * produced (TTFB = slowest data dependency).
 */
export async function render(): Promise<RenderResult> {
  let pageData: Todo[] = [];

  const AsyncRoot = async () => {
    pageData = await fakeFetchTodos();
    provide(PageDataKey, pageData); // after await — still request-scoped
    return <App />;
  };

  // `ComponentFn` does not model async components yet — renderToStringAsync
  // supports them at runtime (see packages/template/test/server/async.spec.ts).
  const html = await renderToStringAsync(AsyncRoot as unknown as ComponentFn);
  return { html, data: pageData };
}

/**
 * Streaming SSR example entry. It intentionally keeps the lazy module request
 * inside the render so every browser visit observes a real shell followed by a
 * Suspense replacement chunk instead of a process-wide warmed cache.
 */
export function renderStream(signal?: AbortSignal): AsyncIterableIterator<string> {
  const StreamedBoundary = lazy(
    () =>
      new Promise<() => unknown>((resolve) => {
        setTimeout(
          () =>
            resolve(() =>
              unsafeHTML('<p data-test="stream-content">Streamed boundary content</p>'),
            ),
          180,
        );
      }),
  );

  const StreamingDocument = () => {
    const boundary = Suspense({
      children: () => StreamedBoundary({}),
      fallback: unsafeHTML('<p data-test="stream-fallback">Loading streamed boundary</p>'),
    });
    return unsafeHTML(
      `<!doctype html><html><head><meta charset="UTF-8"><title>Essor streaming SSR</title></head><body><main data-test="stream-root"><h1>Streaming SSR</h1>${String(boundary)}</main></body></html>`,
    );
  };

  return renderToStream(
    StreamingDocument as unknown as ComponentFn,
    {},
    {
      bootstrapChunkSize: 256,
      signal,
    },
  );
}
