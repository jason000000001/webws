// Loads the Baileys protocol library lazily in the browser.
// baileys-core compiles its WASM synchronously at import time via
// readFileSync(new URL('./wasm/*.wasm', import.meta.url)); our fs shim serves
// pre-fetched bytes from globalThis.__WEBWS_WASM__, so we fetch them first and
// only then dynamically import the library.

import simdUrl from '../../../node_modules/baileys-core/dist/wasm/simd.wasm?url'
import nosimdUrl from '../../../node_modules/baileys-core/dist/wasm/nosimd.wasm?url'

export type BaileysModule = typeof import('@whiskeysockets/baileys')

let baileysPromise: Promise<BaileysModule> | null = null

async function fetchBytes(url: string, label: string): Promise<ArrayBuffer> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to fetch ${label}: ${res.status} ${res.statusText}`)
  return res.arrayBuffer()
}

export function loadBaileys(): Promise<BaileysModule> {
  if (!baileysPromise) {
    baileysPromise = (async () => {
      const g = globalThis as any
      const [simd, nosimd] = await Promise.all([fetchBytes(simdUrl, 'simd.wasm'), fetchBytes(nosimdUrl, 'nosimd.wasm')])
      g.__WEBWS_WASM__ = { simd, nosimd }
      const mod = await import('@whiskeysockets/baileys')
      return mod
    })().catch((err) => {
      baileysPromise = null
      throw err
    })
  }
  return baileysPromise
}
