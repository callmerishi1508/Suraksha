import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Isolated browser tests use another loopback API port; production defaults stay unchanged.
const apiPort = Number(process.env.SURAKSHA_DEV_API_PORT || 3001)
if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535)
  throw new Error('Invalid local API port')
const proxy = { '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true } }

function thirdPartyNotices() {
  return {
    name: 'suraksha-third-party-notices',
    generateBundle() {
      const files = [
        'NOTICE.txt',
        ...readdirSync(new URL('./public/licenses/', import.meta.url)).map(
          (name) => `licenses/${name}`,
        ),
      ]
      for (const fileName of files) {
        this.emitFile({
          type: 'asset',
          fileName,
          source: readFileSync(new URL(`./public/${fileName}`, import.meta.url)),
        })
      }
    },
  }
}

function privatePathBoundary() {
  const privatePrefixes = [
    '/server/',
    '/.local/',
    '/.remember/',
    '/__agent__/',
    '/test-results/',
    '/playwright-report/',
    '/sampled-frames/',
    '/@fs/',
  ]
  return {
    name: 'surakha-private-path-boundary',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        let pathname
        try {
          pathname = decodeURIComponent(String(request.url ?? '').split('?')[0]).toLowerCase()
        } catch {
          response.statusCode = 400
          response.end('Private application path unavailable.')
          return
        }
        if (
          privatePrefixes.some((prefix) => pathname.startsWith(prefix)) ||
          /(?:^|\/)\.(?:api|maintenance)-test-[^/]+(?:\/|$)/u.test(pathname) ||
          /(?:^|\/)\.suraksa[^/]*(?:\/|$)/u.test(pathname)
        ) {
          response.statusCode = 403
          response.setHeader('Content-Type', 'text/plain; charset=utf-8')
          response.end('Private application path unavailable.')
          return
        }
        next()
      })
    },
  }
}

export default defineConfig({
  // Emit notices through the bundler: copyFile's metadata operations fail on this DrvFS mount.
  publicDir: false,
  plugins: [privatePathBoundary(), react(), thirdPartyNotices()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy,
    // Development assets are not an alternate unauthenticated storage endpoint.
    fs: {
      strict: true,
      allow: ['src', 'node_modules', 'index.html'].map((path) =>
        fileURLToPath(new URL(path, import.meta.url)),
      ),
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem,key}',
        '**/.git/**',
        '**/server/**',
        '**/.local/**',
        '**/.remember/**',
        '**/__agent__/**',
        '**/test-results/**',
        '**/playwright-report/**',
        '**/sampled-frames/**',
        '**/.suraksha*',
        '**/.suraksha*/**',
        '**/*.{sqlite,sqlite-wal,sqlite-shm,db,db-wal,db-shm}',
        '**/omnirush-session-*.html',
      ],
    },
    // Private media and maintenance trees are not frontend source. Watching them
    // can retain Windows directory handles during safe new-directory publication.
    watch: {
      ignored: [
        '**/server/**',
        '**/.local/**',
        '**/.remember/**',
        '**/__agent__/**',
        '**/test-results/**',
        '**/playwright-report/**',
      ],
    },
  },
  // Local built-asset verification only; Vite preview is not production hosting.
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    proxy,
  },
})
