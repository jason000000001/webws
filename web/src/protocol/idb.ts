// IndexedDB helpers. Each WhatsApp account gets its own isolated database
// (`webws-acc-<id>`) holding auth keys, chats, messages, contacts, groups and
// cached media; a small registry database (`webws-registry`) lists accounts.

export const STORES = {
  kv: 'kv',
  auth: 'auth',
  chats: 'chats',
  messages: 'messages',
  contacts: 'contacts',
  groups: 'groups',
  media: 'media',
} as const

function accountSchema(db: IDBDatabase) {
  if (!db.objectStoreNames.contains(STORES.kv)) db.createObjectStore(STORES.kv)
  if (!db.objectStoreNames.contains(STORES.auth)) db.createObjectStore(STORES.auth)
  if (!db.objectStoreNames.contains(STORES.chats)) db.createObjectStore(STORES.chats, { keyPath: 'jid' })
  if (!db.objectStoreNames.contains(STORES.messages)) {
    const s = db.createObjectStore(STORES.messages, { keyPath: 'id' })
    s.createIndex('by_chat', 'chatJid', { unique: false })
    s.createIndex('by_msgid', 'msgId', { unique: false })
    s.createIndex('by_chat_ts', ['chatJid', 'ts'], { unique: false })
  }
  if (!db.objectStoreNames.contains(STORES.contacts)) db.createObjectStore(STORES.contacts, { keyPath: 'jid' })
  if (!db.objectStoreNames.contains(STORES.groups)) db.createObjectStore(STORES.groups, { keyPath: 'jid' })
  if (!db.objectStoreNames.contains(STORES.media)) db.createObjectStore(STORES.media)
}

function registrySchema(db: IDBDatabase) {
  if (!db.objectStoreNames.contains('accounts')) db.createObjectStore('accounts', { keyPath: 'id' })
  if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv')
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'))
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
  })
}

export class IdbDatabase {
  private conn: Promise<IDBDatabase> | null = null

  constructor(
    public readonly name: string,
    private readonly schema: (db: IDBDatabase) => void,
    private readonly version = 1,
  ) {}

  open(): Promise<IDBDatabase> {
    if (this.conn) return this.conn
    this.conn = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB is not available'))
        return
      }
      const req = indexedDB.open(this.name, this.version)
      req.onupgradeneeded = () => this.schema(req.result)
      req.onsuccess = () => {
        const db = req.result
        db.onversionchange = () => db.close()
        resolve(db)
      }
      req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'))
      req.onblocked = () => reject(new Error('IndexedDB open blocked'))
    })
    return this.conn
  }

  async get<T = any>(store: string, key: IDBValidKey): Promise<T | undefined> {
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    return reqToPromise(tx.objectStore(store).get(key)) as Promise<T | undefined>
  }

  async put(store: string, value: any, key?: IDBValidKey): Promise<void> {
    const db = await this.open()
    const tx = db.transaction(store, 'readwrite')
    const req = key === undefined ? tx.objectStore(store).put(value) : tx.objectStore(store).put(value, key)
    await reqToPromise(req)
    await txDone(tx)
  }

  async delete(store: string, key: IDBValidKey): Promise<void> {
    const db = await this.open()
    const tx = db.transaction(store, 'readwrite')
    tx.objectStore(store).delete(key)
    await txDone(tx)
  }

  async getAll<T = any>(store: string): Promise<T[]> {
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    return reqToPromise(tx.objectStore(store).getAll()) as Promise<T[]>
  }

  async getAllKeys(store: string): Promise<IDBValidKey[]> {
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    return reqToPromise(tx.objectStore(store).getAllKeys())
  }

  async count(store: string): Promise<number> {
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    return reqToPromise(tx.objectStore(store).count())
  }

  async getAllKeysByIndex(store: string, index: string, query: IDBValidKey | IDBKeyRange): Promise<IDBValidKey[]> {
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    return reqToPromise(tx.objectStore(store).index(index).getAllKeys(query))
  }

  async countByIndex(store: string, index: string, range?: IDBKeyRange | IDBValidKey): Promise<number> {
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    return reqToPromise(tx.objectStore(store).index(index).count(range))
  }

  /**
   * First `count` records of an index range in cursor direction (`prev` = newest
   * first for a timestamp index), skipping records for which `skip` returns true.
   * `exhausted` reports that the range ended before `count` records were read.
   */
  async readPage<T = any>(store: string, index: string, range: IDBKeyRange | IDBValidKey, dir: IDBCursorDirection, count: number, skip?: (value: T) => boolean): Promise<{ items: T[]; exhausted: boolean }> {
    const items: T[] = []
    if (count <= 0) return { items, exhausted: false }
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    let exhausted = false
    await new Promise<void>((resolve, reject) => {
      const req = tx.objectStore(store).index(index).openCursor(range, dir)
      req.onerror = () => reject(req.error || new Error('IndexedDB request failed'))
      req.onsuccess = () => {
        const cur = req.result
        if (!cur) {
          exhausted = true
          resolve()
          return
        }
        const value = cur.value as T
        if (!skip || !skip(value)) {
          items.push(value)
          if (items.length >= count) {
            resolve()
            return
          }
        }
        cur.continue()
      }
    })
    return { items, exhausted }
  }

  /** Cursor walk over an index range; return false from `cb` to stop early. */
  async scanIndex<T = any>(store: string, index: string, range: IDBKeyRange | IDBValidKey, dir: IDBCursorDirection, cb: (value: T) => boolean | void): Promise<void> {
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    await new Promise<void>((resolve, reject) => {
      const req = tx.objectStore(store).index(index).openCursor(range, dir)
      req.onerror = () => reject(req.error || new Error('IndexedDB request failed'))
      req.onsuccess = () => {
        const cur = req.result
        if (!cur || cb(cur.value as T) === false) {
          resolve()
          return
        }
        cur.continue()
      }
    })
  }

  /** Keys of `keys` that exist in `store` (one read-only transaction, values are not deserialized). */
  async existingKeys(store: string, keys: IDBValidKey[]): Promise<Set<string>> {
    const out = new Set<string>()
    if (!keys.length) return out
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    const os = tx.objectStore(store)
    await new Promise<void>((resolve, reject) => {
      let pending = keys.length
      for (const key of keys) {
        const req = os.getKey(key)
        req.onsuccess = () => {
          if (req.result !== undefined) out.add(String(key))
          if (--pending === 0) resolve()
        }
        req.onerror = () => reject(req.error || new Error('IndexedDB request failed'))
      }
    })
    return out
  }

  /** Records for `keys` that exist (one read-only transaction), keyed by String(key). */
  async getMany<T = any>(store: string, keys: IDBValidKey[]): Promise<Map<string, T>> {
    const out = new Map<string, T>()
    if (!keys.length) return out
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    const os = tx.objectStore(store)
    await new Promise<void>((resolve, reject) => {
      let pending = keys.length
      for (const key of keys) {
        const req = os.get(key)
        req.onsuccess = () => {
          if (req.result !== undefined) out.set(String(key), req.result as T)
          if (--pending === 0) resolve()
        }
        req.onerror = () => reject(req.error || new Error('IndexedDB request failed'))
      }
    })
    return out
  }

  async clear(store: string): Promise<void> {
    const db = await this.open()
    const tx = db.transaction(store, 'readwrite')
    tx.objectStore(store).clear()
    await txDone(tx)
  }

  async deleteMany(store: string, keys: IDBValidKey[]): Promise<void> {
    if (!keys.length) return
    const db = await this.open()
    const tx = db.transaction(store, 'readwrite')
    const os = tx.objectStore(store)
    for (const k of keys) os.delete(k)
    await txDone(tx)
  }

  async getByIndex<T = any>(store: string, index: string, query: IDBValidKey | IDBKeyRange): Promise<T[]> {
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    const idx = tx.objectStore(store).index(index)
    return reqToPromise(idx.getAll(query)) as Promise<T[]>
  }

  /** Up to `count` records for an indexed key (newest bucket entries first), without loading the whole bucket. */
  async getLatestByIndex<T = any>(store: string, index: string, query: IDBValidKey, count = 30): Promise<T[]> {
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    const out: T[] = []
    await new Promise<void>((resolve, reject) => {
      const req = tx.objectStore(store).index(index).openCursor(query, 'prev')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const cur = req.result
        if (!cur || out.length >= count) {
          resolve()
          return
        }
        out.push(cur.value as T)
        cur.continue()
      }
    })
    await txDone(tx)
    return out
  }

  async deleteByPrefix(store: string, prefix: string): Promise<void> {
    const db = await this.open()
    const tx = db.transaction(store, 'readwrite')
    const os = tx.objectStore(store)
    await new Promise<void>((resolve, reject) => {
      const req = os.openKeyCursor()
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const cur = req.result
        if (!cur) {
          resolve()
          return
        }
        if (typeof cur.key === 'string' && cur.key.startsWith(prefix)) os.delete(cur.key)
        cur.continue()
      }
    })
    await txDone(tx)
  }

  async scan<T = any>(store: string, cb: (value: T) => void, range?: IDBKeyRange): Promise<void> {
    const db = await this.open()
    const tx = db.transaction(store, 'readonly')
    await new Promise<void>((resolve, reject) => {
      const req = tx.objectStore(store).openCursor(range)
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const cur = req.result
        if (!cur) {
          resolve()
          return
        }
        cb(cur.value as T)
        cur.continue()
      }
    })
  }

  async bulkPut(store: string, values: any[], keyOf?: (v: any) => IDBValidKey): Promise<void> {
    if (!values.length) return
    const db = await this.open()
    const tx = db.transaction(store, 'readwrite')
    const os = tx.objectStore(store)
    for (const v of values) {
      if (keyOf) os.put(v, keyOf(v))
      else os.put(v)
    }
    await txDone(tx)
  }

  /** Close and delete the underlying database */
  async destroy(): Promise<void> {
    if (this.conn) {
      try {
        ;(await this.conn).close()
      } catch {
        // ignore
      }
      this.conn = null
    }
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(this.name)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    })
  }
}

const accountDbs = new Map<string, IdbDatabase>()
let registryDb: IdbDatabase | null = null

export function getAccountIdb(accountId: string): IdbDatabase {
  let d = accountDbs.get(accountId)
  if (!d) {
    d = new IdbDatabase(`webws-acc-${accountId}`, accountSchema, 1)
    accountDbs.set(accountId, d)
  }
  return d
}

export function forgetAccountIdb(accountId: string) {
  accountDbs.delete(accountId)
}

export function getRegistryIdb(): IdbDatabase {
  if (!registryDb) registryDb = new IdbDatabase('webws-registry', registrySchema, 1)
  return registryDb
}
