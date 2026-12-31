# Server rendering and streaming

Essor provides two Promise-aware server-rendering paths:

- `renderToStringAsync` waits for the complete tree and returns one HTML string.
- `renderToStream` sends the synchronous shell first and then flushes resolved
  Suspense boundaries as they become ready.

Use `renderToWebStream` when the server framework accepts a Web `ReadableStream`.

## Sync vs async rendering

`renderToString` is strictly synchronous. If a component returns a Promise, it
**throws** — awaiting is impossible on the sync path, and silently serializing a
Promise would ship broken HTML:

```typescript
import { renderToString } from 'essor/server';

const AsyncPage = async () => { /* ... */ };

renderToString(AsyncPage, {});
// Error: renderToString received a Promise - use renderToStringAsync for async components.
```

`renderToStringAsync` is the Promise-aware, all-at-once variant:

```typescript
function renderToStringAsync<P>(
  component: ComponentFn<P>,
  props?: P,
  context?: SSRContext | null,
): Promise<string>
```

The entire tree is awaited before anything is sent: **TTFB equals the slowest
data dependency**. This is useful when the response status and error body must
remain fully controllable.

## Basic async usage

```typescript
import { renderToStringAsync } from 'essor/server';

async function App({ userId }) {
  const user = await fetchUser(userId);
  return (
    <main>
      <h1>Welcome, {user.name}</h1>
    </main>
  );
}

const html = await renderToStringAsync(App, { userId: '123' });
res.setHeader('Content-Type', 'text/html');
res.end(html);
```

The awaited component result is recursively unwrapped, including:

- `async` component functions;
- Promises nested in array results; and
- Promise-returning thunks (for example, compiled lazy children).

## Streaming APIs

### `renderToStream`

```typescript
import { renderToStream } from 'essor/server';

const stream = renderToStream(App, props?, options?);

for await (const chunk of stream) {
  response.write(chunk);
}
response.end();
```

`renderToStream` returns an `AsyncIterableIterator<string>`. The first iteration
renders the shell synchronously. The default shell chunk size is 8192 UTF-16
code units; set `bootstrapChunkSize` to use a different positive size. Chunking
never splits a UTF-16 surrogate pair, so joining the chunks reproduces the shell
without corrupting Unicode text.

The streaming root itself must be synchronous. Put asynchronous work behind
`Suspense`/`lazy` boundaries; an async root should use `renderToStringAsync`
instead. A boundary is emitted in the shell with an internal comment marker and
its fallback. When its promises resolve, Essor emits an inline replacement
script. The first replacement includes the small `$df` client helper; later
replacements reuse it. The scripts replace only an unresolved marker, so a
boundary that has already been hydrated is not overwritten.

A minimal Node-style response looks like this:

```typescript
import { renderToStream } from 'essor/server';

async function handle(request, response) {
  const controller = new AbortController();
  request.on('close', () => controller.abort());

  try {
    const stream = renderToStream(App, {}, {
      signal: controller.signal,
      nonce: response.locals?.cspNonce,
      onShellError: (error) => logger.error(error),
      onBoundaryError: (error) => logger.error(error),
    });

    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    for await (const chunk of stream) response.write(chunk);
    response.end();
  } catch {
    // A shell failure happens before the first chunk is yielded. If headers
    // have not been sent, the handler can still choose an error response.
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
}
```

### `renderToWebStream`

`renderToWebStream` has the same rendering semantics but returns a
`ReadableStream<Uint8Array>`:

```typescript
import { renderToWebStream } from 'essor/server';

const body = renderToWebStream(App, props, { nonce });
return new Response(body, {
  headers: { 'Content-Type': 'text/html; charset=utf-8' },
});
```

The stream encodes each string chunk with `TextEncoder`. Calling
`reader.cancel()` aborts the renderer, disposes its owner scope, and stops
waiting for unresolved boundaries. Passing an `AbortSignal` gives the same
cancellation behavior for either API. An already-aborted signal produces an
empty stream and does not invoke the component.

## Options and failure behavior

`StreamRenderOptions` supports:

- `context` — the per-request `SSRContext` used by server components such as
  `Portal`;
- `signal` — stop waiting when the request is disconnected or cancelled;
- `timeout` — stop waiting for unresolved boundaries after this many
  milliseconds;
- `bootstrapChunkSize` — positive shell chunk size in UTF-16 code units;
- `nonce` — add an escaped CSP nonce to every replacement `<script>`; and
- `onShellError` / `onBoundaryError` — observe render failures.

A shell error is reported to `onShellError` and rethrown. A boundary rejection
or boundary render error is reported to `onBoundaryError` (or logged to
`console.error` when no handler is supplied), and the stream continues with the
remaining boundaries. `timeout` and cancellation finish the iterator without
emitting unresolved boundary content. In every path the root scope is disposed
when the iterator or Web stream finishes.

## provide / inject across await

The request's reactive scope stays alive across `await` boundaries (via
`AsyncLocalStorage` on Node), so dependency injection works naturally in async
components — including `provide()` calls made **after** an `await`:

```typescript
import { provide, inject } from 'essor';

const PageDataKey = Symbol('page-data');

async function Parent() {
  const data = await loadPageData();
  provide(PageDataKey, data); // after await — still request-scoped
  return <Child />;
}

function Child() {
  const data = inject(PageDataKey);
  return <p>{data.title}</p>;
}
```

Concurrent renders never observe each other's scope — see [SSR Context & Request
Isolation](/en/server/ssr-context).

## Suspense semantics in SSR

With `renderToStringAsync`, data resolves before serialization, so the shipped
HTML contains the final content and not the fallback. With `renderToStream`,
the fallback is intentionally part of the initial shell and is replaced by the
boundary script when the lazy content resolves. This lets the server send useful
HTML immediately while preserving a deterministic marker for hydration.

## Choosing a rendering path

- Choose `renderToString` for a completely synchronous tree.
- Choose `renderToStringAsync` when the whole response must be resolved before
  headers/body are sent, or when the root component is async.
- Choose `renderToStream` / `renderToWebStream` when early shell delivery and
  progressive Suspense boundaries are more important than changing the status
  after the first chunk.

Once a streaming response has started with a `200`, an error in a later
boundary cannot change the HTTP status code. Use `onBoundaryError` for logging,
metrics, or an application-specific fallback strategy.
