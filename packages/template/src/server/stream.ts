/**
 * Streaming SSR engines (`renderToStream` for Node, `renderToWebStream` for
 * Fetch/Web Streams) with out-of-order `<Suspense>` boundary flushing via an
 * inline `$df(id, html)` swap script, `AbortSignal` cancellation, and timeouts.
 */

import { escapeHTML } from '@estjs/shared';
import { type Scope, createScope, disposeScope, runWithScope } from '../scope';
import {
  type DeferredBoundary,
  type RenderState,
  type SSRContext,
  createRenderState,
  runWithRenderState,
} from './state';
import { STREAM_SUSPENSE_PREFIX } from './components';
import { assertSyncRenderResult } from './render';
import { resolveValue } from './serialize';

type Component<P> = (props: P) => unknown;
type BoundaryErrorHandler = (error: unknown) => void;

export interface StreamRenderOptions {
  context?: SSRContext;
  signal?: AbortSignal;
  timeout?: number;
  bootstrapChunkSize?: number;
  nonce?: string;
  onShellError?: BoundaryErrorHandler;
  onBoundaryError?: BoundaryErrorHandler;
}

const SWAP_FUNCTION =
  'function $df(id,html){var script=document.currentScript;if(script)script.remove();' +
  `var m=$df.m||($df.m=new Map()),k="${STREAM_SUSPENSE_PREFIX}"+id,s=m.get(k);` +
  'if(s)m.delete(k);else{var w=$df.w;' +
  'if(!w||!w.currentNode.isConnected)w=$df.w=document.createTreeWalker(document,128);' +
  'while(w.nextNode()){var d=w.currentNode.data;if(d===k){s=w.currentNode;break}' +
  `if(d.slice(0,4)==="${STREAM_SUSPENSE_PREFIX}")m.set(d,w.currentNode)}}` +
  'for(var p=s;p;p=p.parentNode)if(p.__essorHydrated){s=null;break}' +
  'if(!s||!s.isConnected)return;var dep=0,n=s.nextSibling;' +
  `while(n){if(n.nodeType===8){if(n.data==="$"||n.data.slice(0,4)==="${STREAM_SUSPENSE_PREFIX}")dep++;else if(n.data==="/"){if(!dep)break;dep--}}` +
  'var x=n.nextSibling;n.remove();n=x}' +
  'var range=document.createRange();range.setStartBefore(s);' +
  'var content=range.createContextualFragment(html);' +
  'var fw=document.createTreeWalker(content,128);' +
  `while(fw.nextNode()){var fd=fw.currentNode.data;if(fd.slice(0,4)==="${STREAM_SUSPENSE_PREFIX}")m.set(fd,fw.currentNode)}` +
  's.data="$";s.parentNode.insertBefore(content,n);' +
  'if($df.w&&$df.w.currentNode===s&&n)$df.w.currentNode=n}';

function reportError(handler: BoundaryErrorHandler | undefined, error: unknown): void {
  try {
    if (handler) handler(error);
    else console.error('[essor] SSR boundary failed:', error);
  } catch {
    // Error reporting must not replace the render failure.
  }
}

const SCRIPT_ESCAPE_RE = /[<\u2028\u2029]/g;
const SCRIPT_ESCAPE_MAP: Record<string, string> = {
  '<': '\\u003c',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
};

function serializeForScript(value: string): string {
  return JSON.stringify(value).replaceAll(SCRIPT_ESCAPE_RE, (ch) => SCRIPT_ESCAPE_MAP[ch]!);
}

function* splitChunks(text: string, size: number): Generator<string> {
  if (text.length === 0) {
    yield '';
    return;
  }
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    if (
      end < text.length &&
      text.charCodeAt(end - 1) >= 0xd800 &&
      text.charCodeAt(end - 1) <= 0xdbff &&
      text.charCodeAt(end) >= 0xdc00 &&
      text.charCodeAt(end) <= 0xdfff
    ) {
      end++;
    }
    yield text.slice(start, end);
    start = end;
  }
}

type Ready = { boundary: DeferredBoundary } | { error: unknown };

async function* renderBoundaries(
  state: RenderState,
  rootScope: Scope,
  stopped: Promise<void>,
  onError?: BoundaryErrorHandler,
): AsyncGenerator<[string, string]> {
  const queue: Ready[] = [];
  let pending = 0;
  let wake: (() => void) | undefined;
  let isStopped = false;
  const enqueue = (ready: Ready): void => {
    if (isStopped) return;
    pending--;
    queue.push(ready);
    wake?.();
  };
  void stopped.then(() => {
    isStopped = true;
    wake?.();
  });

  try {
    while (!isStopped) {
      for (const boundary of state.streaming!.deferred.splice(0)) {
        pending++;
        Promise.all(boundary.promises).then(
          () => enqueue({ boundary }),
          (error) => enqueue({ error }),
        );
      }
      if (queue.length === 0) {
        if (!pending) return;
        await new Promise<void>((resume) => {
          wake = resume;
        });
        wake = undefined;
        continue;
      }

      const ready = queue.shift()!;
      let content: string | null;
      try {
        if ('error' in ready) throw ready.error;
        content = runWithRenderState(state, () =>
          runWithScope(rootScope, () => ready.boundary.render()),
        );
      } catch (error) {
        reportError(onError, error);
        continue;
      }
      if (content !== null) yield [ready.boundary.id, content];
    }
  } finally {
    isStopped = true;
    queue.length = 0;
  }
}

async function* emptyStream(): AsyncGenerator<string> {}

export function renderToStream<P>(
  component: Component<P>,
  props?: P,
  options: StreamRenderOptions = {},
): AsyncIterableIterator<string> {
  if (typeof component !== 'function') {
    throw new TypeError('renderToStream: component must be a function.');
  }
  if (options.signal?.aborted) return emptyStream();
  const signalRef = { aborted: false, listener: undefined as (() => void) | undefined };
  const iterator = renderChunks(component, props, options, signalRef);
  // Generator return()/throw() wait behind an in-flight next(). Wake that pull
  // first so closing the iterator never has to wait for deferred content.
  const close = iterator.return.bind(iterator);
  const fail = iterator.throw.bind(iterator);
  iterator.return = (value) => {
    signalRef.aborted = true;
    signalRef.listener?.();
    return close(value);
  };
  iterator.throw = (error) => {
    signalRef.aborted = true;
    signalRef.listener?.();
    return fail(error);
  };
  return iterator;
}

async function* renderChunks<P>(
  component: Component<P>,
  props: P | undefined,
  options: StreamRenderOptions,
  signalRef: { aborted: boolean; listener: (() => void) | undefined },
): AsyncGenerator<string> {
  const isAborted = () => signalRef.aborted || !!options.signal?.aborted;
  if (isAborted()) return;
  const state = createRenderState(options.context ?? null);
  state.streaming = { nextId: 0, deferred: [] };
  const rootScope = createScope(null);
  state.scope = rootScope;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopWaiting: (() => void) | undefined;

  try {
    let shell: string;
    try {
      shell = runWithRenderState(state, () =>
        runWithScope(rootScope, () => {
          state.hydrationPrefix = '';
          state.hydrationKey = 0;
          const result = component((props ?? {}) as P);
          assertSyncRenderResult(result, 'renderToStream');
          return resolveValue(result, state);
        }),
      );
    } catch (error) {
      reportError(options.onShellError, error);
      throw error;
    }

    const requestedSize = options.bootstrapChunkSize ?? 8192;
    const size =
      Number.isFinite(requestedSize) && requestedSize > 0
        ? Math.max(1, Math.floor(requestedSize))
        : 8192;
    if (shell.length <= size) {
      if (isAborted()) return;
      yield shell;
    } else {
      for (const chunk of splitChunks(shell, size)) {
        if (isAborted()) return;
        yield chunk;
      }
    }

    if (state.streaming.deferred.length === 0 || isAborted()) return;

    const stopped = new Promise<void>((resolveStop) => {
      stopWaiting = resolveStop;
    });
    signalRef.listener = stopWaiting;
    if (isAborted()) {
      stopWaiting?.();
      return;
    }
    options.signal?.addEventListener('abort', stopWaiting!, { once: true });
    if (options.timeout !== undefined && Number.isFinite(options.timeout)) {
      timer = setTimeout(stopWaiting!, Math.max(0, options.timeout));
    }

    const scriptOpen = options.nonce ? `<script nonce="${escapeHTML(options.nonce)}">` : '<script>';
    let includeSwapFunction = true;
    for await (const [id, content] of renderBoundaries(
      state,
      rootScope,
      stopped,
      options.onBoundaryError,
    )) {
      if (isAborted()) return;
      const setup = includeSwapFunction ? SWAP_FUNCTION : '';
      includeSwapFunction = false;
      yield `${scriptOpen}${setup}$df(${serializeForScript(id)},${serializeForScript(content)})</script>`;
    }
  } finally {
    stopWaiting?.();
    signalRef.listener = undefined;
    if (timer !== undefined) clearTimeout(timer);
    if (stopWaiting) options.signal?.removeEventListener('abort', stopWaiting);
    runWithRenderState(state, () => disposeScope(rootScope));
  }
}

export function renderToWebStream<P>(
  component: Component<P>,
  props?: P,
  options: StreamRenderOptions = {},
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const iterator = renderToStream(component, props, options);
  let cancelled = false;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await iterator.next();
        if (cancelled) return;
        if (result.done) {
          controller.close();
        } else {
          controller.enqueue(encoder.encode(result.value));
        }
      } catch (error) {
        if (!cancelled) controller.error(error);
      }
    },
    async cancel() {
      cancelled = true;
      await iterator.return?.();
    },
  });
}
