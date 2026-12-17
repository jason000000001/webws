// Must be the first import in main.tsx: installs the Node-style globals that
// Baileys and its dependencies expect before any dependency module evaluates.
import { Buffer } from 'buffer'
import processShim from './shims/process'

const g = globalThis as any

if (!g.global) g.global = globalThis
if (!g.Buffer) g.Buffer = Buffer

// The `buffer` npm package (6.x) predates Node's 'base64url' encoding, but
// Baileys calls `routingInfo.toString('base64url')` when opening the socket
// (the ED query param). Patch Buffer to support base64url in all forms.
try {
  const Buf: any = Buffer
  if (typeof Buf.isEncoding !== 'function' || !Buf.isEncoding('base64url')) {
    const origToString = Buf.prototype.toString
    const origFrom = Buf.from
    const origIsEncoding = Buf.isEncoding
    const origByteLength = Buf.byteLength
    const norm = (enc: any) => (typeof enc === 'string' && enc.toLowerCase() === 'base64url' ? 'base64url' : enc)
    const toBase64Url = (s: string) => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    const fromBase64Url = (s: string) => {
      let t = String(s).replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')
      while (t.length % 4 !== 0) t += '='
      return t
    }
    Buf.prototype.toString = function (encoding?: any, start?: any, end?: any) {
      const enc = norm(encoding)
      if (enc === 'base64url') {
        return toBase64Url(origToString.call(this, 'base64', start, end))
      }
      return origToString.call(this, enc, start, end)
    }
    Buf.from = function (value: any, encodingOrOffset?: any, length?: any) {
      const enc = norm(encodingOrOffset)
      if (enc === 'base64url' && typeof value === 'string') {
        return origFrom.call(Buf, fromBase64Url(value), 'base64')
      }
      if (arguments.length >= 3) return origFrom.call(Buf, value, enc, length)
      if (arguments.length === 2) return origFrom.call(Buf, value, enc)
      return origFrom.call(Buf, value)
    }
    Buf.isEncoding = function (encoding?: any) {
      return norm(encoding) === 'base64url' ? true : origIsEncoding.call(Buf, encoding)
    }
    Buf.byteLength = function (string: any, encoding?: any) {
      if (norm(encoding) === 'base64url' && typeof string === 'string') {
        return origFrom.call(Buf, fromBase64Url(string), 'base64').length
      }
      return origByteLength.call(Buf, string, encoding)
    }
  }
} catch {
  // ignore patch failures
}

// Debug ring buffer for in-page diagnostics (window.__WEBWS_LOGS__)
try {
  const logs: string[] = (g.__WEBWS_LOGS__ = g.__WEBWS_LOGS__ || [])
  const fmt = (a: any) => {
    if (typeof a === 'string') return a
    if (a instanceof Error) return a.stack || a.message
    try {
      return JSON.stringify(a, (_k, v) => (v instanceof Uint8Array ? `[Uint8Array ${v.length}]` : v))
    } catch {
      return String(a)
    }
  }
  const push = (kind: string, args: any[]) => {
    try {
      logs.push(`${new Date().toISOString().slice(11, 19)} [${kind}] ${args.map(fmt).join(' ')}`)
      if (logs.length > 500) logs.splice(0, logs.length - 500)
    } catch {
      // ignore
    }
  }
  for (const k of ['log', 'warn', 'error'] as const) {
    const orig = console[k].bind(console)
    console[k] = (...a: any[]) => {
      push(k, a)
      orig(...a)
    }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('error', (e) => push('uncaught', [e.error?.stack || e.message]))
    window.addEventListener('unhandledrejection', (e: any) => push('unhandledrejection', [e.reason?.stack || String(e.reason)]))
  }
} catch {
  // ignore
}

// fetch adjustments for Baileys in the browser:
// 1) Cross-origin `redirect: 'manual'` responses are opaque redirects (status 0,
//    no Location header), which breaks Baileys' manual redirect follower used
//    for WhatsApp media downloads. Let the browser follow redirects instead.
// 2) If a WhatsApp CDN request fails because of CORS/network, retry through the
//    same-origin dev/preview proxy added in vite.config.ts.
if (typeof g.fetch === 'function') {
  const nativeFetch = g.fetch.bind(g)
  const isWaMediaUrl = (u: string) => {
    try {
      const host = new URL(u, location.href).hostname.toLowerCase()
      return host === 'whatsapp.net' || host.endsWith('.whatsapp.net')
    } catch {
      return false
    }
  }
  g.fetch = async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input?.url
    const manual = !!(init && init.redirect === 'manual')
    const nextInit = manual ? { ...init, redirect: 'follow' } : init
    try {
      return await nativeFetch(input, nextInit)
    } catch (err) {
      if (manual && typeof url === 'string' && isWaMediaUrl(url) && typeof location !== 'undefined' && location.protocol.startsWith('http')) {
        try {
          const res = await nativeFetch(`/__webws_media_proxy?url=${encodeURIComponent(url)}`, { redirect: 'follow' })
          if (res.headers.get('x-webws-media-proxy') === '1') return res
        } catch {
          // fall through to the original error
        }
      }
      throw err
    }
  }
}

// Node timers return objects with .unref()/.ref(); browser timers return numbers.
// Wrap the numeric handle in a Number object carrying those methods (clearTimeout
// still coerces it back to the timer id).
function wrapTimer(id: any) {
  if (typeof id === 'number') {
    const handle: any = Object(id)
    handle.unref = () => handle
    handle.ref = () => handle
    handle.hasRef = () => true
    handle[Symbol.toPrimitive] = () => id
    return handle
  }
  return id
}
const rawSetTimeout = globalThis.setTimeout
const rawSetInterval = globalThis.setInterval
g.setTimeout = (fn: any, ms?: any, ...args: any[]) => wrapTimer(rawSetTimeout.call(globalThis, fn, ms, ...args))
g.setInterval = (fn: any, ms?: any, ...args: any[]) => wrapTimer(rawSetInterval.call(globalThis, fn, ms, ...args))
if (!g.setImmediate) {
  g.setImmediate = (fn: any, ...args: any[]) => wrapTimer(rawSetTimeout.call(globalThis, () => fn(...args), 0))
  g.clearImmediate = (id: any) => clearTimeout(id)
}
if (!g.process) {
  g.process = processShim
} else {
  // Make sure Baileys detects a non-Node runtime (web fetch upload path)
  g.process.versions = g.process.versions || {}
  g.process.versions.node = null
  if (!g.process.nextTick) g.process.nextTick = processShim.nextTick
}
