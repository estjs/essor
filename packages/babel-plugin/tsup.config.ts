import process from 'node:process';
import { defineConfig } from 'tsup';
import pkg from './package.json';

const env = process.env.NODE_ENV;
const isDev = env !== 'production';

export default defineConfig({
  entry: ['./src/index.ts'],
  outDir: 'dist',
  sourcemap: false,
  clean: true,
  format: ['cjs', 'esm'],
  target: 'es2020',
  dts: true,
  shims: true,
  minify: !isDev,
  treeshake: true,
  noExternal: ['@estjs/shared'],
  tsconfig: './tsconfig.json',
  define: {
    __DEV__: `${isDev}`,
    __VERSION__: JSON.stringify(pkg.version),
  },
});
