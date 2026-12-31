import type { FilterPattern } from './filter';

/**
 * Canonical render modes, kept in sync with `babel-plugin-essor`'s
 * `RENDER_MODE` enum (`client` | `server` | `hydrate`).
 */
export type RenderMode = 'client' | 'server' | 'hydrate';

/**
 * Legacy render-mode aliases retained for backwards compatibility.
 *
 * @deprecated Use the canonical {@link RenderMode} names instead — `ssg` maps
 * to `server` and `ssr` maps to `hydrate`. These aliases will be removed in a future major.
 */
export type LegacyRenderMode = 'ssg' | 'ssr';

export interface CompileOutput {
  code: string;
  // Babel and Rollup use compatible but separately-declared source-map types;
  // keeping the cache payload opaque avoids coercing one into the other.
  map: any;
  meta: { ssr: boolean };
}

export interface CompileCache {
  get(key: string): CompileOutput | undefined | Promise<CompileOutput | undefined>;
  set(key: string, value: CompileOutput): void | Promise<void>;
}

export interface Options {
  /**
   * Minimatch patterns to include for transformation.
   */
  include?: FilterPattern;

  /**
   * Minimatch patterns to exclude from transformation.
   */
  exclude?: FilterPattern;

  /** Dependencies under node_modules that should also be compiled. */
  compileDeps?: (string | RegExp)[];

  /** File extensions to pass to the compiler after query removal. */
  extensions?: RegExp;

  /** Optional persistent transform cache. */
  cache?: CompileCache;

  /** Emit Babel source maps. @default true */
  sourcemap?: boolean;

  /**
   * Render target used by the compiler. Accepts the canonical
   * {@link RenderMode} names (`client` | `server` | `hydrate`).
   *
   * The legacy `ssg` / `ssr` aliases are still accepted but deprecated; `ssg`
   * resolves to `server` and `ssr` resolves to `hydrate`.
   */
  mode?: RenderMode | LegacyRenderMode;

  /**
   * Whether to transform component props preprocessing.
   * @deprecated Unused by the current compiler; retained for compatibility.
   * @default true
   */
  props?: boolean;

  /**
   * Prefix symbol used to identify reactive variables.
   * @deprecated Use `signalPrefix` instead.
   * @default '$'
   */
  symbol?: '$';

  /**
   * Custom signal prefix identifier (e.g. '$').
   * @default '$'
   */
  signalPrefix?: string;

  /**
   * Whether to enable hot module replacement.
   * @default true
   */
  hmr?: boolean;

  /**
   * Whether to omit closing tags from native DOM templates
   * @default true
   */
  omitClosingTags?: boolean;

  /**
   * Forces event delegation on or off globally.
   * @deprecated Unused by the current compiler; retained for compatibility.
   * @default true
   */
  delegateEvents?: boolean;
}
