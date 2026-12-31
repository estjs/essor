/**
 * Universal bundler plugin (`unplugin-essor`) supporting Vite, Rollup, Rolldown,
 * esbuild, Webpack, Rspack, Farm, and Astro.
 *
 * Runs `babel-plugin-essor` with content pre-filtering, disk/memory transform
 * caching keyed by compiler version, and virtual HMR runtime injection.
 */
import { createHash } from 'node:crypto';
import { createUnplugin } from 'unplugin';
import * as babel from '@babel/core';
import essorBabelPlugin from 'babel-plugin-essor';
import { createCompileFilter, createSignalPrefixRegex, needsEssorTransform } from './filter';
// @ts-ignore - resolved by esbuild raw plugin at build time
import hmrRuntimeCode from './hmrRuntime.js?raw';
import type {
  UnpluginBuildContext,
  UnpluginContext,
  UnpluginContextMeta,
  UnpluginFactory,
} from 'unplugin';
import type { CompileOutput, LegacyRenderMode, Options, RenderMode } from './types';

const VIRTUAL_MODULE_ID = '__virtual_essor_hmr_runtime__';
const RESOLVED_VIRTUAL_MODULE_ID = '\0__virtual_essor_hmr_runtime__';

const DEFAULT_OPTIONS = {
  symbol: '$' as const,
  mode: 'client' as RenderMode,
  hmr: true,
  omitClosingTags: true,
};

const LEGACY_MODE_ALIASES: Record<string, RenderMode> = {
  ssg: 'server',
  ssr: 'hydrate',
};

function normalizeMode(mode: RenderMode | LegacyRenderMode | undefined): RenderMode {
  return mode ? (LEGACY_MODE_ALIASES[mode] ?? (mode as RenderMode)) : 'client';
}

const HMR_DISPOSE_PREFIX = 'import.meta.hot?.dispose(';
const HMR_DISPOSE_SUFFIX = ');';
const HMR_IMPORTS = {
  createHMRComponent: `import { createHMRComponent as __$createHMRComponent$__ } from "${VIRTUAL_MODULE_ID}";`,
  hmrAccept: `import { hmrAccept as __$hmrAccept$__ } from "${VIRTUAL_MODULE_ID}";`,
} as const;

type BundlerType =
  'vite' | 'webpack5' | 'rspack' | 'rollup' | 'rolldown' | 'esbuild' | 'farm' | 'standard';

type TransformContext = {
  environment?: { config?: { consumer?: 'client' | 'server' | string } };
};

function isServerEnvironment(context: unknown): boolean {
  return (context as TransformContext | undefined)?.environment?.config?.consumer === 'server';
}

function detectBundler(meta: UnpluginContextMeta): BundlerType {
  switch (meta?.framework) {
    case 'vite':
    case 'rollup':
    case 'rolldown':
    case 'rspack':
    case 'esbuild':
    case 'farm':
      return meta.framework;
    case 'webpack':
      return 'webpack5';
  }
  if (typeof process !== 'undefined' && process.env) {
    if (process.env.VITE || process.env.VITEST) return 'vite';
    if (process.env.WEBPACK_VERSION) return 'webpack5';
    if (process.env.RSPACK) return 'rspack';
  }
  return 'standard';
}

function extractHMRDisposeHandlers(code: string) {
  if (!code.includes(HMR_DISPOSE_PREFIX)) return { code, disposeHandlers: [] };
  const disposeHandlers: string[] = [];
  const cleanedLines = code.split('\n').filter((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith(HMR_DISPOSE_PREFIX) || !trimmed.endsWith(HMR_DISPOSE_SUFFIX)) {
      return true;
    }
    disposeHandlers.push(trimmed.slice(HMR_DISPOSE_PREFIX.length, -HMR_DISPOSE_SUFFIX.length));
    return false;
  });
  return { code: cleanedLines.join('\n'), disposeHandlers };
}

function generateHMRCode(bundlerType: BundlerType, disposeHandlers: string[] = []) {
  const hot =
    bundlerType === 'webpack5' || bundlerType === 'rspack'
      ? 'import.meta.webpackHot'
      : 'import.meta.hot';
  const lines = [
    `if (${hot}) {`,
    ...disposeHandlers.map((handler) => `  ${hot}.dispose(${handler});`),
    ...(bundlerType === 'vite' ? [`  ${hot}.accept();`] : []),
    `  __$hmrAccept$__("${bundlerType}", ${hot}, __$registry$__);`,
    '}',
  ];
  return { imports: HMR_IMPORTS, register: lines.join('\n') };
}

export const unpluginFactory: UnpluginFactory<Options | undefined> = (
  options: Options = {},
  meta,
) => {
  const filter = createCompileFilter(options);
  const pending = new Map<string, Promise<CompileOutput>>();
  const bundlerType = detectBundler(meta);
  let isProd = process.env.NODE_ENV === 'production';

  const finalOptions = {
    ...DEFAULT_OPTIONS,
    ...options,
    mode: normalizeMode(options.mode ?? DEFAULT_OPTIONS.mode),
    bundler: bundlerType,
  };
  const {
    symbol,
    cache,
    compileDeps: _compileDeps,
    extensions: _extensions,
    sourcemap = true,
    props: _unusedProps,
    delegateEvents: _unusedDelegateEvents,
    ...restOptions
  } = finalOptions;
  void _compileDeps;
  void _extensions;
  void _unusedProps;
  void _unusedDelegateEvents;
  const signalPrefix = finalOptions.signalPrefix ?? symbol ?? '$';
  const signalPrefixRe = createSignalPrefixRegex(signalPrefix);

  return {
    name: 'unplugin-essor',
    vite: {
      config(this: unknown) {
        const ctx = this as { meta?: Record<string, unknown> } | undefined;
        const key = (ctx?.meta && 'rolldownVersion' in ctx.meta ? 'oxc' : 'esbuild') as 'esbuild';
        return { [key]: { jsx: 'preserve' } };
      },
      configResolved(config: { command: string }) {
        isProd = config.command === 'build';
      },
    },
    webpack(compiler) {
      if (compiler.options?.mode === 'production') isProd = true;
    },
    rspack(compiler) {
      if (compiler.options?.mode === 'production') isProd = true;
    },
    resolveId(id: string) {
      return id === VIRTUAL_MODULE_ID ? RESOLVED_VIRTUAL_MODULE_ID : null;
    },
    loadInclude(id: string) {
      // Farm requires every included load hook to return content.
      return bundlerType !== 'farm' || id === RESOLVED_VIRTUAL_MODULE_ID;
    },
    load(id: string) {
      return id === RESOLVED_VIRTUAL_MODULE_ID ? { code: hmrRuntimeCode, map: null } : null;
    },
    rolldown: {
      options(opts) {
        opts.transform ??= { jsx: 'preserve' };
      },
    },
    transform(
      this: UnpluginBuildContext & UnpluginContext & TransformContext,
      code,
      id,
      transformOptions?: { ssr?: boolean },
    ) {
      const filtered = filter(id);
      if (!filtered || !needsEssorTransform(code, signalPrefixRe)) {
        return;
      }

      const isSsr =
        finalOptions.mode === 'server' ||
        transformOptions?.ssr === true ||
        isServerEnvironment(this);
      const babelOptions = {
        ...restOptions,
        signalPrefix,
        mode: isSsr ? 'server' : finalOptions.mode,
        hmr: !isSsr && !isProd && finalOptions.hmr,
      };
      const compile = (): CompileOutput => {
        const result = babel.transformSync(code, {
          filename: filtered.id,
          sourceMaps: sourcemap,
          sourceType: 'module',
          configFile: false,
          babelrc: false,
          parserOpts: { plugins: ['jsx', 'typescript'] },
          plugins: [[essorBabelPlugin as any, babelOptions]],
        });
        if (!result?.code) return { code, map: result?.map ?? null, meta: { ssr: isSsr } };
        let finalCode = result.code;
        if (babelOptions.hmr) {
          const extracted = extractHMRDisposeHandlers(result.code);
          const hasComponents = extracted.code.includes('__$createHMRComponent$__');
          const hasRegistry = extracted.code.includes('__$registry$__');
          if (hasComponents || hasRegistry || extracted.disposeHandlers.length > 0) {
            const hmrCode = generateHMRCode(bundlerType, extracted.disposeHandlers);
            const topParts: string[] = [];
            if (hasRegistry) topParts.push(hmrCode.imports.hmrAccept);
            if (hasComponents) topParts.push(hmrCode.imports.createHMRComponent);
            const prependedText = topParts.length > 0 ? `${topParts.join('\n')}\n` : '';
            const appendedText = hasRegistry ? `\n${hmrCode.register}` : '';
            finalCode = `${prependedText}${extracted.code}${appendedText}`;
            if (result.map && prependedText) {
              const prependedLines = prependedText.split('\n').length - 1;
              result.map = {
                ...result.map,
                mappings: `${';'.repeat(prependedLines)}${result.map.mappings || ''}`,
              };
            }
          }
        }
        return { code: finalCode, map: result.map ?? null, meta: { ssr: isSsr } };
      };

      const key = cache
        ? createHash('sha256')
            .update(
              JSON.stringify([essorBabelPlugin.version, filtered.id, sourcemap, babelOptions]),
            )
            .update(code)
            .digest('hex')
        : undefined;
      if (!cache || !key) return compile();
      const inFlight = pending.get(key);
      if (inFlight) return inFlight;
      const work = Promise.resolve()
        .then(() => cache.get(key))
        .then(async (cached) => {
          if (cached) return cached;
          const output = compile();
          await cache.set(key, output);
          return output;
        })
        .finally(() => pending.delete(key));
      pending.set(key, work);
      return work;
    },
  };
};

export type * from './types';
export const unplugin = /* #__PURE__ */ createUnplugin(unpluginFactory);
export default unplugin;
