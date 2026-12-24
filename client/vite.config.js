import { readFile } from 'node:fs/promises';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev:mock` only: the customer's page (storefront/, published on EasyOrders) tried against the
// demo data at /storefront-preview. Not part of the build.
const storefrontPreview = {
  name: 'storefront-preview',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/storefront-preview', async (req, res) => {
      const js = /^\/solita-(exchange|complaints)\.js/.exec(req.url)?.[0];
      res.setHeader('Content-Type', js ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8');
      res.end(await readFile(new URL(js ? `../storefront${js}` : '../storefront/preview.html', import.meta.url)));
    });
  },
};

// The customer's rating page (public/rate.html) at /rate/<key>, as the rewrite in vercel.json serves it.
const ratingPage = {
  name: 'rating-page',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (/^\/rate\/[^/]+$/.test(req.url.split('?')[0])) req.url = '/rate.html';
      next();
    });
  },
};

// In development the API runs on :4000 and is proxied, so the browser sees a
// single origin (same as production on Vercel, where /api is served by the
// serverless function on the same domain).
export default defineConfig({
  plugins: [react(), storefrontPreview, ratingPage],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:4000', changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.js'],
  },
});
