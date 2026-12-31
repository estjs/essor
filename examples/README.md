# Essor Examples

Four focused runnable examples, each backed by Playwright E2E coverage in [`e2e/`](../e2e/README.md):

| Example | Demonstrates | E2E spec |
| --- | --- | --- |
| [todo-mvc](./todo-mvc) | Client rendering, reactive array mutations, filters, inline editing, `bind:*` modifiers | `e2e/todo-mvc.spec.ts` |
| [async-ssr](./async-ssr) | `renderToStringAsync`, `provide/inject` across `await`, streaming SSR, `hydrate()` DOM reuse, no-JS baseline | `e2e/async-ssr.spec.ts` |
| [transition](./transition) | `<Transition>` (CSS/WAAPI/appear/hooks), `<TransitionGroup>` FLIP, Suspense + Portal lifecycle | `e2e/transition.spec.ts` |
| [hmr](./hmr) | Vite and Rspack HMR with state preservation | `e2e/hmr.spec.ts`, `e2e/hmr-rspack.spec.ts` |

## Running

```bash
pnpm -C examples/<name> dev   # start one example
pnpm run build:examples       # build all four examples
pnpm run test:e2e             # run E2E suite
```
