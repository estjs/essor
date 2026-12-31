# API Overview

Essor APIs are organized into three categories: reactive core, runtime components, and utilities.

## Reactive Core (`@estjs/signals`)

- [`signal`](./signal.md) — Create a reactive signal (`shallowSignal`, `isSignal`, `unSignal`, `toSignal`, `toSignals`)
- [`computed`](./computed.md) — Create a computed property
- [`effect`](./effect.md) — Create an auto-tracking side effect
- [`watch`](./watch.md) — Watch reactive data changes
- [`reactive`](./reactive.md) — Create a deeply reactive object (`shallowReactive`, `isReactive`, `toRaw`)
- [`store`](./store.md) — Create a state manager (`createStore`)
- [`effectScope`](./effect-scope.md) — Group and dispose reactive effects together

## Runtime Components (`essor`)

- [`createApp`](./runtime-api.md#createapp) — Mount an application to the DOM
- [`hydrate`](./runtime-api.md#hydrate) — Hydrate SSR-rendered HTML on the client
- [`template`](./runtime-api.md#template) — Create a reusable DOM template factory
- [`For`](./runtime-api.md#for) — Keyed/unkeyed list rendering component
- [`Show`](./runtime-api.md#show) — Conditional rendering component
- [`Fragment`](../components/fragment.md) — Render multiple children without wrapper nodes
- [`Portal`](../components/portal.md) — Render children into a specified DOM node
- [`Suspense`](../components/suspense.md) — Async loading state management
- [`Transition` / `TransitionGroup`](../guide/transition.md) — Enter/leave and FLIP list animations
- [`createResource`](./runtime-api.md#createresource) — Create async data resources
- [`defineAsyncComponent`](./runtime-api.md#defineasynccomponent) — Lazy code-split component loader

## Lifecycle & DI

- [`onMount`](./lifecycle.md#onmount) — Component mount hook
- [`onDestroy`](./lifecycle.md#ondestroy) — Component destroy hook
- [`onScopeDispose`](./lifecycle.md#scope-cleanup) — Register scope cleanup functions
- [`provide`](./provide-inject.md) / [`inject`](./provide-inject.md) — Cross-level dependency injection

## Utilities

- [`batch`](./batch.md) — Batch signal updates
- [`untrack`](./effect.md#untrack) — Read values without tracking dependencies
- [`nextTick`](./batch.md) — Execute callback in next microtask

## SSR / SSG (`essor/server`)

- [`renderToString`](../server/ssr.md) — Render a component to an HTML string
- [`renderToStringAsync`](../server/streaming.md) — Render an async component tree to HTML
- [`renderToStream` / `renderToWebStream`](../server/streaming.md) — Stream SSR HTML with out-of-order Suspense boundaries
- [`createSSRComponent`](../server/ssg.md) — Render a component subtree to a branded HTML node
