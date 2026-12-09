import { createServer, request as httpRequest } from 'node:http'
import { constants } from 'node:fs'
import { lstat, readdir, realpath, open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { listenLoopback } from '../server/http-listen.mjs'

export const DESKTOP_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ')
export const DESKTOP_PERMISSIONS =
  'camera=(self), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), hid=(), payment=(), fullscreen=()'
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
}
export function allowedDistPath(path) {
  return (
    path === 'index.html' ||
    path === 'NOTICE.txt' ||
    /^licenses\/[A-Za-z0-9_-]+\.txt$/.test(path) ||
    /^assets\/[A-Za-z0-9_-]+\.(?:js|css|woff2?|png|svg|webp|ico)$/.test(path)
  )
}

// Fail closed on symlinks/junctions at every level; never follow a dist link to private storage.
export async function safeFile(path) {
  const absolute = resolve(path)
  for (let current = absolute; ; current = dirname(current)) {
    const info = await lstat(current)
    if (info.isSymbolicLink() || (current === absolute ? !info.isFile() : !info.isDirectory()))
      throw new Error('Unsafe application asset.')
    if (dirname(current) === current) break
  }
  if ((await realpath(absolute)).toLowerCase() !== absolute.toLowerCase())
    throw new Error('Unsafe application asset.')
  return absolute
}

export async function collectDist(root) {
  const files = new Map()
  async function visit(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = `${prefix}${entry.name}`
      if (entry.isSymbolicLink()) throw new Error('Unsafe application asset.')
      if (entry.isDirectory()) {
        if (!prefix && ['assets', 'licenses'].includes(entry.name))
          await visit(join(directory, entry.name), `${relative}/`)
        else throw new Error('Unexpected application asset directory.')
      } else {
        if (!allowedDistPath(relative)) throw new Error('Unexpected application asset.')
        files.set(`/${relative}`, await safeFile(join(directory, entry.name)))
      }
    }
  }
  await visit(resolve(root))
  if (!files.has('/index.html') || !files.has('/NOTICE.txt'))
    throw new Error('Compiled application is incomplete.')
  return files
}

function headers(response) {
  response.setHeader('Content-Security-Policy', DESKTOP_CSP)
  response.setHeader('Permissions-Policy', DESKTOP_PERMISSIONS)
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  response.setHeader('Cache-Control', 'no-store')
}
function reject(response, code) {
  response.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' })
  response.end('Local application request unavailable.')
}
const HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])
function forwardedHeaders(input) {
  const result = {}
  const connection = String(input.connection || '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
  for (const [key, value] of Object.entries(input))
    if (
      !HOP.has(key) &&
      !connection.includes(key) &&
      !key.startsWith('x-forwarded-') &&
      value !== undefined
    )
      result[key] = value
  return result
}
const MAX_BODY = 2 * 1024 * 1024 // bounded sampled JPEG uploads; API applies its smaller route-specific limits.
const MAX_RESPONSE = 32 * 1024 * 1024
const hasControlOrSpace = (value) => [...value].some((character) => character.charCodeAt(0) <= 0x20)

export async function startFrontend(distDirectory) {
  const files = await collectDist(distDirectory)
  const identities = new Map()
  for (const file of files.values()) identities.set(file, await lstat(file))
  let backendPort = null
  let origin
  let closing
  const upstreams = new Set()
  const server = createServer(async (request, response) => {
    headers(response)
    if (request.headers.host !== new URL(origin).host) return reject(response, 403)
    if (request.headers.origin && request.headers.origin !== origin) return reject(response, 403)
    // Connection nominations cannot erase end-to-end authorization or browser
    // context before the owned API evaluates its machine/browser boundary.
    const nominated = String(request.headers.connection || '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
    if (
      nominated.some(
        (name) =>
          ['host', 'origin', 'cookie', 'authorization', 'x-csrf-token'].includes(name) ||
          name.startsWith('sec-fetch-'),
      )
    )
      return reject(response, 403)
    const raw = request.url || ''
    // Request targets are origin-form only. Reject ambiguity before URL normalization.
    if (!raw.startsWith('/') || raw.startsWith('//') || /[\\#]/.test(raw) || hasControlOrSpace(raw))
      return reject(response, 400)
    let pathname
    try {
      pathname = decodeURIComponent(raw.split('?')[0])
    } catch {
      return reject(response, 400)
    }
    if (
      /[\\%:]/.test(pathname) ||
      hasControlOrSpace(pathname) ||
      pathname.split('/').some((part) => part === '.' || part === '..')
    )
      return reject(response, 400)
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      if (!backendPort || closing) return reject(response, 503)
      const size = Number(request.headers['content-length'] || 0)
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BODY) return reject(response, 413)
      const chunks = []
      let bytes = 0
      let exceeded = false
      try {
        for await (const chunk of request) {
          bytes += chunk.length
          if (bytes > MAX_BODY) {
            exceeded = true
            break
          }
          chunks.push(chunk)
        }
      } catch {
        if (!response.destroyed) reject(response, 400)
        return
      }
      if (exceeded) return reject(response, 413)
      const body = Buffer.concat(chunks)
      const outbound = forwardedHeaders(request.headers)
      // Cookie and Origin survive unchanged. The only routing target is our owned API.
      outbound.host = `127.0.0.1:${backendPort}`
      if (body.length || request.headers['content-length'])
        outbound['content-length'] = String(body.length)
      const upstream = httpRequest(
        {
          hostname: '127.0.0.1',
          port: backendPort,
          method: request.method,
          path: raw,
          headers: outbound,
          timeout: 30_000,
        },
        (incoming) => {
          const received = forwardedHeaders(incoming.headers)
          // Never redirect the renderer to an arbitrary upstream location.
          delete received.location
          // The desktop policy applies to every response, including API media.
          delete received['content-security-policy']
          delete received['permissions-policy']
          for (const [key, value] of Object.entries(received)) response.setHeader(key, value)
          response.writeHead(incoming.statusCode || 502)
          let receivedBytes = 0
          incoming.on('data', (chunk) => {
            receivedBytes += chunk.length
            if (receivedBytes > MAX_RESPONSE) {
              incoming.destroy()
              response.destroy()
            } else response.write(chunk)
          })
          incoming.on('end', () => response.end())
          incoming.on('error', () => response.destroy())
        },
      )
      upstreams.add(upstream)
      const deadline = setTimeout(() => upstream.destroy(), 30_000)
      upstream.once('timeout', () => upstream.destroy())
      upstream.once('close', () => {
        clearTimeout(deadline)
        upstreams.delete(upstream)
      })
      upstream.once('error', () => {
        if (!response.headersSent) reject(response, 502)
        else response.destroy()
      })
      response.once('close', () => upstream.destroy())
      upstream.end(body)
      return
    }
    if (!['GET', 'HEAD'].includes(request.method)) return reject(response, 405)
    const file = files.get(pathname === '/' ? '/index.html' : pathname)
    if (!file) return reject(response, 404)
    try {
      await safeFile(file)
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      let content
      try {
        const expected = identities.get(file)
        const sameIdentity = (info) =>
          info.isFile() &&
          info.dev === expected.dev &&
          info.ino === expected.ino &&
          info.size === expected.size &&
          info.mtimeMs === expected.mtimeMs
        // Even if a path changes between validation and open, never send another file's bytes.
        if (!sameIdentity(await handle.stat())) throw new Error('Application asset changed.')
        content = await handle.readFile()
        if (!sameIdentity(await handle.stat())) throw new Error('Application asset changed.')
      } finally {
        await handle.close()
      }
      const extension = file.slice(file.lastIndexOf('.'))
      response.writeHead(200, { 'Content-Type': MIME[extension], 'Content-Length': content.length })
      response.end(request.method === 'HEAD' ? undefined : content)
    } catch {
      reject(response, 404)
    }
  })
  server.requestTimeout = 15_000
  server.headersTimeout = 10_000
  server.keepAliveTimeout = 1000
  server.maxHeadersCount = 80
  server.maxRequestsPerSocket = 200
  server.on('clientError', (_error, socket) => socket.destroy())
  await listenLoopback(server)
  origin = `http://127.0.0.1:${server.address().port}`
  return {
    origin,
    server,
    connectBackend(port) {
      if (!Number.isInteger(port) || port < 1 || port > 65535 || backendPort)
        throw new Error('Invalid owned API port.')
      backendPort = port
    },
    close() {
      closing ??= new Promise((resolve, reject) => {
        for (const upstream of upstreams) upstream.destroy()
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
      return closing
    },
  }
}
