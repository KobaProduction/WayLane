import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import svgr from 'vite-plugin-svgr'
import path from 'path'
import { VitePWA } from 'vite-plugin-pwa'

// Only the explicitly selected loopback port of the isolated local Backend
// may be proxied. Reject arbitrary URLs and any noncanonical port spelling.
const localBackendMatch = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(process.env.WAYLANE_LOCAL_DEV_API ?? '')
const localBackend = localBackendMatch && Number(localBackendMatch[1]) >= 1024 && Number(localBackendMatch[1]) <= 65535
  ? `http://127.0.0.1:${localBackendMatch[1]}` : undefined

const shellJavaScript = new Set<string>()

export default defineConfig({
  base: process.env.BASE_URL,
  clearScreen: false,
  server: {
    host: true,
    // Explicit local development only: proxy browser requests to a LOCAL
    // backend process, never to Coolify, production or another network host.
    proxy: localBackend ? { '/api': localBackend, '/sub': localBackend } : undefined,
    watch: {
      ignored: ['**/build/**'],
    },
  },
  build: {
    outDir: 'build',
    assetsDir: 'statics',
    emptyOutDir: false,
    // Let the bundler preserve lazy import boundaries; manual vendor groups
    // pulled chart and dialog dependencies into the initial app shell.
  },
  resolve: {
    dedupe: ['react', 'react-dom'],
    tsconfigPaths: true,
    alias: [
      {
        find: '@',
        replacement: path.resolve(import.meta.dirname, 'src'),
      },
    ],
  },
  optimizeDeps: {
    holdUntilCrawlEnd: false,
    entries: ['index.html'],
    include: [
      'react',
      'react-dom',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      '@tanstack/react-query',
      'dayjs',
      'lodash.debounce',
      'react-use-websocket',
      // react-ace 14 ships CommonJS. It must be prebundled for Vite's native
      // dev ESM imports; excluding it causes the mobile JSON editor to crash.
      'react-ace',
      'ace-builds/src-noconflict/ace',
    ],
    exclude: ['monaco-editor', '@monaco-editor/react', 'lucide-react'],
  },
  plugins: [
    tailwindcss(),
    react(),
    svgr(),
    {
      name: 'waylane-locale-updates',
      apply: 'serve',
      handleHotUpdate({ file, server }) {
        const locales = path.resolve(server.config.publicDir, 'statics/locales')
        if (path.dirname(path.resolve(file)) !== locales || !file.endsWith('.json')) return
        server.ws.send({ type: 'custom', event: 'waylane:locale', data: path.basename(file, '.json') })
        return []
      },
    },
    {
      name: 'collect-shell-precache',
      generateBundle(_, bundle) {
        shellJavaScript.clear()
        const visit = (fileName: string) => {
          const chunk = bundle[fileName]
          if (chunk?.type !== 'chunk' || shellJavaScript.has(fileName)) return
          shellJavaScript.add(fileName)
          chunk.imports.forEach(visit)
        }
        // Follow static imports only; route, dialog and editor chunks stay deferred.
        Object.values(bundle).forEach(chunk => {
          if (chunk.type === 'chunk' && chunk.isEntry) visit(chunk.fileName)
        })
      },
    },
    VitePWA({
      // index.html links the shared WayLane manifest in public/statics/favicon.
      manifest: false,
      registerType: 'prompt',
      injectRegister: false,
      workbox: {
        navigateFallback: '/index.html',
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        globIgnores: ['statics/editor.api*.js', 'statics/ts.worker*.js'],
        // Preserve the shell offline without downloading every lazy chunk on install.
        manifestTransforms: [
          async entries => ({
            manifest: entries.filter(entry => !entry.url.endsWith('.js') || shellJavaScript.has(entry.url)),
            warnings: [],
          }),
        ],
        runtimeCaching: [
          {
            urlPattern: ({ request, url, sameOrigin }) => sameOrigin && request.destination === 'script' && /\/statics\/[^/]+\.js$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'waylane-lazy-javascript',
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 128, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
        ],
        cleanupOutdatedCaches: false,
        skipWaiting: false,
        clientsClaim: false,
      },
    }),
  ],
})
