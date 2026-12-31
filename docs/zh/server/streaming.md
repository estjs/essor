# 服务端渲染与流式输出

Essor 提供两条支持 Promise 的服务端渲染路径：

- `renderToStringAsync` 等待整棵树完成并返回一个 HTML 字符串；
- `renderToStream` 先发送同步外壳，再在 Suspense 边界就绪时继续输出。

当服务端框架接收 Web `ReadableStream` 时，请使用
`renderToWebStream`。

## 同步 vs 异步渲染

`renderToString` 是严格同步的。如果组件返回 Promise，它会**直接抛错**——同步路径无法 await，而静默序列化 Promise 会输出损坏的 HTML：

```typescript
import { renderToString } from 'essor/server';

const AsyncPage = async () => { /* ... */ };

renderToString(AsyncPage, {});
// Error: renderToString received a Promise - use renderToStringAsync for async components.
```

`renderToStringAsync` 是一次性等待整棵树的 Promise 感知变体：

```typescript
function renderToStringAsync<P>(
  component: ComponentFn<P>,
  props?: P,
  context?: SSRContext | null,
): Promise<string>
```

发送任何内容前整棵树都会被 await 完毕：**TTFB 等于最慢的数据依赖**。当响应状态码和错误页面必须保持完全可控时，这条路径很有用。

## 基础异步用法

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

组件结果会被递归解包，包括：

- `async` 组件函数；
- 数组结果中嵌套的 Promise；
- 返回 Promise 的 thunk（例如编译产物中的惰性 children）。

## 流式 API

### `renderToStream`

```typescript
import { renderToStream } from 'essor/server';

const stream = renderToStream(App, props?, options?);

for await (const chunk of stream) {
  response.write(chunk);
}
response.end();
```

`renderToStream` 返回 `AsyncIterableIterator<string>`。第一次迭代会同步渲染外壳。默认外壳分块大小为 8192 个 UTF-16 code unit；可用正数
`bootstrapChunkSize` 修改。分块不会拆开 UTF-16 代理对，因此拼接所有 chunk
不会破坏 Unicode 字符。

流式根组件本身必须是同步的。把异步工作放在 `Suspense`/`lazy` 边界中；异步根组件应改用 `renderToStringAsync`。边界会先以内部注释标记和
fallback 出现在外壳中。Promise resolve 后，Essor 输出一个内联替换脚本；
第一个替换会包含 `$df` 客户端辅助函数，之后的替换复用它。脚本只会替换仍未水合的标记，不会覆盖已经水合的边界。

一个最小的 Node 风格响应处理器如下：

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
    // shell 失败发生在第一个 chunk 产出之前。若 header 尚未发送，
    // handler 仍可以选择错误响应。
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
}
```

### `renderToWebStream`

`renderToWebStream` 具有相同的渲染语义，但返回
`ReadableStream<Uint8Array>`：

```typescript
import { renderToWebStream } from 'essor/server';

const body = renderToWebStream(App, props, { nonce });
return new Response(body, {
  headers: { 'Content-Type': 'text/html; charset=utf-8' },
});
```

该流使用 `TextEncoder` 编码每个字符串 chunk。调用 `reader.cancel()` 会中止渲染、销毁 owner 作用域，并停止等待未完成的边界。给任一 API 传入
`AbortSignal` 也会触发同样的取消行为。已中止的 signal 会产生空流，且不会调用组件。

## 选项与失败行为

`StreamRenderOptions` 支持：

- `context` —— `Portal` 等服务端组件使用的请求级 `SSRContext`；
- `signal` —— 请求断开或取消时停止等待；
- `timeout` —— 等待未完成边界的最长毫秒数；
- `bootstrapChunkSize` —— 以 UTF-16 code unit 计的正数外壳分块大小；
- `nonce` —— 给每个替换 `<script>` 添加经过转义的 CSP nonce；
- `onShellError` / `onBoundaryError` —— 观察渲染失败。

shell 失败会先交给 `onShellError`，再重新抛出。边界 reject 或边界渲染失败会交给 `onBoundaryError`；没有提供 handler 时则写入
`console.error`，流仍会继续处理其他边界。超时和取消会结束 iterator，不会输出未完成的边界内容。无论走哪条路径，iterator 或 Web stream
结束时都会销毁 root 作用域。

## 跨 await 的 provide / inject

请求的响应式作用域跨 `await` 边界存活（Node 上通过 `AsyncLocalStorage`），因此依赖注入在异步组件中自然可用——包括在 `await` **之后**调用的 `provide()`：

```typescript
import { provide, inject } from 'essor';

const PageDataKey = Symbol('page-data');

async function Parent() {
  const data = await loadPageData();
  provide(PageDataKey, data); // await 之后 —— 仍是请求级作用域
  return <Child />;
}

function Child() {
  const data = inject(PageDataKey);
  return <p>{data.title}</p>;
}
```

并发渲染互相不可见——见 [SSR 上下文与请求隔离](/zh/server/ssr-context)。

## SSR 中的 Suspense 语义

使用 `renderToStringAsync` 时，数据会在序列化前 resolve，因此输出 HTML 是最终内容，而不是 fallback。使用 `renderToStream` 时，fallback 会有意出现在初始 shell 中；边界内容 resolve 后由替换脚本更新。这样服务端可以尽快发送有用 HTML，同时保留可供水合使用的确定性标记。

## 选择渲染路径

- 完全同步的树使用 `renderToString`；
- 需要整页完成后再发送，或根组件本身是 async 时使用 `renderToStringAsync`；
- 更重视尽早发送 shell 和渐进式 Suspense 边界时使用
  `renderToStream` / `renderToWebStream`。

流以 `200` 开始后，后续边界错误无法再改变 HTTP 状态码。请通过
`onBoundaryError` 记录日志、指标，或实现应用层的错误兜底策略。
