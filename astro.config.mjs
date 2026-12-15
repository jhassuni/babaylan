// @ts-check
import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import sitemap from '@astrojs/sitemap';

export default defineConfig({
  site: 'https://babaylantales.com',
  integrations: [mdx(), sitemap()],
  redirects: {
    // Planned Vol. 1 address (issue #1); Book 1 now lives on /novels.
    '/novels/vol-1': '/novels#vol-1',
  },
});
