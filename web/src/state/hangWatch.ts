// Main-thread hang diagnostics. Remembers what the app was doing right before
// a long block and attributes long frames to the scripts that caused them, so
// a page that froze on a user's machine can still explain itself afterwards
// (everything is kept in localStorage; nothing leaves the browser).

import { APP_VERSION } from './version'

const HANGS_KEY = 'webws:hangs'
const CRUMB_KEY = 'webws:crumbs'
const ALIVE_KEY = 'webws:alive'
const EXIT_KEY = 'webws:cleanExit'

/** Main-thread block (ms) worth recording. */
const HANG_MS = 1000
/** Long animation frame (ms) worth attributing to a script. */
const SCRIPT_MS = 500
const MAX_HANGS = 12
const MAX_CRUMBS = 40

export interface HangScript {
  url: string
  fn: string
  pos: number
  ms: number
  layout: number
}

export interface HangRecord {
  /** `block`: timer gap; `script`: attributed long frame; `killed`: previous session never reached a clean exit. */
  kind: 'block' | 'script' | 'killed'
  at: string
  ms: number
  scripts?: HangScript[]
  tail?: string[]
  idbWrites?: number
}

let started = false
let crumbs: string[] = []
let lastTick = 0
let idbWrites = 0
let lastScriptEnd = 0

function readJSON<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function writeJSON(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // quota / private mode: diagnostics are best effort
  }
}

function getHangs(): HangRecord[] {
  const list = readJSON<HangRecord[]>(HANGS_KEY)
  return Array.isArray(list) ? list : []
}

function saveHangs(list: HangRecord[]) {
  writeJSON(HANGS_KEY, list.slice(-MAX_HANGS))
}

function shortUrl(url: string): string {
  const name = String(url || '').split('/').pop() || ''
  return name.split('?')[0].slice(0, 60)
}

function flushCrumbs() {
  writeJSON(CRUMB_KEY, crumbs)
}

/** Note what the app is about to do; the last few notes travel with every hang record. */
export function markHang(label: string) {
  if (!started) return
  crumbs.push(label)
  if (crumbs.length > MAX_CRUMBS) crumbs.splice(0, crumbs.length - MAX_CRUMBS)
  // Persist at once: a block that starts right after this note would never let
  // a timer flush it.
  flushCrumbs()
}

export function getHangRecords(): HangRecord[] {
  return getHangs()
}

/** Everything the diagnostics know, for copying out of the page. */
export function getHangDiagnostics(): string {
  return JSON.stringify(
    {
      app: APP_VERSION,
      ua: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      time: new Date().toISOString(),
      cores: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined,
      hangs: getHangs(),
    },
    null,
    2,
  )
}

export function clearHangs() {
  try {
    localStorage.removeItem(HANGS_KEY)
  } catch {
    // ignore
  }
}

function onTick() {
  const now = performance.now()
  const gap = now - lastTick
  lastTick = now
  // Hidden pages get their timers throttled to once a minute; that is not a hang.
  if (gap >= HANG_MS && !document.hidden) {
    const list = getHangs()
    const last = list[list.length - 1]
    // A long frame reported for this very block already carries the script
    // attribution; just keep the breadcrumbs with it.
    const sameBlock = last && last.kind === 'script' && Math.abs(lastScriptEnd - now) < 1500
    if (sameBlock) {
      if (!last.tail) last.tail = crumbs.slice(-MAX_CRUMBS)
      last.idbWrites = idbWrites
      saveHangs(list)
    } else {
      list.push({ kind: 'block', at: new Date(Date.now() - gap).toISOString(), ms: Math.round(gap), tail: crumbs.slice(-MAX_CRUMBS), idbWrites: idbWrites })
      saveHangs(list)
    }
  }
  writeJSON(ALIVE_KEY, Date.now())
}

function watchLongFrames() {
  try {
    const PO = (window as any).PerformanceObserver
    if (!PO || !PO.supportedEntryTypes?.includes?.('long-animation-frame')) return
    const observer = new PO((list: any) => {
      for (const e of list.getEntries() || []) {
        if (!e || e.duration < SCRIPT_MS) continue
        const scripts: HangScript[] = (e.scripts || [])
          .slice(0, 5)
          .map((s: any) => ({
            url: shortUrl(s.sourceURL),
            fn: s.sourceFunctionName || s.invoker || '',
            pos: s.sourceCharPosition,
            ms: Math.round(s.duration || 0),
            layout: Math.round(s.forcedStyleAndLayoutDuration || 0),
          }))
        lastScriptEnd = performance.now()
        const list = getHangs()
        const startedAt = Date.now() - e.duration
        const last = list[list.length - 1]
        const rec: HangRecord = { kind: 'script', at: new Date(startedAt).toISOString(), ms: Math.round(e.duration), scripts, tail: crumbs.slice(-MAX_CRUMBS), idbWrites: idbWrites }
        // The timer gap for the same block may have been noted first; the
        // attributed record replaces it.
        if (last && last.kind === 'block' && Math.abs(Date.parse(last.at) - startedAt) < 1500) list[list.length - 1] = rec
        else list.push(rec)
        saveHangs(list)
      }
    })
    observer.observe({ entryTypes: ['long-animation-frame'] })
  } catch {
    // unsupported browser
  }
}

function countIdbWrites() {
  try {
    const proto = IDBDatabase.prototype as any
    const orig = proto.transaction
    if (orig.__webwsCount) return
    const counted = function (this: IDBDatabase, storeNames: any, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (mode === 'readwrite') idbWrites++
      return orig.call(this, storeNames, mode, options)
    }
    counted.__webwsCount = true
    proto.transaction = counted
  } catch {
    // ignore
  }
}

/** Start watching; call once at boot, before accounts connect. */
export function startHangWatch() {
  if (started || typeof window === 'undefined' || typeof localStorage === 'undefined') return
  started = true
  let alive = 0
  let cleanExit = false
  try {
    alive = Number(localStorage.getItem(ALIVE_KEY) || 0)
    cleanExit = localStorage.getItem(EXIT_KEY) === '1'
    localStorage.removeItem(EXIT_KEY)
  } catch {
    // ignore
  }
  // A previous session that never reached a clean exit froze or was killed:
  // keep what it was doing at the time.
  const prevCrumbs = readJSON<string[]>(CRUMB_KEY)
  if (alive && !cleanExit && Array.isArray(prevCrumbs) && prevCrumbs.length) {
    const list = getHangs()
    list.push({ kind: 'killed', at: new Date(alive).toISOString(), ms: 0, tail: prevCrumbs.slice(-MAX_CRUMBS) })
    saveHangs(list)
  }
  crumbs = []
  lastTick = performance.now()
  countIdbWrites()
  watchLongFrames()
  setInterval(onTick, 250)
  window.addEventListener('pagehide', () => {
    flushCrumbs()
    try {
      localStorage.setItem(EXIT_KEY, '1')
    } catch {
      // ignore
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushCrumbs()
  })
}
