# Essor repository guidance

## Commands

```bash
pnpm install
pnpm build                 # build the six workspace packages
pnpm test                  # unit tests (Vitest node + jsdom projects)
pnpm run typecheck
pnpm run check             # full local release gate
pnpm run test:e2e          # four release-facing example apps
```

`pnpm build` must run before package, compiler, or bundle-size contracts. Do not
commit generated `dist/`, coverage, Playwright reports, or benchmark results.

## Package boundaries

```
packages/
├── shared/        # escaping, normalization, and environment flags
├── signals/       # @estjs/signals reactive graph and stores
├── template/      # @estjs/template client runtime and /server SSR layer
├── essor/         # essor browser entry and essor/server entry
├── babel-plugin/  # JSX and $-signal compiler
└── unplugin/      # Vite/Rollup/esbuild/Rspack/Webpack/Farm adapters and HMR
```

Application code imports browser APIs from `essor` and SSR APIs from
`essor/server`. Compiler output may use only those two Essor entries; never add
internal compiler paths, generated ABI modules, or the retired standalone server package.

## `$` signal transform

The Babel plugin turns bindings whose name starts with `$` into reactive state:

```tsx
let $count = 0;        // signal(0)
const $items: Item[] = []; // reactive([])

<div>{$count}</div>                    // reads $count.value
<button onClick={() => $count++}>     // writes $count.value++
```

A binding without `$` is ordinary JavaScript. Mutate reactive arrays in place
with `push`, `splice`, or indexed assignment; do not replace them with a spread
copy. Derived values should be plain functions that read the signals they need.

## SSR and hydration

Server and client markup must match byte-for-byte before hydration. Use
`renderToString`/`renderToStringAsync` from `essor/server`, and `hydrate` from
`essor`. Keep browser globals and nondeterministic values out of shared render
paths; defer them to `onMount`. Return cleanup functions from `effect` and
lifecycle hooks, and give reordered `<For>` lists stable keys.

## Validation and workflow

- Preserve existing uncommitted work; do not reset or overwrite unrelated files.
- Run the narrowest relevant tests while editing, then run `pnpm run check` before
  declaring a release-facing change complete.
- Keep client modules independent of `template/src/server` and Node built-ins;
  ESLint architecture rules enforce this DAG.
- Do not commit, push, publish, deprecate packages, or create pull requests
  unless the task explicitly authorizes that external write.
