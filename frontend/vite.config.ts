import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { VitePWA, type ManifestOptions } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

/** The web app manifest. Exported for src/icons.test.ts. */
export const manifest: Partial<ManifestOptions> = {
  name: 'Con-Fuzion',
  short_name: 'Con-Fuzion',
  description: 'Host and join convention meetups.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  // Keep in sync with --color-surface in src/index.css.
  theme_color: '#fff6ea',
  background_color: '#fff6ea',
  // Placeholders rendered by `npm run icons` (frontend/ASSETS.md). The artist's icons keep these names.
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    { src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
  ],
};

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // The user decides when to reload onto a new version (D-020, src/components/UpdateNote.tsx).
      registerType: 'prompt',
      manifest,
      workbox: {
        // The push and notificationclick handlers (public/push-sw.js). Keeping `generateSW` and importing
        // the handlers means the precache and the runtime rule below stay exactly as they were, and no
        // workbox-* package has to become a direct dependency, which `injectManifest` would need.
        importScripts: ['push-sw.js'],
        // The moderation chunk isn't precached, so only a moderator who opens `/admin` downloads it.
        // It's named after `AdminArea.tsx`, so renaming that file means renaming the pattern.
        // The first pattern is Workbox's default, which setting this option would otherwise drop.
        globIgnores: ['**/node_modules/**/*', 'assets/AdminArea-*.js'],
        // The SPA shell fallback must never swallow API calls.
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // My plans reads offline from its last good responses, and so does `/api/me`, which
            // the app needs to know you're signed in. Nothing else is cached: every other API call,
            // and every write, goes to the network. The app clears this cache when a session ends.
            urlPattern: ({ url }) =>
              url.pathname === '/api/me' ||
              (url.pathname === '/api/events' && url.searchParams.get('scope') === 'attending'),
            handler: 'NetworkFirst',
            options: {
              // Keep in sync with OFFLINE_CACHE in src/api/offlineCache.ts.
              cacheName: 'my-schedule',
              networkTimeoutSeconds: 5,
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 10, maxAgeSeconds: 7 * 24 * 60 * 60 },
            },
          },
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://localhost:8080' },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
  },
});
