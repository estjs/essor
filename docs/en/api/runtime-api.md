# Runtime API

This document covers the core runtime APIs provided by the `essor` package, including app mounting, template creation, list rendering, and async resource management.

## createApp

Mount a component to a DOM element. Returns an object with the root component and an unmount function.

```ts
function createApp(component: Component, target: string | Element): AppInstance | undefined;
```

**Parameters:**
- `component` — The root component function to mount
- `target` — CSS selector string or DOM element to mount to

**Returns:** `AppInstance | undefined`
- `AppInstance` has `{ root, unmount }`
- `root` — The mounted root Component instance (or undefined if mounting produced raw nodes)
- `unmount()` — Disposes the reactive scope and removes the root component from the DOM
- Returns `undefined` if the target element is not found

**Behavior:**
- Creates a root scope for the component tree
- Clears the target element if it has existing content (with a dev warning)
- Mounts the component and its descendants
- All `provide()` calls inside the root component are visible to descendants via `inject()`

```tsx
import { createApp } from 'essor';
import App from './App';

const app = createApp(App, '#root');

// Later, tear down the app
app?.unmount();
```

## createComponent

Create a lazy component instance when a caller needs to control a component
without creating a whole app.

```ts
function createComponent<P extends ComponentProps>(
  component: ComponentFn<P>,
  props?: P,
): Component<P>;
```

- `mount(parent, before?)` mounts the instance. Calling it again while mounted
  moves the existing nodes without rerunning the component. If `before` is not a
  child of `parent`, the nodes are appended.
- `update(props)` replaces the live prop descriptors and refreshes root bindings;
  it does not rerun the component function.
- `forceUpdate()` destroys the current scope and mounts the component again.
- `destroy()` removes the current DOM and disposes its scope. Props remain on
  the instance, so it can be mounted again.

```ts
import { createComponent } from 'essor';
import Card from './Card';

const container = document.querySelector('#app')!;
const card = createComponent(Card, { title: 'Account' });
card.mount(container);
card.update({ title: 'Settings' });
card.destroy();
```

**Sharing state across the app:**

Since Essor has no app-level plugin system, shared state (router, store, theme) is wired via:
1. **Provider components** in the tree (scoped to a subtree)
2. **`provide()` inside the root component** (visible to the whole tree)
3. **Module-level singletons** (plain imports)

```tsx
import { createApp, provide } from 'essor';

const App = () => {
  // Provide values at the root — visible to all descendants
  provide('theme', 'dark');
  provide(RouterKey, createRouter());
  
  return <Layout><Routes /></Layout>;
};

createApp(App, '#app');
```

Or use a provider component for scoped state:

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

Hydrate server-rendered static HTML on the client.

```ts
function hydrate(component: Component, target: string | Element): AppInstance | undefined;
```

- Reuses server-generated DOM nodes and only attaches event listeners and the reactive system
- Significantly reduces client initialization time
- Returns the same `AppInstance` shape as `createApp()` with `{ root, unmount }`

```tsx
import { hydrate } from 'essor';
import App from './App';

const app = hydrate(App, '#app');
app?.unmount();
```

## template

Create a reusable DOM template factory. The compiler transforms JSX into `template` calls.

```ts
function template(html: string, isSvg?: boolean): () => Node;
```

- `html` — HTML string fragment
- `isSvg` — Whether the content is SVG
- Returns a factory function that clones the template on each call

Usually you do not need to call this manually; the compiler handles it automatically:

```tsx
// Before compilation (JSX)
function Card() {
  return <div class="card"><h2>Title</h2></div>;
}

// After compilation (approximate)
const _tmpl = template('<div class="card"><h2></h2></div>');
function Card() {
  const el = _tmpl();
  // ... fill in dynamic content
  return el;
}
```

## Show

Render one of two branches from a reactive condition. The previous branch scope is disposed when the selected branch changes.

```tsx
import { Show } from 'essor';

<Show when={$user} fallback={<p>Sign in</p>}>
  {(user) => <p>Welcome, {user.name}</p>}
</Show>
```

`when` accepts a value, signal, or accessor. With `keyed: true`, the child receives the current truthy value and rerenders when that value changes; otherwise it receives an accessor that stays connected to the active branch.

```tsx
<Show when={$user} keyed>
  {(user) => <UserCard user={user} />}
</Show>
```

## For

Efficient list rendering component with a key-based diff algorithm that minimizes DOM operations.

```tsx
import { For } from 'essor';
```

### Props

- `each` — Reactive array or array returned by a signal
- `key` — Unique identifier function `(item, index) => uniqueId`
- `fallback` — Fallback content displayed when the array is empty
- `children` — Render function `(item, index) => JSX`

`key` must be pure and stable. When JSX `.map()` is lowered to `For`, Essor may extract
`key` into a separate callback from the render callback. In keyed `.map()` block callbacks,
statements before the returned JSX may run for key extraction too. Do not mutate state,
increment counters, call non-idempotent functions, or early-return alternate JSX from that
prelude.

### Example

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

### With fallback

```tsx
<For each={$items} key={(item) => item.id} fallback={<p>No data</p>}>
  {(item) => <div>{item.name}</div>}
</For>
```

### Performance characteristics

- Uses the Longest Increasing Subsequence (LIS) algorithm to optimize element moves
- Creates an independent scope for each list item to ensure state isolation
- Supports in-place updates, additions, deletions, and reordering

## Fragment

Render multiple child nodes without a wrapper DOM node.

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

You can also use the `<>...</>` JSX shorthand:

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

Render children into a specified DOM node, commonly used for modals, dropdowns, and tooltips.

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

- `mount` — Target DOM node
- `children` — Content to render
- `useShadow` — Whether to use Shadow DOM

## Suspense

Manage async loading states, displaying fallback UI while async resources are loading.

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

When components or resources wrapped by `Suspense` initiate async requests, the fallback is shown automatically. Once all async operations complete, the actual content is rendered.

## defineAsyncComponent

Create a component from a dynamic import. The loader may resolve to a component function or a module with a `default` component export.

```tsx
import { defineAsyncComponent } from 'essor';

const Chart = defineAsyncComponent(() => import('./Chart'), {
  loading: () => <p>Loading chart…</p>,
  error: ({ error, retry }) => <button onClick={retry}>{error.message}</button>,
  delay: 200,
  timeout: 10_000,
});
```

`delay` defaults to 200 ms. `timeout` is optional. `ssr` selects the server behavior: `'blocking'` (default) loads for server rendering; `'client-only'` leaves the server output empty and loads in the browser.

## createResource

Create an async data resource to work with `Suspense` for elegant async state management.

```ts
function createResource<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  options?: { initialValue?: T }
): [Resource<T>, ResourceActions<T>];
```

### Return value

- `resource()` — Accessor for the current value (`T | undefined`)
- `resource.loading` — Signal indicating whether loading is in progress
- `resource.error` — Signal containing the request error, if any
- `resource.state` — Signal with the current state (`'pending' | 'ready' | 'errored'`)
- `actions.mutate(value)` — Function to manually update the data
- `actions.refetch()` — Function to re-initiate the request

### Example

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

The fetcher receives an `AbortSignal`. Pass it to `fetch` or another cancellable API so stale requests are cancelled when the resource refetches or the component unmounts.

### Manual refresh

```tsx
<button onClick={() => refetch()}>Refresh</button>
```

### Manual mutation

```tsx
const [, { mutate }] = createResource(fetcher);

mutate({ name: 'New Name', email: 'new@example.com' });
```

## Type definitions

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
