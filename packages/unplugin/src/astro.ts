import vitePlugin from './vite';
import type { Options } from './types';

export default (options?: Options): any => ({
  name: 'unplugin-essor',
  hooks: {
    'astro:config:setup': (astro: any) => {
      astro.config.vite.plugins ||= [];
      astro.config.vite.plugins.push(vitePlugin(options));
    },
  },
});
