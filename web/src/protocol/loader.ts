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

/**
 * Imported APP-registered sessions are the account's primary device (device id
 * 0). WhatsApp only accepts those over the web socket with a mobile client
 * payload (`platform: ANDROID`, `passive: false`, `pull: false`,
 * `lidDbMigrated: true`), while Baileys hardcodes WhatsApp-Web login fields in
 * `generateLoginNode`. Patch `ClientPayload.fromObject` once so primary-device
 * login nodes carry the right fields; companion devices (device id > 0) and
 * fresh pairings are left untouched.
 */
function patchPrimaryLoginPayload(mod: any) {
  const proto = mod?.proto
  if (!proto?.ClientPayload?.fromObject || proto.__webwsPrimaryPatch) return
  const original = proto.ClientPayload.fromObject
  proto.ClientPayload.fromObject = function (payload: any, options?: any) {
    const device = payload?.device
    const isPrimaryLogin =
      payload &&
      payload.username !== undefined &&
      payload.username !== null &&
      !payload.devicePairingData &&
      (device === 0 || device === undefined || device === null)
    if (isPrimaryLogin) {
      payload.passive = false
      payload.pull = false
      payload.shortConnect = true
      payload.oc = true
      payload.lidDbMigrated = true
      payload.connectType = 1 // WIFI_UNKNOWN
      payload.connectReason = 1 // USER_ACTIVATED
      payload.dnsSource = { dnsMethod: 0, appCached: false } // SYSTEM
      payload.yearClass = 2015
      payload.memClass = 256
      payload.lc = 0
      payload.trafficAnonymization = 0
      payload.paaLink = false
      payload.connectAttemptCount = 0
      payload.connectionSequenceInfo = 133
      if (payload.sessionId === undefined || payload.sessionId === null) {
        payload.sessionId = Math.floor(Math.random() * 2147483647)
      }
      const ua = payload.userAgent
      if (ua) {
        if (ua.platform !== 0 && ua.platform !== 'ANDROID') {
          ua.platform = 0 // ANDROID
        }
        ua.deviceType = 0 // PHONE
        ua.osVersion = ua.osVersion && ua.osVersion !== '0.1' ? ua.osVersion : '15'
        ua.device = ua.device && ua.device !== 'Desktop' ? ua.device : 'Pixel 6'
        ua.manufacturer = ua.manufacturer || 'Google'
        ua.osBuildNumber = ua.osBuildNumber && ua.osBuildNumber !== '0.1' ? ua.osBuildNumber : 'SP1A.210812.015'
        ua.deviceBoard = ua.deviceBoard || 'oriole'
      }
      if (!payload.pushName) payload.pushName = 'WebWS'
    }
    return original.call(this, payload, options)
  }
  proto.__webwsPrimaryPatch = true
}

export function loadBaileys(): Promise<BaileysModule> {
  if (!baileysPromise) {
    baileysPromise = (async () => {
      const g = globalThis as any
      const [simd, nosimd] = await Promise.all([fetchBytes(simdUrl, 'simd.wasm'), fetchBytes(nosimdUrl, 'nosimd.wasm')])
      g.__WEBWS_WASM__ = { simd, nosimd }
      const mod = await import('@whiskeysockets/baileys')
      patchPrimaryLoginPayload(mod)
      return mod
    })().catch((err) => {
      baileysPromise = null
      throw err
    })
  }
  return baileysPromise
}
