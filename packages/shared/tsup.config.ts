import process from 'node:process';
import { defineConfig } from 'tsup';

const isDev = process.env.NODE_ENV !== 'production';

export default defineConfig({
  entryPoints: {
    shared: './src/index.ts',
  },
  outDir: 'dist',
  format: ['esm'],
  target: 'es2022',
  dts: true,
  shims: false,
  clean: true,
  tsconfig: './tsconfig.json',
  splitting: false,
  sourcemap: isDev,
  // Preserve PURE annotations in library ESM output for consumer tree-shaking.
  minify: false,
  treeshake: true,
  define: {
    __DEV__: isDev ? 'true' : 'false',
  },
  outExtension() {
    return {
      js: `${isDev ? '.dev' : ''}.js`,
    };
  },
});
