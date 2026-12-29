import { defineConfig, transformWithEsbuild, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const shim = (name: string) => path.resolve(dir, 'src/shims', `${name}.ts`)
const appVersion: string = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(dir, 'package.json'), 'utf8')).version || '0.0.0'
  } catch {
    return '0.0.0'
  }
})()
const appBuildTime = new Date().toISOString()

// Serves /__webws_version with the latest source modification time (dev and
// preview) so the footer in the app can show whether the refreshed page is the
// newest code.
function versionInfoPlugin(version: string): Plugin {
  let cache = { at: 0, build: appBuildTime }
  const latestSourceMtime = () => {
    const now = Date.now()
    if (now - cache.at < 1000) return cache.build
    let max = 0
    const walk = (d: string) => {
      let entries: fs.Dirent[] = []
      try {
        entries = fs.readdirSync(d, { withFileTypes: true })
      } catch {
        return
      }
      for (const ent of entries) {
        const p = path.join(d, ent.name)
        if (ent.isDirectory()) walk(p)
        else {
          try {
            const st = fs.statSync(p)
            if (st.mtimeMs > max) max = st.mtimeMs
          } catch {
            // ignore
          }
        }
      }
    }
    walk(path.resolve(dir, 'src'))
    cache = { at: now, build: new Date(max || Date.now()).toISOString() }
    return cache.build
  }
  const middleware = (req: any, res: any, next: () => void) => {
    if (!req.url || !req.url.split('?')[0].endsWith('/__webws_version')) return next()
    res.setHeader('content-type', 'application/json')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify({ version, build: latestSourceMtime() }))
  }
  return {
    name: 'webws-version-info',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}

// Baileys' signal key store uses AsyncLocalStorage to scope transactions.
// The browser has no async_hooks, so our shim propagates context through
// promise callbacks — which requires async/await in these dependencies to be
// lowered to promise chains (esbuild's __async helper) rather than native
// await (which bypasses Promise.prototype.then).
function lowerAsyncAwaitDeps(): Plugin {
  return {
    name: 'webws-lower-async-await-deps',
    enforce: 'pre',
    async transform(code, id) {
      const clean = id.split('?')[0]
      if (!/node_modules[\\/](@whiskeysockets[\\/]baileys|libsignal|baileys-core)[\\/]/.test(clean)) return null
      if (!/\.[cm]?js$/.test(clean)) return null
      const res = await transformWithEsbuild(code, clean, {
        loader: 'js',
        target: 'es2020',
        supported: { 'async-await': false },
        sourcemap: false,
      })
      return { code: res.code, map: null }
    },
  }
}

// Same-origin fallback proxy for WhatsApp media CDN requests that fail in the
// browser (CORS / opaque redirects). Client-side fetch retries media downloads
// through /__webws_media_proxy?url=... when a direct CDN request fails.
function mediaProxyPlugin(): Plugin {
  const middleware = (req: any, res: any, next: () => void) => {
    if (!req.url) return next()
    const u = new URL(req.url, 'http://localhost')
    if (u.pathname !== '/__webws_media_proxy') return next()
    const target = u.searchParams.get('url')
    if (!target) {
      res.statusCode = 400
      res.end('missing url')
      return
    }
    let parsed: URL
    try {
      parsed = new URL(target)
    } catch {
      res.statusCode = 400
      res.end('bad url')
      return
    }
    const host = parsed.hostname.toLowerCase()
    if (parsed.protocol !== 'https:' || !(host === 'whatsapp.net' || host.endsWith('.whatsapp.net'))) {
      res.statusCode = 400
      res.setHeader('x-webws-media-proxy', '1')
      res.end('untrusted host')
      return
    }
    void (async () => {
      try {
        const upstream = await fetch(target, { redirect: 'follow' })
        res.statusCode = upstream.status
        res.setHeader('x-webws-media-proxy', '1')
        res.setHeader('access-control-allow-origin', '*')
        const ct = upstream.headers.get('content-type')
        if (ct) res.setHeader('content-type', ct)
        const cl = upstream.headers.get('content-length')
        if (cl) res.setHeader('content-length', cl)
        if (!upstream.body) {
          res.end()
          return
        }
        const reader = upstream.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          res.write(Buffer.from(value))
        }
        res.end()
      } catch (err: any) {
        res.statusCode = 502
        res.setHeader('x-webws-media-proxy', '1')
        res.end(String(err?.message || err))
      }
    })()
  }
  return {
    name: 'webws-media-proxy',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}

// Local proxy for Giphy (api.giphy.com only allows web.whatsapp.com origins, so
// the browser cannot call it directly). api keys stay on the server side.
const GIPHY_ROUTES: Record<string, { path: string; key: string }> = {
  '/giphy/stickers/trending': { path: '/stickers/trending', key: 'IcFGVIXMF58T3GwUillos3P7haFgbzTq' },
  '/giphy/stickers/search': { path: '/stickers/search', key: 'IcFGVIXMF58T3GwUillos3P7haFgbzTq' },
  '/giphy/gifs/search': { path: '/gifs/search', key: 'g3Dm3RlhPhuOA' },
  '/giphy/gifs/trending': { path: '/gifs/trending', key: 'g3Dm3RlhPhuOA' },
}

function giphyProxyPlugin(): Plugin {
  const middleware = (req: any, res: any, next: () => void) => {
    if (!req.url) return next()
    const url = new URL(req.url, 'http://localhost')
    const route = GIPHY_ROUTES[url.pathname]
    if (!route) return next()
    const params = new URLSearchParams(url.searchParams)
    params.set('api_key', route.key)
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-webws-giphy-proxy', '1')
    void (async () => {
      try {
        const upstream = await fetch(`https://api.giphy.com/v1${route.path}?${params.toString()}`, {
          signal: AbortSignal.timeout(15000),
        })
        const text = await upstream.text()
        res.statusCode = upstream.status
        res.end(text)
      } catch (err: any) {
        res.statusCode = 502
        res.end(JSON.stringify({ meta: { status: 502, msg: String(err?.message || err) }, data: [] }))
      }
    })()
  }
  return {
    name: 'webws-giphy-proxy',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}

// Baileys and its WASM core are written for Node. These aliases map every Node
// builtin it touches to browser-safe implementations (or lightweight shims).
const nodePolyfillAliases = [
  { find: /^node:crypto$/, replacement: shim('crypto') },
  { find: /^crypto$/, replacement: shim('crypto') },
  { find: /^node:fs\/promises$/, replacement: shim('fs-promises') },
  { find: /^fs\/promises$/, replacement: shim('fs-promises') },
  { find: /^node:fs$/, replacement: shim('fs') },
  { find: /^fs$/, replacement: shim('fs') },
  { find: /^node:zlib$/, replacement: 'browserify-zlib' },
  { find: /^zlib$/, replacement: 'browserify-zlib' },
  { find: /^node:stream\/promises$/, replacement: shim('stream-promises') },
  { find: /^stream\/promises$/, replacement: shim('stream-promises') },
  { find: /^node:stream$/, replacement: shim('stream') },
  { find: /^stream$/, replacement: shim('stream') },
  { find: /^node:events$/, replacement: 'events' },
  { find: /^events$/, replacement: 'events' },
  { find: /^node:util$/, replacement: 'util' },
  { find: /^util$/, replacement: 'util' },
  { find: /^node:buffer$/, replacement: 'buffer' },
  { find: /^buffer$/, replacement: 'buffer' },
  { find: /^node:url$/, replacement: shim('url') },
  { find: /^url$/, replacement: shim('url') },
  { find: /^node:path$/, replacement: 'path-browserify' },
  { find: /^path$/, replacement: 'path-browserify' },
  { find: /^node:os$/, replacement: shim('os') },
  { find: /^os$/, replacement: shim('os') },
  { find: /^node:net$/, replacement: shim('net') },
  { find: /^net$/, replacement: shim('net') },
  { find: /^node:http$/, replacement: shim('http') },
  { find: /^http$/, replacement: shim('http') },
  { find: /^node:https$/, replacement: shim('http') },
  { find: /^https$/, replacement: shim('http') },
  { find: /^node:assert$/, replacement: 'assert' },
  { find: /^assert$/, replacement: 'assert' },
  { find: /^node:process$/, replacement: shim('process') },
  { find: /^process$/, replacement: shim('process') },
  { find: /^node:async_hooks$/, replacement: shim('async-hooks') },
  { find: /^async_hooks$/, replacement: shim('async-hooks') },
  { find: /^node:dns$/, replacement: shim('dns') },
  { find: /^dns$/, replacement: shim('dns') },
  { find: /^node:child_process$/, replacement: shim('child_process') },
  { find: /^child_process$/, replacement: shim('child_process') },
  { find: /^node:vm$/, replacement: shim('vm') },
  { find: /^vm$/, replacement: shim('vm') },
  { find: /^ws$/, replacement: shim('ws') },
  // baileys-voip imports the unscoped `baileys` package; keep a single Baileys instance.
  { find: /^baileys$/, replacement: '@whiskeysockets/baileys' },
  // Node-only transports that baileys-voip re-exports; calls in the browser use the
  // RTCPeerConnection dialer or our own tunnel, so these are never called.
  { find: /^node:dgram$/, replacement: shim('dgram') },
  { find: /^dgram$/, replacement: shim('dgram') },
  { find: /^node-datachannel$/, replacement: shim('node-datachannel') },
]

export default defineConfig({
  plugins: [versionInfoPlugin(appVersion), mediaProxyPlugin(), giphyProxyPlugin(), lowerAsyncAwaitDeps(), react(), tailwindcss()],
  define: {
    global: 'globalThis',
    __WEBWS_VERSION__: JSON.stringify(appVersion),
    __WEBWS_BUILD_TIME__: JSON.stringify(appBuildTime),
  },
  resolve: {
    alias: nodePolyfillAliases,
  },
  optimizeDeps: {
    // These are served as source so the async/await-lowering plugin above can
    // process them in dev as well as production builds. baileys-voip is excluded
    // so its `new URL('…wasm', import.meta.url)` resolves against the real file.
    exclude: ['@whiskeysockets/baileys', '@whiskeysockets/baileys/lib/Signal/libsignal.js', 'libsignal', 'baileys-core', 'baileys-voip'],
    include: [
      'qrcode',
      'protococktail',
      'protobufjs/minimal',
      '@hapi/boom',
      'pino',
      'lru-cache',
      'long',
      'async-mutex',
      '@cacheable/node-cache',
    ],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.WEBWS_BACKEND || 'http://127.0.0.1:49593',
        changeOrigin: true,
      },
      '/health': {
        target: process.env.WEBWS_BACKEND || 'http://127.0.0.1:49593',
        changeOrigin: true,
      },
      // Call media tunnel (UDP relay gateway). Must precede '/ws' to win the prefix match.
      '/ws/udp-relay': {
        target: process.env.WEBWS_UDP_RELAY || process.env.WEBWS_BACKEND || 'http://127.0.0.1:49593',
        changeOrigin: true,
        ws: true,
      },
      '/ws': {
        target: process.env.WEBWS_BACKEND || 'http://127.0.0.1:49593',
        changeOrigin: true,
        ws: true,
      },
      '/wa-ws': {
        target: 'https://web.whatsapp.com',
        changeOrigin: true,
        ws: true,
        rewrite: (p) => p.replace(/^\/wa-ws/, '/ws/chat'),
      },
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 8000,
  },
})

