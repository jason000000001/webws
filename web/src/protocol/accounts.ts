// Multi-account manager: stores the account registry, runs one WaClient (and
// one isolated IndexedDB database) per WhatsApp account, and coordinates
// pairing, auto-connect, logout, removal and unread bookkeeping.

import { Buffer } from 'buffer'
import { WaClient, setActiveClient } from './client'
import { dropAccountDb, getAccountDb, setActiveAppDb } from './db'
import { STORES, forgetAccountIdb, getAccountIdb, getRegistryIdb } from './idb'
import { everyNth, yieldToMain } from './yield'
import { jidNormalize, jidUser } from './normalize'
import { parseAppSession, buildCredsFromAppSession } from './appSession'
import { loadBaileys } from './loader'
import { deleteBackendDevice, fetchBackendDevices, saveBackendDevice, type BackendDeviceRecord } from '../state/backend'
import { markHang } from '../state/hangWatch'
import type { ConnectionCloseInfo, ConnectionSnapshot, MeInfo, MessageDTO } from './types'

export interface ImportAccountResult {
  accountId: string
  existed: boolean
  phone?: string
  name?: string
  kind: 'backup' | 'app-session'
  warning?: string
}

export interface ImportAccountsOutcome {
  results: ImportAccountResult[]
  errors: Array<{ line: number; message: string }>
}

export interface AccountRecord {
  id: string
  name?: string
  phone?: string
  jid?: string
  lid?: string
  avatar?: string | null
  /** Local user-defined remark for this account/device (shown as "昵称（备注）"). */
  remark?: string
  /** Local custom account-group id assigned via the account list. */
  customGroupId?: string
  addedAt: number
  lastConnectedAt?: number
  loggedOut?: boolean
}

export interface AccountGroup {
  id: string
  name: string
  collapsed?: boolean
  createdAt: number
}

export interface AccountView extends AccountRecord {
  status: ConnectionSnapshot['status']
  error?: string | null
  closeInfo?: ConnectionCloseInfo | null
  syncing?: boolean
  unread: number
}

function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes)
  crypto.getRandomValues(arr)
  let s = ''
  for (const b of arr) s += b.toString(16).padStart(2, '0')
  return s
}

/** Compact a Baileys raw message for backend backup (drop duplicated thumbnails/quoted context). */
function stripRawForBackup(raw: any): any {
  if (!raw || typeof raw !== 'object') return undefined
  try {
    const clone = JSON.parse(JSON.stringify(raw))
    const message = clone?.message
    if (message && typeof message === 'object') {
      for (const key of Object.keys(message)) {
        const inner = message[key]
        if (inner && typeof inner === 'object') {
          delete inner.jpegThumbnail
          delete inner.contextInfo
        }
      }
    }
    return clone
  } catch {
    return undefined
  }
}

/** Convert JSON-serialized Buffers ({type:'Buffer',data:[...]}) back to Buffer instances recursively. */
function reviveRawBuffers<T = any>(value: T): T {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = reviveRawBuffers(value[i])
    return value
  }
  if (value && typeof value === 'object') {
    const obj = value as any
    if (obj.type === 'Buffer' && Array.isArray(obj.data)) {
      return Buffer.from(obj.data) as any
    }
    for (const k of Object.keys(obj)) obj[k] = reviveRawBuffers(obj[k])
  }
  return value
}

/** digits-only phone of a record ('' when unknown) */
function phoneDigitsOf(rec: Pick<AccountRecord, 'phone'>): string {
  return String(rec.phone || '').replace(/\D/g, '')
}

/** True when two records describe the same WhatsApp account (same phone / jid / lid). */
function sameAccountRecord(a: AccountRecord, b: AccountRecord): boolean {
  const pa = phoneDigitsOf(a)
  const pb = phoneDigitsOf(b)
  if (pa && pb) return pa === pb
  const ja = jidNormalize(a.jid || '')
  const jb = jidNormalize(b.jid || '')
  if (ja && jb) return ja === jb
  const la = jidNormalize(a.lid || '')
  const lb = jidNormalize(b.lid || '')
  if (la && lb) return la === lb
  return false
}

/**
 * Stable identity of the linked device inside a creds object (its noise and
 * identity public keys). Copies of one login share it; a second device linked
 * to the same phone (e.g. an extra QR pairing) has a different one.
 */
function deviceIdentityOf(creds: any): string {
  if (!creds) return ''
  // key bytes are stored as arrays or as JSON Buffers ({type:'Buffer', data: number[] | base64})
  const pub = (key: any): string => {
    const v = key?.public ?? key
    if (Array.isArray(v)) return v.join(',')
    if (v && typeof v === 'object' && v.data !== undefined) return pub(v.data)
    return typeof v === 'string' ? v : ''
  }
  const noise = pub(creds.noiseKey)
  const identity = pub(creds.signedIdentityKey)
  return noise || identity ? `${noise}|${identity}` : ''
}

/** Newest-first ordering of duplicate records: live over logged out, then most recently connected. */
function byRecencyDesc(a: AccountRecord, b: AccountRecord): number {
  if (!!a.loggedOut !== !!b.loggedOut) return a.loggedOut ? 1 : -1
  return (b.lastConnectedAt || 0) - (a.lastConnectedAt || 0)
}

class AccountManager {
  private records = new Map<string, AccountRecord>()
  private accountGroups: AccountGroup[] = []
  private clients = new Map<string, WaClient>()
  private snapshots = new Map<string, ConnectionSnapshot>()
  private changeListeners = new Set<() => void>()
  private notifyListeners = new Set<(ev: { accountId: string; message: MessageDTO }) => void>()
  private callListeners = new Set<(ev: { accountId: string; call: any }) => void>()
  private emitTimer: any = null
  private initialized = false
  private deviceSyncTimers = new Map<string, any>()
  private lastDeviceFingerprints = new Map<string, string>()
  private restoringDevices = false
  private restoredDevices = false
  private lastRestoreAttemptAt = 0
  private registryLoading: Promise<void> | null = null

  async init() {
    if (this.initialized) return
    this.initialized = true
    // Remove the legacy single-account database from earlier versions (best effort)
    try {
      indexedDB.deleteDatabase('webws')
    } catch {
      // ignore
    }
    await this.loadRegistry()
    markHang(`init records=${this.records.size}`)
    // Fold duplicate records (same login imported more than once) before
    // anything connects, so copies of one account never race for its session.
    await this.dedupeRecords()
    markHang(`deduped records=${this.records.size}`)
    this.scheduleEmit()
    // Auto-connect every stored account that still has a session
    for (const r of [...this.records.values()]) {
      if (!r.loggedOut) {
        void this.connectAccount(r.id).catch((err) => console.warn('[accounts] auto-connect failed', r.id, err))
      }
    }
    // Pull WhatsApp device sessions saved on the backend for this system USERID
    // (e.g. after signing in on another browser) and restore them automatically.
    void this.restoreFromBackend().catch((err) => console.warn('[accounts] restoreFromBackend failed', err))
  }

  /**
   * Load the account registry from IndexedDB exactly once. Everything that
   * matches records by phone/jid/lid (backend restore, imports) must await
   * this first: a restore that runs while the registry is still being read
   * sees no local records and imports the backend device a second time.
   */
  private loadRegistry(): Promise<void> {
    if (!this.registryLoading) {
      this.registryLoading = (async () => {
        try {
          const reg = getRegistryIdb()
          const list = await reg.getAll<AccountRecord>('accounts')
          for (const r of list) {
            if (!r?.id) continue
            // older versions stored `+phone` as a placeholder name — treat as unnamed
            if (r.name && r.phone && r.name === `+${r.phone}`) r.name = undefined
            if (!this.records.has(r.id)) this.records.set(r.id, r)
          }
          const storedGroups = await reg.get<AccountGroup[]>('kv', 'accountGroups')
          if (Array.isArray(storedGroups)) {
            this.accountGroups = storedGroups
              .filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string' && g.name.trim())
              .map((g) => ({ id: g.id, name: g.name.trim().slice(0, 40), collapsed: !!g.collapsed, createdAt: Number(g.createdAt) || Date.now() }))
          }
        } catch (err) {
          console.error('[accounts] failed to load registry', err)
        }
      })()
    }
    return this.registryLoading
  }

  /**
   * Collapse account records that are copies of the same WhatsApp login.
   * Earlier versions could re-import a backend device while the registry was
   * still loading, leaving several records (each with its own database) for
   * one number — all of which then connected at once and fought over the
   * session. Keeps the copy connected most recently (freshest credentials),
   * folds the other copies' messages/chats/contacts into it and deletes
   * them. Never touches the backend device entry or the WhatsApp session.
   * Returns the ids that were removed.
   */
  async dedupeRecords(): Promise<string[]> {
    await this.loadRegistry()
    const removed: string[] = []
    const all = [...this.records.values()]
    const handled = new Set<string>()
    for (const rec of all) {
      if (handled.has(rec.id)) continue
      const group = all.filter((r) => !handled.has(r.id) && (r.id === rec.id || sameAccountRecord(rec, r)))
      for (const r of group) handled.add(r.id)
      if (group.length < 2) continue
      try {
        removed.push(...(await this.collapseDuplicates(group)))
      } catch (err) {
        console.warn('[accounts] dedupe records failed', rec.phone || rec.jid || rec.id, err)
      }
    }
    if (removed.length) this.scheduleEmit()
    return removed
  }

  /** Merge the copies of one login in `group` into a single record; returns the ids removed. */
  private async collapseDuplicates(group: AccountRecord[]): Promise<string[]> {
    // Device identity + message count of every copy (unreadable copies have no identity).
    const info = await Promise.all(
      group.map(async (rec) => {
        let device = ''
        let messages = 0
        try {
          const idb = getAccountIdb(rec.id)
          const raw = await idb.get<string>('auth', 'creds')
          device = deviceIdentityOf(raw ? JSON.parse(raw) : null)
          messages = await idb.count(STORES.messages)
        } catch {
          device = ''
        }
        return { rec, device, messages }
      }),
    )
    const readable = info.filter((i) => i.device)
    if (!readable.length) return []
    // The reference copy carries the login's identity; copies of a different
    // device linked to the same number (extra QR pairing) are left alone.
    const reference = readable.slice().sort((a, b) => b.messages - a.messages || byRecencyDesc(a.rec, b.rec))[0]
    const copies = info.filter((i) => i.device === reference.device)
    if (copies.length < 2) return []
    copies.sort((a, b) => a.rec.loggedOut !== b.rec.loggedOut ? (a.rec.loggedOut ? 1 : -1) : b.messages - a.messages || byRecencyDesc(a.rec, b.rec))
    const keeper = copies[0]
    // Credentials move forward with the copy that was connected last.
    const freshest = copies.slice().sort((a, b) => byRecencyDesc(a.rec, b.rec))[0]
    const removed: string[] = []
    for (const dup of copies) {
      if (dup.rec.id === keeper.rec.id) continue
      try {
        await this.foldRecordInto(keeper.rec.id, dup.rec.id, dup.rec.id === freshest.rec.id)
        await this.deleteLocalRecord(dup.rec.id)
        removed.push(dup.rec.id)
      } catch (err) {
        console.warn('[accounts] fold duplicate record failed', dup.rec.id, err)
      }
    }
    if (!removed.length) return removed
    const merged: AccountRecord = { ...keeper.rec }
    for (const dup of copies) {
      const r = dup.rec
      if (r.id === keeper.rec.id) continue
      merged.remark = merged.remark || r.remark
      merged.customGroupId = merged.customGroupId || r.customGroupId
      merged.avatar = merged.avatar ?? r.avatar ?? null
      merged.phone = merged.phone || r.phone
      merged.jid = merged.jid || r.jid
      merged.lid = merged.lid || r.lid
      if ((!merged.name || (merged.phone && merged.name === `+${merged.phone}`)) && r.name && !(r.phone && r.name === `+${r.phone}`)) merged.name = r.name
      merged.lastConnectedAt = Math.max(merged.lastConnectedAt || 0, r.lastConnectedAt || 0) || undefined
    }
    await this.saveRecord(merged)
    return removed
  }

  /**
   * Copy what `fromId` holds into `toId` (messages/chats/contacts/groups the
   * keeper lacks); with `takeAuth` the source's signal credentials replace
   * the keeper's because that copy processed the latest traffic.
   */
  private async foldRecordInto(toId: string, fromId: string, takeAuth: boolean): Promise<void> {
    const from = getAccountIdb(fromId)
    const to = getAccountIdb(toId)
    if (takeAuth) {
      // freshest wins per key; entries only the keeper has (extra pre-keys,
      // sessions) simply stay
      const authKeys = await from.getAllKeys(STORES.auth)
      const authVals = await from.getAll<string>(STORES.auth)
      for (let i = 0; i < authKeys.length; i++) if (authKeys[i]) await to.put(STORES.auth, authVals[i], authKeys[i])
    }
    const keySet = async (store: string) => new Set((await to.getAllKeys(store)).map(String))
    for (const store of [STORES.contacts, STORES.groups]) {
      const have = await keySet(store)
      const missing = (await from.getAll<any>(store)).filter((row) => row && !have.has(String(row.jid)))
      if (missing.length) await to.bulkPut(store, missing)
    }
    const chatKeys = await keySet(STORES.chats)
    const chatRows = await from.getAll<any>(STORES.chats)
    const chatsToAdd: any[] = []
    for (const row of chatRows) {
      if (!row?.jid || chatKeys.has(String(row.jid))) continue
      chatsToAdd.push(row)
      chatKeys.add(String(row.jid))
    }
    if (chatsToAdd.length) await to.bulkPut(STORES.chats, chatsToAdd)
    // A copy that stayed connected longer knows the newer state of a chat.
    const ownChats = new Map((await to.getAll<any>(STORES.chats)).map((c) => [String(c.jid), c]))
    const newerChats = chatRows.filter((row) => {
      const own = ownChats.get(String(row?.jid))
      return own && row && (Number(row.lastMsgAt) || 0) > (Number(own.lastMsgAt) || 0)
    })
    for (const row of newerChats) if (ownChats.get(String(row.jid))?.customGroupId) row.customGroupId = ownChats.get(String(row.jid)).customGroupId
    if (newerChats.length) await to.bulkPut(STORES.chats, newerChats)
    const haveMsgs = await keySet(STORES.messages)
    let pending: Promise<void> = Promise.resolve()
    let batch: any[] = []
    await from.scan<any>(STORES.messages, (m) => {
      if (!m?.id || haveMsgs.has(String(m.id))) return
      haveMsgs.add(String(m.id))
      batch.push(m)
      if (batch.length >= 500) {
        const chunk = batch
        batch = []
        pending = pending.then(() => to.bulkPut(STORES.messages, chunk))
      }
    })
    if (batch.length) pending = pending.then(() => to.bulkPut(STORES.messages, batch))
    await pending
    if (!(await to.get(STORES.kv, 'me'))) {
      const me = await from.get(STORES.kv, 'me')
      if (me) await to.put(STORES.kv, me, 'me')
    }
  }

  /** Drop a record and its local database without logging out or touching the backend device. */
  private async deleteLocalRecord(accountId: string): Promise<void> {
    const c = this.clients.get(accountId)
    if (c) {
      try {
        c.dispose()
      } catch {
        // ignore
      }
      this.clients.delete(accountId)
      this.snapshots.delete(accountId)
    }
    const timer = this.deviceSyncTimers.get(accountId)
    if (timer) {
      clearTimeout(timer)
      this.deviceSyncTimers.delete(accountId)
    }
    this.lastDeviceFingerprints.delete(accountId)
    this.records.delete(accountId)
    try {
      await getRegistryIdb().delete('accounts', accountId)
    } catch {
      // ignore
    }
    dropAccountDb(accountId)
    try {
      await getAccountIdb(accountId).destroy()
    } catch {
      // ignore
    }
    forgetAccountIdb(accountId)
  }

  /** Subscribe to account list/status changes */
  onChange(fn: () => void): () => void {
    this.changeListeners.add(fn)
    return () => this.changeListeners.delete(fn)
  }

  /** Subscribe to incoming-message notifications from ALL accounts */
  onNotify(fn: (ev: { accountId: string; message: MessageDTO }) => void): () => void {
    this.notifyListeners.add(fn)
    return () => this.notifyListeners.delete(fn)
  }

  /** Subscribe to call events from ALL accounts */
  onCall(fn: (ev: { accountId: string; call: any }) => void): () => void {
    this.callListeners.add(fn)
    return () => this.callListeners.delete(fn)
  }

  private scheduleEmit() {
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      for (const fn of this.changeListeners) {
        try {
          fn()
        } catch (err) {
          console.error('[accounts] listener error', err)
        }
      }
    }, 60)
  }

  listRecords(): AccountRecord[] {
    return [...this.records.values()].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
  }

  listViews(): AccountView[] {
    const list: AccountView[] = []
    for (const rec of this.listRecords()) {
      const client = this.clients.get(rec.id)
      const snap = client?.getSnapshot() || this.snapshots.get(rec.id)
      let unread = 0
      try {
        unread = client?.db.totalUnread() || 0
      } catch {
        unread = 0
      }
      list.push({
        ...rec,
        status: snap?.status || (rec.loggedOut ? 'logged_out' : 'idle'),
        error: snap?.error || null,
        closeInfo: snap?.closeInfo || null,
        syncing: !!snap?.sync?.active,
        unread,
      })
    }
    return list
  }

  getSnapshot(accountId: string): ConnectionSnapshot | undefined {
    return this.clients.get(accountId)?.getSnapshot() || this.snapshots.get(accountId)
  }

  getClient(accountId: string): WaClient | null {
    return this.clients.get(accountId) || null
  }

  getRecord(accountId: string): AccountRecord | undefined {
    return this.records.get(accountId)
  }

  private async saveRecord(rec: AccountRecord) {
    this.records.set(rec.id, rec)
    try {
      await getRegistryIdb().put('accounts', rec)
    } catch (err) {
      console.error('[accounts] failed to save record', err)
    }
    this.scheduleEmit()
  }

  /** Set (or clear) the local remark for an account/device. */
  async setAccountRemark(accountId: string, remark: string): Promise<void> {
    const rec = this.records.get(accountId)
    if (!rec) return
    const clean = String(remark ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
    await this.saveRecord({ ...rec, remark: clean || undefined })
    void this.syncDeviceToBackend(accountId)
  }

  // ------------------------------------------------------------------ custom account groups
  listAccountGroups(): AccountGroup[] {
    return this.accountGroups.map((g) => ({ ...g }))
  }

  private async saveAccountGroups(groups: AccountGroup[]): Promise<void> {
    this.accountGroups = groups
    try {
      await getRegistryIdb().put('kv', groups, 'accountGroups')
    } catch (err) {
      console.error('[accounts] failed to save account groups', err)
    }
    this.scheduleEmit()
  }

  async createAccountGroup(name: string): Promise<AccountGroup> {
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40)
    if (!clean) throw new Error('分组名称不能为空')
    if (this.accountGroups.some((g) => g.name === clean)) throw new Error('同名分组已存在')
    const group: AccountGroup = {
      id: `ag_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: clean,
      collapsed: false,
      createdAt: Date.now(),
    }
    await this.saveAccountGroups([...this.accountGroups, group])
    return group
  }

  async renameAccountGroup(id: string, name: string): Promise<void> {
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40)
    if (!clean) throw new Error('分组名称不能为空')
    if (this.accountGroups.some((g) => g.id !== id && g.name === clean)) throw new Error('同名分组已存在')
    const next = this.accountGroups.map((g) => (g.id === id ? { ...g, name: clean } : g))
    await this.saveAccountGroups(next)
  }

  async setAccountGroupCollapsed(id: string, collapsed: boolean): Promise<void> {
    const next = this.accountGroups.map((g) => (g.id === id ? { ...g, collapsed } : g))
    await this.saveAccountGroups(next)
  }

  /** Delete a custom account group; member accounts fall back to "未分组". */
  async deleteAccountGroup(id: string): Promise<void> {
    await this.saveAccountGroups(this.accountGroups.filter((g) => g.id !== id))
    const changed = [...this.records.values()].filter((r) => r.customGroupId === id)
    for (const rec of changed) {
      await this.saveRecord({ ...rec, customGroupId: undefined })
    }
  }

  /** Move an account into a custom group (or remove it when groupId is null). */
  async setAccountCustomGroup(accountId: string, groupId: string | null): Promise<void> {
    const rec = this.records.get(accountId)
    if (!rec) return
    let gid: string | undefined
    if (groupId) {
      if (this.accountGroups.some((g) => g.id === groupId)) gid = groupId
    }
    if ((rec.customGroupId || undefined) === gid) return
    await this.saveRecord({ ...rec, customGroupId: gid })
  }

  private deviceKeyFor(rec: Pick<AccountRecord, 'phone' | 'jid' | 'lid' | 'id'>): string {
    const phone = String(rec.phone || '').replace(/\D/g, '')
    if (phone) return phone
    const jid = jidNormalize(rec.jid || '')
    if (jid) return jid
    const lid = jidNormalize(rec.lid || '')
    if (lid) return lid
    return rec.id || ''
  }

  private scheduleDeviceSync(accountId: string, delay = 1200) {
    const prev = this.deviceSyncTimers.get(accountId)
    if (prev) clearTimeout(prev)
    const timer = setTimeout(() => {
      this.deviceSyncTimers.delete(accountId)
      void this.syncDeviceToBackend(accountId)
    }, delay)
    this.deviceSyncTimers.set(accountId, timer)
  }

  /** Persist one account's device credentials + metadata to the backend (indexed by system USERID). */
  async syncDeviceToBackend(accountId: string, opts: { force?: boolean } = {}): Promise<void> {
    const rec = this.records.get(accountId)
    const client = this.clients.get(accountId)
    if (!rec || !client) return
    try {
      try {
        client.flushAuth()
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 120))
      const idb = getAccountIdb(accountId)
      const keys = await idb.getAllKeys('auth')
      const vals = await idb.getAll<string>('auth')
      const auth: Record<string, string> = {}
      for (let i = 0; i < keys.length; i++) {
        const k = String(keys[i])
        const v = vals[i]
        if (!k) continue
        if (typeof v === 'string') auth[k] = v
        else if (v !== undefined) auth[k] = JSON.stringify(v)
      }
      if (!auth['creds']) return
      const snapMe = client.getSnapshot().me || null
      const phone = String(rec.phone || snapMe?.phone || (rec.jid ? jidUser(rec.jid) : '') || '').replace(/\D/g, '')
      const jid = jidNormalize(rec.jid || snapMe?.jid || '')
      const lid = jidNormalize(rec.lid || snapMe?.lid || '')
      const deviceKey = phone || jid || lid || rec.id
      if (!deviceKey) return
      let chats: any[] = []
      try {
        chats = (client.db.allChats() || [])
          .filter((c: any) => c && c.jid && c.type !== 'status' && c.type !== 'broadcast')
          .map((c: any) => ({
            jid: c.jid,
            type: c.type,
            name: c.name,
            phone: c.phone,
            lastMsgAt: c.lastMsgAt,
            lastMsgText: c.lastMsgText,
            lastMsgFromMe: c.lastMsgFromMe,
            lastMsgType: c.lastMsgType,
            lastMsgSender: c.lastMsgSender,
            unread: c.unread,
            archived: c.archived,
            pinned: c.pinned,
            mutedUntil: c.mutedUntil,
            customGroupId: c.customGroupId,
            avatar: c.avatar,
            avatarFetchedAt: c.avatarFetchedAt,
          }))
      } catch {
        chats = []
      }
      let contacts: any[] = []
      try {
        contacts = (client.db.allContacts() || [])
          .filter((c: any) => c && c.jid)
          .map((c: any) => ({
            jid: c.jid,
            lid: c.lid,
            phone: c.phone,
            name: c.name,
            notify: c.notify,
            username: c.username,
            verifiedName: c.verifiedName,
            about: c.about,
            avatar: c.avatar,
            avatarFetchedAt: c.avatarFetchedAt,
          }))
      } catch {
        contacts = []
      }
      let groups: any[] = []
      try {
        groups = client.db.allGroups() || []
      } catch {
        groups = []
      }
      let messages: any[] = []
      try {
        const ordered = chats
          .filter((c: any) => (c.lastMsgAt || 0) > 0)
          .slice()
          .sort((a: any, b: any) => (b.lastMsgAt || 0) - (a.lastMsgAt || 0))
        let budget = 1200
        for (const chat of ordered) {
          if (budget <= 0) break
          try {
            const list = await client.db.loadRecentMessages(chat.jid, Math.min(50, budget))
            const slice = list || []
            for (const m of slice) {
              const { raw, pending, mediaLoading, mediaError, mediaUrl, ...rest } = m as any
              const backupRaw = raw ? stripRawForBackup(raw) : undefined
              messages.push(backupRaw ? { ...rest, raw: backupRaw } : rest)
            }
            budget -= slice.length
          } catch {
            // ignore one bad chat
          }
        }
      } catch {
        messages = []
      }
      const chatSig = `${chats.length}:${chats.reduce((sum: number, c: any) => sum + (Number(c.lastMsgAt) || 0), 0)}:${chats.reduce((sum: number, c: any) => sum + (Number(c.unread) || 0), 0)}`
      const rawCount = messages.reduce((sum: number, m: any) => sum + (m?.raw?.message ? 1 : 0), 0)
      const backupSig = `${contacts.length}:${groups.length}:${messages.length}:${rawCount}:${messages.reduce((sum: number, m: any) => sum + (Number(m.ts) || 0), 0)}`
      const fingerprint = [
        deviceKey,
        rec.name || '',
        rec.remark || '',
        typeof rec.avatar === 'string' ? rec.avatar : '',
        jid,
        lid,
        auth['creds'] || '',
        chatSig,
        backupSig,
      ].join('|')
      if (!opts.force && this.lastDeviceFingerprints.get(accountId) === fingerprint) return
      const payload: BackendDeviceRecord = {
        DeviceKey: deviceKey,
        Phone: phone,
        Jid: jid,
        Lid: lid,
        Name: rec.name || '',
        Remark: rec.remark || '',
        Avatar: typeof rec.avatar === 'string' ? rec.avatar : '',
        AddedAt: rec.addedAt || 0,
        LastConnectedAt: rec.lastConnectedAt || 0,
        LoggedOut: !!rec.loggedOut,
        Auth: auth,
        Me: snapMe,
        Chats: chats,
        Contacts: contacts,
        Groups: groups,
        Messages: messages,
      }
      await saveBackendDevice(payload)
      this.lastDeviceFingerprints.set(accountId, fingerprint)
    } catch (err) {
      console.warn('[accounts] sync device to backend failed', accountId, err)
    }
  }

  /** The local account record that a backend device record belongs to, if any. */
  private localRecordFor(dev: BackendDeviceRecord) {
    const phone = String(dev.Phone || '').replace(/\D/g, '')
    const jid = jidNormalize(dev.Jid || '')
    const lid = jidNormalize(dev.Lid || '')
    for (const r of this.records.values()) {
      if (dev.DeviceKey && this.deviceKeyFor(r) === dev.DeviceKey) return r
      if (phone && r.phone && String(r.phone).replace(/\D/g, '') === phone) return r
      if (jid && r.jid && jidNormalize(r.jid) === jid) return r
      if (lid && r.lid && jidNormalize(r.lid) === lid) return r
    }
    return undefined
  }

  /** Merge chats/contacts/groups/messages from the backend into an existing local account. */
  private async mergeBackendData(accountId: string, dev: BackendDeviceRecord): Promise<void> {
    try {
      const c = this.clients.get(accountId)
      if (!c) return
      try {
        await c.init()
      } catch {
        // ignore init error; db may still be usable
      }
      let merged = 0
      for (const raw of Array.isArray(dev.Contacts) ? dev.Contacts : []) {
        try {
          const jid = jidNormalize(raw?.jid || '')
          if (!jid) continue
          if (!c.db.getContact(jid)) await c.db.upsertContact({ ...raw, jid })
        } catch {
          // skip malformed contact
        }
      }
      for (const raw of Array.isArray(dev.Groups) ? dev.Groups : []) {
        try {
          const jid = jidNormalize(raw?.jid || '')
          if (!jid) continue
          if (c.db.getGroup(jid)) continue
          const participants = (raw?.participants || []).map((p: any) => ({
            id: jidNormalize(p?.jid || p?.id || ''),
            phoneNumber: p?.phone ? `${String(p.phone).replace(/\D/g, '')}@s.whatsapp.net` : p?.phoneNumber,
            lid: p?.lid,
            name: p?.name,
            notify: p?.notify,
            admin: p?.admin,
            username: p?.username,
          }))
          await c.db.upsertGroup({
            id: jid,
            subject: raw?.subject || '',
            desc: raw?.description,
            owner: raw?.owner,
            announce: raw?.announce,
            restrict: raw?.restrict,
            joinApprovalMode: raw?.joinApproval,
            memberAddMode: raw?.memberAddMode,
            ephemeralDuration: raw?.ephemeral,
            creation: raw?.createdAt,
            linkedParent: raw?.linkedParent,
            isCommunity: raw?.isCommunity,
            inviteCode: raw?.inviteCode,
            participants,
          })
        } catch {
          // skip malformed group
        }
      }
      for (const raw of Array.isArray(dev.Chats) ? dev.Chats : []) {
        try {
          const jid = jidNormalize(raw?.jid || '')
          if (!jid) continue
          const existing = c.db.getChat(jid)
          if (!existing) {
            await c.db.upsertChat(jid, {
              ...raw,
              jid,
              type: raw?.type || (jid.endsWith('@g.us') ? 'group' : 'dm'),
            })
            merged++
          } else {
            const patch: any = {}
            if (!existing.lastMsgAt && raw?.lastMsgAt) patch.lastMsgAt = raw.lastMsgAt
            if (!existing.lastMsgText && raw?.lastMsgText) patch.lastMsgText = raw.lastMsgText
            if (!existing.name && raw?.name) patch.name = raw.name
            if (Object.keys(patch).length) await c.db.updateChat(jid, patch)
          }
        } catch {
          // skip malformed chat
        }
      }
      if (Array.isArray(dev.Messages) && dev.Messages.length) {
        try {
          const idb = getAccountIdb(accountId)
          // Existence is checked by key only (no deserialization of the local
          // store); just the media messages that might need their raw payload
          // repaired are read, and the payloads are revived in slices so the
          // event loop keeps handling input between them.
          const valid = dev.Messages.filter((m: any) => m && m.id && m.chatJid && m.msgId)
          const existing = await idb.existingKeys('messages', valid.map((m: any) => String(m.id)))
          const mediaWithRaw = valid.filter((m: any) => m.content?.media && m.raw?.message).map((m: any) => String(m.id))
          const existingMedia = new Map<string, any>()
          for (let i = 0; i < mediaWithRaw.length; i += 40) {
            // each record carries its raw payload; read them in small slices
            if (i > 0) await yieldToMain()
            for (const [k, v] of await idb.getMany<any>('messages', mediaWithRaw.slice(i, i + 40))) existingMedia.set(k, v)
          }
          const toIngest: any[] = []
          for (let i = 0; i < valid.length; i++) {
            if (everyNth(i, 100)) await yieldToMain()
            const rawMsg = valid[i]
            if (existing.has(String(rawMsg.id))) {
              const cur = existingMedia.get(String(rawMsg.id))
              if (cur && !cur.raw?.message && rawMsg.raw?.message) {
                // Repair media messages restored previously without downloadable raw payload.
                toIngest.push({ ...cur, raw: reviveRawBuffers(JSON.parse(JSON.stringify(rawMsg.raw))) })
              }
              continue
            }
            toIngest.push(reviveRawBuffers(JSON.parse(JSON.stringify(rawMsg))))
          }
          if (toIngest.length) {
            await c.db.bulkIngest(toIngest)
            merged += toIngest.length
          }
        } catch (err) {
          console.warn('[accounts] merge backend messages failed', accountId, err)
        }
      }
      if (merged > 0) {
        const syncedAt = await c.db.getMeta<number>('waFullSyncAt').catch(() => undefined)
        if (!syncedAt) void c.triggerFullWhatsAppSync().catch(() => {})
        this.scheduleEmit()
      }
    } catch (err) {
      console.warn('[accounts] merge backend data failed', accountId, err)
    }
  }

  /**
   * Load device records stored on the backend for the currently logged-in
   * system USERID and import any account that is not yet present locally.
   */
  async restoreFromBackend(force = false): Promise<void> {
    // The registry must be in memory before backend devices are matched against
    // local records; the guards run after the await so concurrent callers
    // (login, tab focus, boot) cannot both pass them and import twice.
    await this.loadRegistry()
    if (this.restoringDevices || (this.restoredDevices && !force)) return
    if (force && this.restoredDevices && Date.now() - this.lastRestoreAttemptAt < 30000) return
    this.lastRestoreAttemptAt = Date.now()
    this.restoringDevices = true
    try {
      // The message backups are the bulk of this response and are only needed
      // when a device has to be imported; leave them out otherwise.
      let list = await fetchBackendDevices({ includeMessages: false })
      if (list.some((dev) => !this.localRecordFor(dev))) list = await fetchBackendDevices()
      if (!list.length) {
        this.restoredDevices = true
        return
      }
      markHang(`restore devices=${list.length} local=${this.records.size}`)
      for (const dev of list) {
        try {
          if (dev.LoggedOut) continue
          if (!dev.Auth || !dev.Auth['creds']) continue
          const phone = String(dev.Phone || '').replace(/\D/g, '')
          const jid = jidNormalize(dev.Jid || '')
          const lid = jidNormalize(dev.Lid || '')
          const local = this.localRecordFor(dev)
          if (local) {
            if (Array.isArray(dev.Chats) && dev.Chats.length) await this.mergeBackendData(local.id, dev)
            continue
          }
          const payload = {
            format: 'webws-account-backup',
            version: 1,
            exportedAt: new Date().toISOString(),
            account: {
              name: dev.Name || undefined,
              remark: dev.Remark || undefined,
              phone: phone || undefined,
              jid: jid || undefined,
              lid: lid || undefined,
              avatar: dev.Avatar || undefined,
              addedAt: dev.AddedAt || Date.now(),
              lastConnectedAt: dev.LastConnectedAt || undefined,
            },
            me: dev.Me || undefined,
            auth: dev.Auth,
            contacts: Array.isArray(dev.Contacts) ? dev.Contacts : [],
            groups: Array.isArray(dev.Groups) ? dev.Groups : [],
            chats: Array.isArray(dev.Chats) ? dev.Chats : [],
            messages: Array.isArray(dev.Messages) ? dev.Messages.map((m: any) => reviveRawBuffers(m)) : [],
            waSyncOnce: true,
          }
          markHang(`import ${phone || jid || dev.DeviceKey}`)
          await this.importBackupAccount(JSON.stringify(payload))
        } catch (err) {
          console.warn('[accounts] restore backend device failed', dev.DeviceKey, err)
        }
      }
      markHang('restore done')
      this.restoredDevices = true
    } catch (err) {
      console.warn('[accounts] restoreFromBackend failed', err)
    } finally {
      this.restoringDevices = false
    }
  }

  private ensureClient(accountId: string): WaClient {
    let c = this.clients.get(accountId)
    if (c) return c
    const appDb = getAccountDb(accountId)
    c = new WaClient(accountId, appDb)
    this.clients.set(accountId, c)
    this.wireClient(accountId, c)
    return c
  }

  private wireClient(accountId: string, client: WaClient) {
    let prevStatus = client.getSnapshot().status
    client.on('state', (snap) => {
      this.snapshots.set(accountId, snap)
      const rec = this.records.get(accountId)
      const becameConnected = snap.status === 'connected' && !!snap.me && prevStatus !== 'connected'
      prevStatus = snap.status
      if (snap.status === 'connected' && snap.me) {
        const base: AccountRecord = rec ? { ...rec } : { id: accountId, addedAt: Date.now() }
        const me: MeInfo = snap.me
        const realName = me.name && me.name !== '~' ? me.name : undefined
        const phone = me.phone || base.phone
        const phonePlaceholder = phone ? `+${phone}` : undefined
        const prevReal = base.name && base.name !== phonePlaceholder ? base.name : undefined
        base.name = realName || prevReal
        base.phone = phone || base.phone
        base.jid = me.jid
        base.lid = me.lid
        if (me.avatar !== undefined) base.avatar = me.avatar
        base.lastConnectedAt = Date.now()
        base.loggedOut = false
        void this.saveRecord(base).then(() => {
          // QR pairing, protocol import and reconnects all end up here; persist the
          // device credentials so other browsers can restore this WhatsApp login.
          if (becameConnected) this.scheduleDeviceSync(accountId, 400)
          else if (!snap.sync?.active) this.scheduleDeviceSync(accountId, 6000)
        })
      } else if (snap.status === 'logged_out' && rec && !rec.loggedOut) {
        void this.saveRecord({ ...rec, loggedOut: true })
      }
      this.scheduleEmit()
    })
    client.on('notify', (message) => {
      for (const h of this.notifyListeners) {
        try {
          h({ accountId, message })
        } catch {
          // ignore
        }
      }
    })
    client.on('call', (call) => {
      for (const h of this.callListeners) {
        try {
          h({ accountId, call })
        } catch {
          // ignore
        }
      }
    })
    client.db.on((ev) => {
      if (ev.type === 'chat' || ev.type === 'chat:delete' || ev.type === 'refresh' || ev.type === 'messages:clear' || ev.type === 'meta') {
        this.scheduleEmit()
      }
    })
  }

  /** Load auth state of an existing account and connect (idempotent) */
  async connectAccount(accountId: string) {
    markHang(`connect ${accountId.slice(-6)}`)
    const client = this.ensureClient(accountId)
    await client.init()
    this.scheduleEmit()
  }

  /**
   * Start a pairing session. With no accountId a brand-new account is created;
   * with accountId (reauth) an existing / logged-out account is re-linked.
   */
  async startPairing(opts: { accountId?: string } = {}): Promise<{ accountId: string; client: WaClient }> {
    const accountId = opts.accountId || `acc_${randomHex(8)}`
    const prev = this.clients.get(accountId)
    if (prev) {
      prev.dispose()
      this.clients.delete(accountId)
    }
    const client = this.ensureClient(accountId)
    await client.init()
    if (client.getSnapshot().status !== 'connected') {
      await client.connect()
    }
    this.scheduleEmit()
    return { accountId, client }
  }

  /** Abort a pairing attempt that hasn't completed; removes brand-new accounts */
  async cancelPairing(accountId: string, isNew: boolean) {
    const c = this.clients.get(accountId)
    if (c) {
      c.dispose()
      this.clients.delete(accountId)
      this.snapshots.delete(accountId)
    }
    if (isNew && !this.records.has(accountId)) {
      dropAccountDb(accountId)
      try {
        const idb = getAccountIdb(accountId)
        await idb.destroy()
      } catch {
        // ignore
      }
      forgetAccountIdb(accountId)
    }
    this.scheduleEmit()
  }

  /** Log out an account (unlinks device, clears its local chats) but keeps the record for re-pairing */
  async logoutAccount(accountId: string) {
    const prior = this.records.get(accountId)
    const deviceKey = prior ? this.deviceKeyFor(prior) : ''
    try {
      const client = this.clients.get(accountId) || this.ensureClient(accountId)
      await client.logout()
    } catch (err) {
      console.warn('[accounts] logout failed', err)
    }
    const rec = this.records.get(accountId)
    if (rec && !rec.loggedOut) await this.saveRecord({ ...rec, loggedOut: true })
    const timer = this.deviceSyncTimers.get(accountId)
    if (timer) {
      clearTimeout(timer)
      this.deviceSyncTimers.delete(accountId)
    }
    this.lastDeviceFingerprints.delete(accountId)
    if (deviceKey) void deleteBackendDevice(deviceKey).catch((err) => console.warn('[accounts] delete backend device failed', err))
    this.scheduleEmit()
  }

  /** Log out and delete the account and its local database */
  async removeAccount(accountId: string) {
    const prior = this.records.get(accountId)
    const deviceKey = prior ? this.deviceKeyFor(prior) : ''
    const syncTimer = this.deviceSyncTimers.get(accountId)
    if (syncTimer) {
      clearTimeout(syncTimer)
      this.deviceSyncTimers.delete(accountId)
    }
    this.lastDeviceFingerprints.delete(accountId)
    const c = this.clients.get(accountId)
    try {
      if (c) await c.logout()
    } catch {
      // ignore
    }
    try {
      c?.dispose()
    } catch {
      // ignore
    }
    this.clients.delete(accountId)
    this.snapshots.delete(accountId)
    this.records.delete(accountId)
    try {
      await getRegistryIdb().delete('accounts', accountId)
    } catch {
      // ignore
    }
    dropAccountDb(accountId)
    try {
      const idb = getAccountIdb(accountId)
      await idb.destroy()
    } catch {
      // ignore
    }
    forgetAccountIdb(accountId)
    if (deviceKey) void deleteBackendDevice(deviceKey).catch((err) => console.warn('[accounts] delete backend device failed', err))
    this.scheduleEmit()
  }

  async reconnect(accountId: string) {
    const c = this.clients.get(accountId)
    if (!c) {
      await this.connectAccount(accountId)
      return
    }
    await c.restart()
  }

  // ------------------------------------------------------------------ import / export
  /**
   * Export one account (credentials, keys, profile + contacts/groups/chat-list
   * metadata — NO messages) as a JSON payload formatted as plain text, to be
   * saved as `<phone>.txt` and re-imported on another browser to restore login.
   */
  async exportAccount(accountId: string): Promise<{ filename: string; text: string }> {
    const rec = this.records.get(accountId)
    if (!rec) throw new Error('账号不存在')
    const client = this.clients.get(accountId)
    try {
      client?.flushAuth()
    } catch {
      // ignore
    }
    // allow queued auth writes to hit IndexedDB
    await new Promise((r) => setTimeout(r, 150))
    const idb = getAccountIdb(accountId)
    const keys = await idb.getAllKeys('auth')
    const vals = await idb.getAll<string>('auth')
    const auth: Record<string, string> = {}
    for (let i = 0; i < keys.length; i++) {
      const k = String(keys[i])
      const v = vals[i]
      if (typeof v === 'string') auth[k] = v
      else if (v !== undefined) auth[k] = JSON.stringify(v)
    }
    if (!auth['creds']) throw new Error('账号尚未登录或凭据尚未保存')
    let contacts: any[] = []
    let groups: any[] = []
    let chats: any[] = []
    if (client) {
      contacts = client.db.allContacts()
      groups = client.db.allGroups()
      chats = client.db.allChats()
    } else {
      try {
        const db = await idb.open()
        const dump = (store: string) =>
          new Promise<any[]>((resolve) => {
            try {
              const req = db.transaction(store, 'readonly').objectStore(store).getAll()
              req.onsuccess = () => resolve(req.result || [])
              req.onerror = () => resolve([])
            } catch {
              resolve([])
            }
          })
        contacts = await dump('contacts')
        groups = await dump('groups')
        chats = await dump('chats')
      } catch {
        // ignore
      }
    }
    const snapMe = client?.getSnapshot().me || null
    const phone = String(rec.phone || (rec.jid ? jidUser(rec.jid) : '') || '').replace(/\D/g, '')
    const payload = {
      format: 'webws-account-backup',
      version: 1,
      exportedAt: new Date().toISOString(),
      account: {
        name: rec.name || undefined,
        remark: rec.remark || undefined,
        phone: phone || undefined,
        jid: rec.jid || snapMe?.jid,
        lid: rec.lid || snapMe?.lid,
        avatar: rec.avatar ?? snapMe?.avatar ?? undefined,
        addedAt: rec.addedAt || Date.now(),
        lastConnectedAt: rec.lastConnectedAt,
      },
      me: snapMe || undefined,
      auth,
      contacts: (contacts || []).filter((c) => c && c.jid),
      groups: (groups || []).filter((g) => g && g.jid),
      chats: (chats || [])
        .filter((c) => c && c.jid && c.type !== 'status' && c.type !== 'broadcast')
        .map((c) => ({ ...c, pinnedMessage: c.pinnedMessage || undefined })),
    }
    const filename = `${phone || rec.name?.replace(/[\\/:*?"<>|]/g, '_') || 'account'}.txt`
    return { filename, text: JSON.stringify(payload, null, 2) }
  }

  /**
   * Import an exported account .txt payload, restore its credentials/metadata
   * into IndexedDB and reconnect automatically.
   */
  private async importBackupAccount(rawText: string): Promise<ImportAccountResult> {
    let data: any
    try {
      data = JSON.parse(String(rawText || '').replace(/^\uFEFF/, ''))
    } catch {
      throw new Error('文件格式错误：不是有效的账号导出文件')
    }
    if (!data || data.format !== 'webws-account-backup' || !data.auth || typeof data.auth !== 'object') {
      throw new Error('文件格式错误：缺少账号数据')
    }
    const authMap: Record<string, string> = {}
    for (const [k, v] of Object.entries(data.auth)) {
      if (typeof v === 'string') authMap[k] = v
      else if (v !== undefined && v !== null) authMap[k] = JSON.stringify(v)
    }
    if (!authMap['creds']) throw new Error('导出文件缺少登录凭据（creds）')
    let creds: any = null
    try {
      creds = JSON.parse(authMap['creds'])
    } catch {
      creds = null
    }
    const accMeta = data.account || {}
    const meMeta = data.me || {}
    const jid = jidNormalize(accMeta.jid || meMeta.jid || creds?.me?.id || '')
    const lid = jidNormalize(accMeta.lid || meMeta.lid || creds?.me?.lid || '') || undefined
    const phone = String(accMeta.phone || meMeta.phone || (jid ? jidUser(jid) : '') || '').replace(/\D/g, '')

    // Reuse existing account record when importing the same number again
    let existing: AccountRecord | undefined
    for (const r of this.records.values()) {
      if (jid && r.jid && jidNormalize(r.jid) === jid) {
        existing = r
        break
      }
      if (lid && r.lid && jidNormalize(r.lid) === lid) {
        existing = r
        break
      }
      if (phone && r.phone && String(r.phone).replace(/\D/g, '') === phone) {
        existing = r
        break
      }
    }
    const accountId = existing?.id || `acc_${randomHex(8)}`

    // Stop any running client for this account and drop cached DB objects
    const prev = this.clients.get(accountId)
    if (prev) {
      try {
        prev.dispose()
      } catch {
        // ignore
      }
      this.clients.delete(accountId)
      this.snapshots.delete(accountId)
    }
    dropAccountDb(accountId)
    forgetAccountIdb(accountId)

    const idb = getAccountIdb(accountId)
    const db = await idb.open()

    // Restore auth store (credentials + signal/app-state keys)
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction('auth', 'readwrite')
        const os = tx.objectStore('auth')
        os.clear()
        for (const [k, v] of Object.entries(authMap)) os.put(v, k)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error || new Error('写入认证数据失败'))
        tx.onabort = () => reject(tx.error || new Error('写入认证数据失败'))
      } catch (err) {
        reject(err)
      }
    })

    const overwriteStore = async (store: string, rows: any[]) => {
      if (!Array.isArray(rows) || !rows.length) return
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(store, 'readwrite')
          const os = tx.objectStore(store)
          os.clear()
          for (const row of rows) {
            try {
              os.put(row)
            } catch {
              // skip malformed row
            }
          }
          tx.oncomplete = () => resolve()
          tx.onerror = () => resolve()
          tx.onabort = () => resolve()
        } catch {
          resolve()
        }
      })
    }
    await overwriteStore('contacts', data.contacts)
    await overwriteStore('groups', data.groups)
    await overwriteStore('chats', data.chats)
    await overwriteStore('messages', data.messages)
    if (data.waSyncOnce) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction('kv', 'readwrite')
          tx.objectStore('kv').put(true, 'waFullSyncPending')
          tx.oncomplete = () => resolve()
          tx.onerror = () => resolve()
          tx.onabort = () => resolve()
        } catch {
          resolve()
        }
      })
    }

    const rawName = creds?.me?.name && creds.me.name !== '~' ? creds.me.name : undefined
    const me: MeInfo = {
      jid: jid || jidNormalize(creds?.me?.id || ''),
      lid: lid || (creds?.me?.lid ? jidNormalize(creds.me.lid) : undefined),
      name: accMeta.name || meMeta.name || rawName,
      phone: phone || undefined,
      avatar: accMeta.avatar ?? meMeta.avatar ?? undefined,
      status: meMeta.status,
    }
    if (me.jid) {
      try {
        await new Promise<void>((resolve) => {
          try {
            const tx = db.transaction('kv', 'readwrite')
            tx.objectStore('kv').put(me, 'me')
            tx.oncomplete = () => resolve()
            tx.onerror = () => resolve()
            tx.onabort = () => resolve()
          } catch {
            resolve()
          }
        })
      } catch {
        // ignore
      }
    }

    const rec: AccountRecord = {
      ...(existing || {}),
      id: accountId,
      name: accMeta.name || existing?.name || me.name,
      remark: accMeta.remark || existing?.remark,
      phone: phone || existing?.phone,
      jid: me.jid || existing?.jid,
      lid: me.lid || existing?.lid,
      avatar: accMeta.avatar ?? me.avatar ?? existing?.avatar ?? null,
      addedAt: accMeta.addedAt || existing?.addedAt || Date.now(),
      lastConnectedAt: existing?.lastConnectedAt,
      loggedOut: false,
    }
    if (rec.name && rec.phone && rec.name === `+${rec.phone}`) rec.name = undefined
    await this.saveRecord(rec)

    // Reconnect with restored credentials (recovers login state without QR)
    try {
      await this.connectAccount(accountId)
    } catch (err) {
      console.warn('[accounts] imported account connect failed', err)
    }
    void this.syncDeviceToBackend(accountId, { force: true })
    this.scheduleEmit()
    return { accountId, existed: !!existing, phone: rec.phone, name: rec.name, kind: 'backup' as const }
  }

  /**
   * Import one APP-registered six/seven-segment session line: writes the
   * derived Baileys credentials as the account's auth state and connects.
   */
  private async importAppSessionLine(line: string, B: any): Promise<ImportAccountResult> {
    const parsed = parseAppSession(line, B)
    const creds = buildCredsFromAppSession(B, parsed)
    const phone = parsed.phone
    const jid = jidNormalize(`${phone}@s.whatsapp.net`)

    let existing: AccountRecord | undefined
    for (const r of this.records.values()) {
      if (phone && r.phone && String(r.phone).replace(/\D/g, '') === phone) {
        existing = r
        break
      }
      if (r.jid && jidNormalize(r.jid) === jid) {
        existing = r
        break
      }
    }
    const accountId = existing?.id || `acc_${randomHex(8)}`

    const prev = this.clients.get(accountId)
    if (prev) {
      try {
        prev.flushAuth?.()
      } catch {
        // ignore
      }
      try {
        prev.dispose()
      } catch {
        // ignore
      }
      this.clients.delete(accountId)
      this.snapshots.delete(accountId)
    }
    dropAccountDb(accountId)
    forgetAccountIdb(accountId)

    const idb = getAccountIdb(accountId)
    const db = await idb.open()
    const credsJson = JSON.stringify(creds, B.BufferJSON.replacer)
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction('auth', 'readwrite')
        const os = tx.objectStore('auth')
        os.clear()
        os.put(credsJson, 'creds')
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error || new Error('写入认证数据失败'))
        tx.onabort = () => reject(tx.error || new Error('写入认证数据失败'))
      } catch (err) {
        reject(err)
      }
    })

    const me: MeInfo = {
      jid,
      name: existing?.name,
      phone,
      avatar: existing?.avatar ?? undefined,
    }
    try {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction('kv', 'readwrite')
          tx.objectStore('kv').put(me, 'me')
          tx.oncomplete = () => resolve()
          tx.onerror = () => resolve()
          tx.onabort = () => resolve()
        } catch {
          resolve()
        }
      })
    } catch {
      // ignore
    }

    const rec: AccountRecord = {
      ...(existing || {}),
      id: accountId,
      name: existing?.name,
      phone,
      jid: existing?.jid || jid,
      lid: existing?.lid,
      avatar: existing?.avatar ?? null,
      addedAt: existing?.addedAt || Date.now(),
      lastConnectedAt: existing?.lastConnectedAt,
      loggedOut: false,
    }
    await this.saveRecord(rec)

    try {
      await this.connectAccount(accountId)
    } catch (err) {
      console.warn('[accounts] imported APP session connect failed', err)
    }
    // Protocol session accounts must be backed up to the server immediately.
    void this.syncDeviceToBackend(accountId, { force: true })
    this.scheduleEmit()
    return {
      accountId,
      existed: !!existing,
      phone,
      name: rec.name,
      kind: 'app-session',
      warning: parsed.identityFallback
        ? 'Identity 私钥段不完整或顺序异常，已按可用密钥重建 Identity 密钥对'
        : undefined,
    }
  }

  /**
   * Accept either a `webws-account-backup` JSON export, or plain text with one
   * APP six-segment session string per line (blank lines and `#` comments are
   * ignored). Returns per-account results plus per-line parse errors.
   */
  async importAccountsText(rawText: string): Promise<ImportAccountsOutcome> {
    // match against the loaded registry, never against a half-read one
    await this.loadRegistry()
    const text = String(rawText ?? '')
      .replace(/^\uFEFF/, '')
      .trim()
    if (!text) throw new Error('导入内容为空')
    if (text.startsWith('{')) {
      return { results: [await this.importBackupAccount(text)], errors: [] }
    }
    const lines = text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#'))
    if (!lines.length) throw new Error('未找到有效的账号或 session 数据')
    const B = await loadBaileys()
    const results: ImportAccountResult[] = []
    const errors: Array<{ line: number; message: string }> = []
    for (let i = 0; i < lines.length; i++) {
      try {
        results.push(await this.importAppSessionLine(lines[i], B))
      } catch (err: any) {
        errors.push({ line: i + 1, message: String(err?.message || err) })
      }
    }
    if (!results.length) {
      if (lines.length === 1) throw new Error(`第 ${errors[0].line} 行：${errors[0].message}`)
      throw new Error(`第 ${errors[0].line} 行：${errors[0].message}`)
    }
    return { results, errors }
  }

  /** Convenience single-account import (backup JSON or one session string). */
  async importAccount(rawText: string): Promise<ImportAccountResult> {
    const outcome = await this.importAccountsText(rawText)
    if (!outcome.results.length) throw new Error(outcome.errors[0]?.message || '导入失败')
    return outcome.results[0]
  }

  /** Recreate clients and connections for stored accounts (used after re-login in the same page). */
  resumeStored() {
    for (const r of [...this.records.values()]) {
      if (r.loggedOut) continue
      if (this.clients.has(r.id)) {
        try {
          this.clients.get(r.id)?.resume()
        } catch {
          // ignore
        }
        continue
      }
      void this.connectAccount(r.id).catch((err) => console.warn('[accounts] resume stored account failed', r.id, err))
    }
  }

  /** Skip reconnect backoff for every account that is currently waiting to reconnect. */
  resumeAll() {
    for (const c of this.clients.values()) {
      try {
        c.resume()
      } catch {
        // ignore
      }
    }
  }

  /**
   * Close all sockets and forget the in-memory clients (database records stay
   * intact). Used when another tab takes over the connection.
   */
  releaseAll() {
    for (const [id, c] of [...this.clients]) {
      try {
        c.dispose()
      } catch {
        // ignore
      }
      this.clients.delete(id)
      this.snapshots.delete(id)
    }
    this.deactivate()
    this.scheduleEmit()
  }

  /** Point the UI-wide `wa`/`db` proxies at this account */
  activate(accountId: string | null) {
    if (!accountId) {
      setActiveClient(null)
      setActiveAppDb(null)
      return
    }
    const c = this.clients.get(accountId)
    if (c) {
      setActiveClient(c)
      setActiveAppDb(c.db)
    } else {
      setActiveClient(null)
      setActiveAppDb(null)
    }
  }

  deactivate() {
    setActiveClient(null)
    setActiveAppDb(null)
  }
}

export const accounts = new AccountManager()
