// Browser shim for Node's `crypto` / `node:crypto`.
// Built on crypto-browserify (pure JS AES/SHA/HMAC/RNG) plus the few newer
// node:crypto APIs that Baileys' WASM core and libsignal call: hkdfSync,
// timingSafeEqual, randomInt.
import * as nodeCrypto from 'crypto-browserify'
import { Buffer } from 'buffer'

const c = nodeCrypto as any

export const randomBytes = c.randomBytes
export const randomFill = c.randomFill
export const randomFillSync = c.randomFillSync
export const createHash = c.createHash
export const createHmac = c.createHmac
export const createCipher = c.createCipher
export const createDecipher = c.createDecipher
export const createCipheriv = c.createCipheriv
export const createDecipheriv = c.createDecipheriv
export const createECDH = c.createECDH
export const createSign = c.createSign
export const createVerify = c.createVerify
export const pbkdf2 = c.pbkdf2
export const pbkdf2Sync = c.pbkdf2Sync
export const getHashes = c.getHashes
export const getCiphers = c.getCiphers
export const Cipher = c.Cipher
export const Decipher = c.Decipher
export const Hash = c.Hash
export const Hmac = c.Hmac

/** randomInt(max) – uniform integer in [0, max) */
export function randomInt(max: number): number {
  if (!Number.isInteger(max) || max <= 0) throw new RangeError('max must be a positive integer')
  if (max > 2 ** 48) throw new RangeError('max must be <= 2^48')
  if (max === 1) return 0
  const bytes = Math.ceil(Math.log2(max) / 8)
  const limit = Math.floor(256 ** bytes / max) * max
  for (;;) {
    const buf = randomBytes(bytes)
    let value = 0
    for (let i = 0; i < buf.length; i++) value = value * 256 + buf[i]
    if (value < limit) return value % max
  }
}

/** Constant-time comparison, same semantics as node:crypto.timingSafeEqual */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) {
    throw new TypeError('arguments must be Uint8Array or Buffer')
  }
  if (a.byteLength !== b.byteLength) {
    throw new RangeError('Input buffers must have the same byte length')
  }
  let diff = 0
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

/** HKDF-SHA256 (RFC 5869) returning an ArrayBuffer, like node:crypto.hkdfSync */
export function hkdfSync(
  digest: string,
  ikm: Uint8Array | ArrayBuffer,
  salt: Uint8Array | ArrayBuffer,
  info: Uint8Array | ArrayBuffer,
  keylen: number,
): ArrayBuffer {
  const d = String(digest).toLowerCase().replace('-', '')
  if (d !== 'sha256') throw new Error(`hkdfSync: unsupported digest "${digest}" (only sha256)`)
  if (!Number.isInteger(keylen) || keylen < 0 || keylen > 255 * 32) {
    throw new RangeError('hkdfSync: invalid keylen')
  }
  const toBuf = (v: Uint8Array | ArrayBuffer | undefined | null) =>
    !v ? Buffer.alloc(0) : v instanceof Uint8Array ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : Buffer.from(new Uint8Array(v))
  const hmac = (key: Uint8Array, data: Uint8Array) =>
    createHmac('sha256', key).update(data).digest() as Uint8Array
  const saltBuf = toBuf(salt)
  const saltKey = saltBuf.length ? saltBuf : Buffer.alloc(32, 0)
  const prk = hmac(saltKey, toBuf(ikm))
  const infoBuf = toBuf(info)
  const blocks: Uint8Array[] = []
  let prev: Uint8Array = Buffer.alloc(0)
  let total = 0
  for (let i = 1; total < keylen; i++) {
    const input = Buffer.concat([prev, infoBuf, Buffer.from([i])])
    prev = hmac(prk, input)
    blocks.push(prev)
    total += prev.length
  }
  const okm = Buffer.concat(blocks).subarray(0, keylen)
  return okm.buffer.slice(okm.byteOffset, okm.byteOffset + okm.byteLength) as ArrayBuffer
}

/** randomUUID v4 */
export function randomUUID(): string {
  const b = randomBytes(16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Buffer.from(b).toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const cryptoShim = {
  ...c,
  randomInt,
  timingSafeEqual,
  hkdfSync,
  randomUUID,
  webcrypto: typeof globalThis !== 'undefined' ? (globalThis as any).crypto : undefined,
}

export default cryptoShim
