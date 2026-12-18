import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const isDesktopMode = mode === 'desktop';
  const outDirName = isDesktopMode ? 'desktop/app-dist' : 'dist';

  return {
    base: isDesktopMode ? './' : '/',
    define: isDesktopMode
      ? { 'import.meta.env.VITE_APP_MODE': JSON.stringify('desktop') }
      : undefined,
    build: isDesktopMode
      ? {
          outDir: 'desktop/app-dist',
          emptyOutDir: true,
        }
      : undefined,
    plugins: [
      react(),
      tailwindcss(),
      ...(isDesktopMode
        ? [
            {
              name: 'desktop-pwa-register-stub',
              resolveId(id: string) {
                if (id === 'virtual:pwa-register') return '\0virtual:pwa-register';
                return undefined;
              },
              load(id: string) {
                if (id === '\0virtual:pwa-register') {
                  return 'export function registerSW() { return () => Promise.resolve(); }';
                }
                return undefined;
              },
            },
          ]
        : [
            VitePWA({
              registerType: 'autoUpdate',
              includeAssets: [
                'icon.svg',
                'favicon.ico',
                'apple-touch-icon.png',
                'pwa-192x192.png',
                'pwa-512x512.png',
              ],
              manifest: {
                id: '/',
                name: 'POS_TECH — Gestion Commerciale SaaS',
                short_name: 'POS_TECH',
                description: 'Logiciel de gestion commerciale multi-entreprises et caisse Offline-First.',
                theme_color: '#071F49',
                background_color: '#F3F6FB',
                display: 'standalone',
                start_url: '/',
                scope: '/',
                lang: 'fr',
                icons: [
                  {
                    src: '/pwa-192x192.png',
                    sizes: '192x192',
                    type: 'image/png',
                    purpose: 'any',
                  },
                  {
                    src: '/pwa-512x512.png',
                    sizes: '512x512',
                    type: 'image/png',
                    purpose: 'any',
                  },
                  {
                    src: '/pwa-maskable-512x512.png',
                    sizes: '512x512',
                    type: 'image/png',
                    purpose: 'maskable',
                  },
                ],
              },
              workbox: {
                globPatterns: ['**/*.{js,css,html,ico,png,svg,jpg,woff,woff2}'],
                maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
                runtimeCaching: [
                  {
                    urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'google-fonts-cache',
                      expiration: {
                        maxEntries: 10,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                  {
                    urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'gstatic-fonts-cache',
                      expiration: {
                        maxEntries: 10,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                ],
              },
              devOptions: {
                enabled: true,
                type: 'module',
              },
            }),
          ]),
      {
        name: 'pwa-dev-hmr-send-guard',
        apply: 'serve',
        transformIndexHtml: {
          order: 'post',
          handler(html: string) {
            // src/main.tsx registers the dev SW directly via virtual:pwa-register;
            // removing the HMR-based dev-ready script prevents Vite 8 ws.send(undefined) errors when HMR WS is disabled/proxied.
            return html.replace(
              /<script id="vite-plugin-pwa:register-dev-sw"[\s\S]*?<\/script>/g,
              ''
            );
          },
        },
        transform(code: string, id: string) {
          if (id.includes('pwa-entry-point-loaded')) {
            return {
              code: code.replace(/import\.meta\.hot\.send\([^)]*\);?/g, 'void 0;'),
              map: null,
            };
          }
          return undefined;
        },
      },
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, outDirName);
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
