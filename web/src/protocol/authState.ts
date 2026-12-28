// IndexedDB-backed Baileys auth state (credentials + Signal key store) for a
// single account. Each account's auth records live in its own database
// (`webws-acc-<id>`), so multiple accounts can be paired and connected
// independently in the same browser.

import type { IdbDatabase } from './idb'

type AnyBaileys = any

export interface BrowserAuthState {
  state: { creds: any; keys: any }
  saveCreds: () => Promise<void>
  clearAll: () => Promise<void>
  destroy: () => void
  /** Called with the app-state sync key ids the socket needed but that are not stored locally. */
  setAppStateKeyMissingListener?: (fn: (ids: string[]) => void) => void
}

export async function createBrowserAuthState(B: AnyBaileys, idb: IdbDatabase): Promise<BrowserAuthState> {
  const { initAuthCreds, BufferJSON, proto } = B

  const serialize = (value: any) => JSON.stringify(value, BufferJSON.replacer)
  const deserialize = (raw: string) => JSON.parse(raw, BufferJSON.reviver)

  // ---- load existing auth records ----
  const storedKeys = await idb.getAllKeys('auth')
  const storedValues = await idb.getAll<string>('auth')
  const memKeys = new Map<string, string>() // `${type}:${id}` -> serialized value
  let credsRaw: string | undefined

  for (let i = 0; i < storedKeys.length; i++) {
    const k = String(storedKeys[i])
    const v = storedValues[i]
    if (k === 'creds') credsRaw = v
    else if (k.startsWith('k:')) memKeys.set(k.slice(2), v)
  }

  let creds: any
  if (credsRaw) {
    try {
      creds = deserialize(credsRaw)
    } catch (err) {
      console.warn('[auth] failed to parse stored creds, starting fresh', err)
      creds = initAuthCreds()
    }
  } else {
    creds = initAuthCreds()
  }

  let queue: Array<[string, string]> = []
  let delQueue: string[] = []
  let flushTimer: any = null
  let chain: Promise<void> = Promise.resolve()

  const persistNow = async (puts: Array<[string, string]>, dels: string[]) => {
    const db = await idb.open()
    const tx = db.transaction('auth', 'readwrite')
    const os = tx.objectStore('auth')
    for (const [k, v] of puts) os.put(v, k)
    for (const k of dels) os.delete(k)
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  }

  const flushQueue = (): Promise<void> => {
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    if (queue.length || delQueue.length) {
      const puts = queue
      const dels = delQueue
      queue = []
      delQueue = []
      chain = chain.then(() => persistNow(puts, dels)).catch((err) => console.error('[auth] persist failed', err))
    }
    return chain
  }

  const schedulePersist = () => {
    if (flushTimer) return
    flushTimer = setTimeout(() => {
      flushTimer = null
      void flushQueue()
    }, 0)
  }

  let onAppStateKeyMissing: ((ids: string[]) => void) | null = null

  const keyStore = {
    get: async (type: string, ids: string[]) => {
      const data: Record<string, any> = {}
      const missing: string[] = []
      for (const id of ids) {
        const raw = memKeys.get(`${type}:${id}`)
        if (raw === undefined) {
          if (type === 'app-state-sync-key') missing.push(id)
          continue
        }
        try {
          let value = deserialize(raw)
          if (type === 'app-state-sync-key' && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value)
          }
          if (value !== null && value !== undefined) data[id] = value
          else if (type === 'app-state-sync-key') missing.push(id)
        } catch (err) {
          console.warn('[auth] bad key', `${type}:${id}`, err)
          if (type === 'app-state-sync-key') missing.push(id)
        }
      }
      if (missing.length) onAppStateKeyMissing?.(missing)
      return data
    },
    set: async (data: Record<string, Record<string, any>>) => {
      for (const type of Object.keys(data)) {
        const bucket = data[type]
        if (!bucket) continue
        for (const id of Object.keys(bucket)) {
          const value = bucket[id]
          const fullKey = `${type}:${id}`
          if (value !== null && value !== undefined && value !== false) {
            let raw: string
            try {
              raw = serialize(value)
            } catch (err) {
              console.warn('[auth] failed to serialize key', fullKey, err)
              continue
            }
            memKeys.set(fullKey, raw)
            queue.push([`k:${fullKey}`, raw])
          } else {
            memKeys.delete(fullKey)
            delQueue.push(`k:${fullKey}`)
          }
        }
      }
      schedulePersist()
    },
    clear: async () => {
      for (const k of memKeys.keys()) delQueue.push(`k:${k}`)
      memKeys.clear()
      schedulePersist()
    },
    list: async function* (type: string) {
      const prefix = `${type}:`
      for (const [fullKey, raw] of memKeys.entries()) {
        if (!fullKey.startsWith(prefix)) continue
        const id = fullKey.slice(prefix.length)
        try {
          let value = deserialize(raw)
          if (type === 'app-state-sync-key' && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value)
          }
          if (value !== null && value !== undefined) yield [id, value] as [string, any]
        } catch {
          // skip corrupt entry
        }
      }
    },
    listIds: async function* (type: string) {
      const prefix = `${type}:`
      for (const fullKey of memKeys.keys()) {
        if (fullKey.startsWith(prefix)) yield fullKey.slice(prefix.length)
      }
    },
  }

  const saveCreds = async () => {
    queue.push(['creds', serialize(creds)])
    await flushQueue()
  }

  const clearAll = async () => {
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    queue = []
    delQueue = []
    memKeys.clear()
    creds = initAuthCreds()
    await chain.catch(() => {})
    await idb.clear('auth')
  }

  const destroy = () => {
    void flushQueue()
  }

  return {
    state: { creds, keys: keyStore },
    saveCreds,
    clearAll,
    destroy,
    setAppStateKeyMissingListener: (fn: (ids: string[]) => void) => {
      onAppStateKeyMissing = fn
    },
  }
}
