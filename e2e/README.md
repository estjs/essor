# E2E Tests

Single Playwright test suite configured by [`playwright.config.ts`](../playwright.config.ts), covering the four core example apps under [`examples/`](../examples):

- `todo-mvc.spec.ts` — client CRUD, filters, inline editing, and `bind:*` modifiers (`trim`/`lazy`/`number`/IME)
- `async-ssr.spec.ts` — `renderToStringAsync`, no-JS baseline, DOM node reuse on `hydrate()`, and streaming `/stream` Suspense replacement
- `transition.spec.ts` — CSS/WAAPI transitions, duration overrides, `<TransitionGroup>` FLIP, and Suspense/Portal lifecycle ownership
- `hmr.spec.ts` — real Vite HMR (isolated temp copy)
- `hmr-rspack.spec.ts` — real Rspack HMR (isolated temp copy)

## Running

```bash
pnpm run test:e2e                                 # all specs (chromium + mobile-chrome without HMR)
E2E_USE_PREBUILT=1 pnpm run build:examples && E2E_USE_PREBUILT=1 pnpm run test:e2e
E2E_EXAMPLES=todo-mvc,async-ssr pnpm run test:e2e # subset of example servers
```

`E2E_PORT_OFFSET` shifts all server ports (`4301–4304`, ready port `4399`) for parallel runs.
