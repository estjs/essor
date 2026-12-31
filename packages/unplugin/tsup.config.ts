import { defineConfig } from 'tsup';
import RawPlugin from './esbuild-plugin-raw';

const env = process.env.NODE_ENV;
export default defineConfig({
  entryPoints: [
    'src/index.ts',
    'src/types.ts',
    'src/vite.ts',
    'src/rollup.ts',
    'src/webpack.ts',
    'src/esbuild.ts',
    'src/rspack.ts',
    'src/rolldown.ts',
    'src/farm.ts',
    'src/astro.ts',
  ],
  outDir: 'dist',
  sourcemap: env !== 'production',
  clean: true,
  format: ['cjs', 'esm'],
  target: 'es2020',
  dts: true,
  splitting: true,
  shims: true,
  cjsInterop: true,
  minify: env === 'production',
  treeshake: true,
  esbuildPlugins: [RawPlugin()],
  define: {
    __DEV__: env !== 'production' ? 'true' : 'false',
  },
  tsconfig: './tsconfig.json',
});
