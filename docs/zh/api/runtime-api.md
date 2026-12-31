# Runtime API

本文档介绍 `essor` 包提供的核心运行时 API，包括应用挂载、模板创建、列表渲染和异步资源管理。

## createApp

将组件挂载到 DOM 元素。返回包含根组件和 unmount 函数的对象。

```ts
function createApp(component: Component, target: string | Element): AppInstance | undefined;
```

**参数:**
- `component` — 要挂载的根组件函数
- `target` — CSS 选择器字符串或 DOM 元素

**返回:** `AppInstance | undefined`
- `AppInstance` 形如 `{ root, unmount }`
- `root` — 已挂载的根 Component 实例(如果挂载产生的是原始节点则为 undefined)
- `unmount()` — 释放响应式 scope 并从 DOM 移除根组件
- 如果目标元素未找到则返回 `undefined`

**行为:**
- 为组件树创建根 scope
- 如果目标元素有现有内容则清空(dev 模式会警告)
- 挂载组件及其后代
- 根组件内的所有 `provide()` 调用对后代通过 `inject()` 可见

```tsx
import { createApp } from 'essor';
import App from './App';

const app = createApp(App, '#root');

// 稍后卸载应用
app?.unmount();
```

## createComponent

需要直接控制单个组件实例时，可使用 `createComponent`，无需创建完整应用。

```ts
function createComponent<P extends ComponentProps>(
  component: ComponentFn<P>,
  props?: P,
): Component<P>;
```

- `mount(parent, before?)` 挂载实例。实例已挂载时再次调用只移动现有节点，不会重新执行组件。若 `before` 不是 `parent` 的子节点，节点会追加到末尾。
- `update(props)` 替换活动 props 描述符并刷新根节点绑定，不会重新执行组件函数。
- `forceUpdate()` 销毁当前作用域后重新挂载组件。
- `destroy()` 移除当前 DOM 并释放作用域；实例保留 props，之后可以再次挂载。

```ts
import { createComponent } from 'essor';
import Card from './Card';

const container = document.querySelector('#app')!;
const card = createComponent(Card, { title: 'Account' });
card.mount(container);
card.update({ title: 'Settings' });
card.destroy();
```

**跨应用共享状态:**

由于 Essor 没有应用级插件系统,共享状态(路由、store、主题)通过以下方式接线:
1. **树中的 Provider 组件**(作用域限定在子树)
2. **根组件内的 `provide()`**(对整棵树可见)
3. **模块级单例**(普通 import)

```tsx
import { createApp, provide } from 'essor';

const App = () => {
  // 在根组件提供值 — 对所有后代可见
  provide('theme', 'dark');
  provide(RouterKey, createRouter());
  
  return <Layout><Routes /></Layout>;
};

createApp(App, '#app');
```

或使用 provider 组件提供作用域状态:

```tsx
const ThemeProvider = ({ children }) => {
  provide('theme', 'dark');
  return children;
};

const App = () => (
  <ThemeProvider>
    <Layout />
  </ThemeProvider>
);
```

## hydrate

在客户端对服务端渲染的静态 HTML 进行 hydration。

```ts
function hydrate(component: Component, target: string | Element): AppInstance | undefined;
```

- 复用服务端生成的 DOM 节点，只附加事件监听器和响应式系统
- 显著减少客户端初始化时间
- 返回与 `createApp()` 相同的 `AppInstance` 结构,包含 `{ root, unmount }`

```tsx
import { hydrate } from 'essor';
import App from './App';

const app = hydrate(App, '#app');
app?.unmount();
```

## template

创建可复用的 DOM 模板工厂。编译器会将 JSX 转换为 `template` 调用。

```ts
function template(html: string, isSvg?: boolean): () => Node;
```

- `html` — HTML 字符串片段
- `isSvg` — 内容是否为 SVG
- 返回一个每次调用都会克隆模板的工厂函数

通常你不需要手动调用它；编译器会自动处理：

```tsx
// 编译前 (JSX)
function Card() {
  return <div class="card"><h2>Title</h2></div>;
}

// 编译后（近似）
const _tmpl = template('<div class="card"><h2></h2></div>');
function Card() {
  const el = _tmpl();
  // ... 填充动态内容
  return el;
}
```

## Show

根据响应式条件渲染一个分支。选中的分支变化时，运行时会销毁旧分支的作用域。

```tsx
import { Show } from 'essor';

<Show when={$user} fallback={<p>请先登录</p>}>
  {(user) => <p>欢迎，{user.name}</p>}
</Show>
```

`when` 可接收普通值、signal 或 accessor。设置 `keyed: true` 后，子函数接收当前 truthy 值，值变化时重新渲染；默认模式下，子函数接收 accessor，并在当前分支内读取最新值。

```tsx
<Show when={$user} keyed>
  {(user) => <UserCard user={user} />}
</Show>
```

## For

高效的列表渲染组件，使用基于 key 的 diff 算法，最小化 DOM 操作。

```tsx
import { For } from 'essor';
```

### Props

- `each` — 响应式数组或由 signal 返回的数组
- `key` — 唯一标识函数 `(item, index) => uniqueId`
- `fallback` — 数组为空时显示的回退内容
- `children` — 渲染函数 `(item, index) => JSX`

`key` 必须是纯且稳定的。JSX `.map()` 被 lowered 成 `For` 时，Essor 可能会把
`key` 提取成独立于渲染回调的函数。在带 key 的 `.map()` block callback 中，
返回 JSX 前的语句也可能为了提取 key 再执行一次。不要在这段 prelude 中修改状态、
递增计数器、调用非幂等函数，或提前返回另一段 JSX。

### 示例

```tsx
function TodoList() {
  const $todos = [
    { id: 1, text: 'Learn Essor' },
    { id: 2, text: 'Write docs' },
  ];

  return (
    <ul>
      <For each={$todos} key={(todo) => todo.id}>
        {(todo) => <li>{todo.text}</li>}
      </For>
    </ul>
  );
}
```

### 使用 fallback

```tsx
<For each={$items} key={(item) => item.id} fallback={<p>No data</p>}>
  {(item) => <div>{item.name}</div>}
</For>
```

### 性能特点

- 使用最长递增子序列（LIS）算法优化元素移动
- 为每个列表项创建独立的作用域，确保状态隔离
- 支持原地更新、添加、删除和重排序

## Fragment

渲染多个子节点而不需要包装 DOM 节点。

```tsx
import { Fragment } from 'essor';

function List() {
  return (
    <Fragment>
      <li>Item 1</li>
      <li>Item 2</li>
      <li>Item 3</li>
    </Fragment>
  );
}
```

你也可以使用 `<>...</>` JSX 简写：

```tsx
function List() {
  return (
    <>
      <li>Item 1</li>
      <li>Item 2</li>
    </>
  );
}
```

## Portal

将子节点渲染到指定的 DOM 节点中，常用于模态框、下拉菜单和工具提示。

```tsx
import { Portal } from 'essor';

function Modal({ children }) {
  return (
    <Portal mount={document.body}>
      <div class="modal-overlay">{children}</div>
    </Portal>
  );
}
```

### Props

- `mount` — 目标 DOM 节点
- `children` — 要渲染的内容
- `useShadow` — 是否使用 Shadow DOM

## Suspense

管理异步加载状态，在异步资源加载期间显示 fallback UI。

```tsx
import { Suspense } from 'essor';

function AsyncPage() {
  return (
    <Suspense fallback={<p>Loading...</p>}>
      <AsyncData />
    </Suspense>
  );
}
```

当被 `Suspense` 包裹的组件或资源发起异步请求时，fallback 会自动显示。所有异步操作完成后，实际内容会被渲染。

## defineAsyncComponent

通过动态 import 创建组件。加载器可以返回组件函数，也可以返回包含默认组件导出的模块。

```tsx
import { defineAsyncComponent } from 'essor';

const Chart = defineAsyncComponent(() => import('./Chart'), {
  loading: () => <p>图表加载中…</p>,
  error: ({ error, retry }) => <button onClick={retry}>{error.message}</button>,
  delay: 200,
  timeout: 10_000,
});
```

`delay` 默认为 200 毫秒，`timeout` 可选。`ssr` 指定服务端行为：默认的 `'blocking'` 会在服务端加载组件；`'client-only'` 在服务端输出空内容，并在浏览器中加载。

## createResource

创建异步数据资源，与 `Suspense` 配合实现优雅的异步状态管理。

```ts
function createResource<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  options?: { initialValue?: T }
): [Resource<T>, ResourceActions<T>];
```

### 返回值

- `resource()` — 读取当前值的访问器（`T | undefined`）
- `resource.loading` — 表示是否正在加载的 signal
- `resource.error` — 包含请求错误的 signal（如果有）
- `resource.state` — 当前状态的 signal（`'pending' | 'ready' | 'errored'`）
- `actions.mutate(value)` — 手动更新数据的函数
- `actions.refetch()` — 重新发起请求的函数

### 示例

```tsx
import { createResource } from 'essor';

function UserProfile({ userId }) {
  const [user, { refetch }] = createResource(async (signal) => {
    const res = await fetch(`/api/users/${userId}`, { signal });
    if (!res.ok) throw new Error('Failed to load user');
    return res.json();
  });

  return (
    <div>
      {user.loading.value ? (
        <p>Loading...</p>
      ) : user.error.value ? (
        <p>Error: {user.error.value.message}</p>
      ) : (
        <div>
          <h1>{user()?.name}</h1>
          <p>{user()?.email}</p>
          <button onClick={refetch}>Refresh</button>
        </div>
      )}
    </div>
  );
}
```

fetcher 会收到一个 `AbortSignal`。把它传给 `fetch` 或其他可取消 API，这样资源重新获取或组件卸载时，过期请求会被取消。

### 手动刷新

```tsx
<button onClick={() => refetch()}>Refresh</button>
```

### 手动修改

```tsx
const [, { mutate }] = createResource(fetcher);

mutate({ name: 'New Name', email: 'new@example.com' });
```

## 类型定义

```ts
interface Resource<T> {
  (): T | undefined;
  loading: Signal<boolean>;
  error: Signal<Error | null>;
  state: Signal<'pending' | 'ready' | 'errored'>;
}

interface ResourceActions<T> {
  mutate: (value: T) => void;
  refetch: () => Promise<void>;
}
```
