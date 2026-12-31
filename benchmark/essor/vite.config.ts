import essor from 'unplugin-essor/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  base: '/frameworks/keyed/essor-keyed/dist/',
  plugins: [essor()],
});
