// Browser shim for Node's `fs` / `node:fs`.
// Baileys stages media through temp files and reads its WASM binaries with
// readFileSync(new URL(...)). We provide an in-memory filesystem (memfs) and
// serve pre-fetched WASM bytes for `.wasm` URLs.
import * as memfs from 'memfs'
import { Buffer } from 'buffer'

const G = globalThis as any

function wasmBytes(location: any): Uint8Array | null {
  const s = typeof location === 'string' ? location : location?.href ? String(location.href) : String(location)
  if (!s.includes('.wasm')) return null
  const w = G.__WEBWS_WASM__
  if (!w) return null
  if (s.includes('nosimd')) return w.nosimd ? new Uint8Array(w.nosimd) : null
  if (s.includes('simd')) return w.simd ? new Uint8Array(w.simd) : null
  return null
}

const memfsAny = memfs as any
const realFs = memfsAny.fs ?? memfsAny

// Baileys writes encrypted media to `${os.tmpdir()}/...` before uploading.
// memfs starts without directories, so create /tmp (and /home) up front.
try {
  const v = memfsAny.vol
  if (v?.mkdirSync) {
    v.mkdirSync('/tmp', { recursive: true })
    v.mkdirSync('/home', { recursive: true })
  } else {
    realFs.mkdirSync('/tmp', { recursive: true })
    realFs.mkdirSync('/home', { recursive: true })
  }
} catch {
  // ignore if already present
}

const originalReadFileSync = realFs.readFileSync.bind(realFs)

export function readFileSync(path: any, options?: any): any {
  const bytes = wasmBytes(path)
  if (bytes) {
    const enc = typeof options === 'string' ? options : options?.encoding
    if (enc) return new TextDecoder().decode(bytes)
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  return originalReadFileSync(path, options)
}

export const promises = realFs.promises
export const createReadStream = realFs.createReadStream.bind(realFs)
export const createWriteStream = realFs.createWriteStream.bind(realFs)
export const constants = memfsAny.constants ?? {}
export const vol = memfsAny.vol
// Baileys' compiled JS imports `WriteStream` from 'fs' for types only; when
// served as native ESM the binding still has to exist.
export const WriteStream: any = (memfsAny as any).WriteStream ?? class WriteStream {}
export const ReadStream: any = (memfsAny as any).ReadStream ?? class ReadStream {}

// Re-export every other fs API from memfs
export * from 'memfs'

// Default export mirrors `fs` with our readFileSync override
const fsProxy = new Proxy(realFs, {
  get(target, prop, receiver) {
    if (prop === 'readFileSync') return readFileSync
    if (prop === 'promises') return promises
    const v = Reflect.get(target, prop, receiver)
    return typeof v === 'function' ? v.bind(target) : v
  },
})

export default fsProxy
