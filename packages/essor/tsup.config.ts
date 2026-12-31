import process from 'node:process';
import { defineConfig } from 'tsup';
import pkg from './package.json';

const isDev = process.env.NODE_ENV !== 'production';
const runtimePackages = [
  '@estjs/shared',
  '@estjs/signals',
  '@estjs/template',
  '@estjs/template/server',
  'csstype',
];

export default defineConfig([
  {
    entryPoints: {
      essor: './src/index.ts',
      server: './src/server.ts',
    },
    outDir: 'dist',
    format: ['esm'],
    target: 'es2022',
    dts: true,
    shims: false,
    clean: true,
    splitting: true,
    sourcemap: isDev,
    minify: !isDev,
    treeshake: true,
    tsconfig: './tsconfig.json',
    external: runtimePackages,
    define: {
      __DEV__: isDev ? 'true' : 'false',
      __VERSION__: JSON.stringify(pkg.version),
    },
    outExtension() {
      return {
        js: `${isDev ? '.dev' : ''}.js`,
      };
    },
  },
  ...(isDev
    ? []
    : [
        {
          entryPoints: { 'essor.browser': './src/index.ts' },
          outDir: 'dist',
          format: ['esm' as const],
          target: 'es2022' as const,
          dts: false,
          shims: false,
          clean: false,
          splitting: false,
          platform: 'browser' as const,
          sourcemap: true,
          minify: true,
          treeshake: true,
          tsconfig: './tsconfig.json',
          noExternal: runtimePackages,
          define: {
            __DEV__: 'false',
            __VERSION__: JSON.stringify(pkg.version),
          },
        },
      ]),
]);
