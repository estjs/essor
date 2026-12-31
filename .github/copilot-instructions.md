# Essor project instructions

Essor is a signal-based UI framework. The Babel compiler turns `$`-prefixed
bindings into signals or reactive collections; a binding without `$` remains
ordinary JavaScript.

## Public imports

```tsx
import { createApp, For, Suspense, Portal, hydrate } from 'essor';
import { signal, reactive, computed, effect, createStore } from 'essor';
import { renderToString, renderToStringAsync } from 'essor/server';
```

Generated code must import only from `essor` or `essor/server`. Do not document or
introduce internal runtime paths, a retired standalone server package, or an
application-specific ABI constant. `@estjs/signals` and `@estjs/template` remain package-level building
blocks, but application guidance should use the `essor` entries.

## Reactive rules

```tsx
let $count = 0;                 // signal
const $todos: Todo[] = [];      // reactive array
<div>{$count}</div>             // tracked read
<button onClick={() => $count++}>Increment</button>
```

Mutate reactive arrays in place (`$todos.push(todo)` or `$todos.splice(i, 1)`).
Use a plain function for derived values. Bind modifiers use the compiler tuple
shape, for example:

```tsx
<input bind:value={[$name, { trim: true, lazy: true }]} />
<input bind:value={[$age, { number: true }]} />
```

## Rendering contracts

- `createApp(App, '#app')` mounts a client-only application.
- `hydrate(App, '#app')` attaches behavior to matching server markup.
- `renderToString` and `renderToStringAsync` come from `essor/server`.
- SSR and client output must match; keep `window`, `document`, random values,
  and time-dependent values out of shared render code.
- Return cleanup from `effect`, `onMount`, and other lifecycle hooks.
- Give keyed `<For>` lists a stable `key` whenever items can reorder.

Run `pnpm build` before package or compiler contracts. The release gate is
`pnpm run check`; browser coverage is `pnpm run test:e2e`. Keep generated dist,
coverage, benchmark output, and Playwright reports out of commits.
