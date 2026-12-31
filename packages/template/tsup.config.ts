import process from 'node:process';
import { defineConfig } from 'tsup';

const isDev = process.env.NODE_ENV !== 'production';

export default defineConfig({
  entryPoints: {
    template: './src/index.ts',
    server: './src/server/index.ts',
  },
  outDir: 'dist',
  format: ['esm'],
  target: 'es2022',
  dts: true,
  shims: true,
  clean: true,
  treeshake: true,
  splitting: true,
  sourcemap: isDev,
  // Preserve PURE annotations in library ESM output for consumer tree-shaking.
  minify: false,
  tsconfig: './tsconfig.json',
  external: ['@estjs/shared', '@estjs/signals', 'csstype'],
  define: {
    __DEV__: isDev ? 'true' : 'false',
  },
  outExtension() {
    return {
      js: `${isDev ? '.dev' : ''}.js`,
    };
  },
});
