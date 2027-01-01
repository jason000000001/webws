// Local application database for a single WhatsApp account: chats, messages,
// contacts, groups, status views. Each account has its own AppDatabase backed
// by an isolated IndexedDB database. The exported `db` proxy delegates to the
// account that is currently open in the UI.

import { STORES, getAccountIdb, type IdbDatabase } from './idb'
import { markHang } from '../state/hangWatch'
import { formatPhone, jidNormalize, jidPhoneLabel, jidPlaceholderLabel, jidToPhone, parseIncoming, previewText } from './normalize'
import type { ChatDTO, ChatGroupDTO, ChatType, ContactDTO, GroupDTO, MessageDTO, StatusGroup } from './types'

export type DbEvent =
  | { type: 'chat'; chat: ChatDTO }
  | { type: 'chat:delete'; jid: string }
  | { type: 'message'; message: MessageDTO }
  | { type: 'messages:bulk'; chatJid: string; messages: MessageDTO[] }
  | { type: 'messages:delete'; chatJid: string; msgIds: string[] }
  | { type: 'messages:clear'; chatJid: string }
  | { type: 'contact'; contact: ContactDTO }
  | { type: 'group'; group: GroupDTO }
  | { type: 'meta'; key: string; value: any }
  | { type: 'refresh' }

type Listener = (event: DbEvent) => void

export function chatTypeOf(jid: string): ChatType {
  if (jid === 'status@broadcast') return 'status'
  if (jid.endsWith('@g.us')) return 'group'
  if (jid.endsWith('@newsletter')) return 'newsletter'
  if (jid.endsWith('@broadcast')) return 'broadcast'
  return 'dm'
}

/** Chat-list preview text; revoked messages keep their original content with a deleted marker. */
function previewWithState(m: Pick<MessageDTO, 'text' | 'content' | 'revoked'> | undefined): string {
  if (!m) return ''
  const base = m.text || previewText(m.content) || ''
  if (m.revoked) return base ? `${base}（已删除）` : '此消息已删除'
  return base
}

/** Messages cached per chat on first load; older pages are read on demand. */
const CHAT_CACHE_MAX = 200
const CHAT_PAGE = 200

function byTime(a: MessageDTO, b: MessageDTO): number {
  return a.ts - b.ts || (a.msgId < b.msgId ? -1 : 1)
}

export class AppDatabase {
  chats = new Map<string, ChatDTO>()
  contacts = new Map<string, ContactDTO>()
  groups = new Map<string, GroupDTO>()
  private msgCache = new Map<string, MessageDTO[]>()
  /** For partially cached chats: whether storage holds messages before / after the cached part. */
  private chatRanges = new Map<string, { older: boolean; newer: boolean }>()
  /** Live messages that arrived for a chat while its cached part ended before the newest message. */
  private pendingNew = new Map<string, number>()
  private listeners = new Set<Listener>()
  private loaded = false
  private activeChat: string | null = null
  private statusViewed = new Set<string>()
  /** Own account identity; the "message yourself" chat is named after it. */
  private ownMe: { jid?: string; lid?: string; name?: string } | null = null

  constructor(
    public readonly accountId: string,
    public readonly idb: IdbDatabase,
  ) {}

  /** Record the signed-in account's own identity (kept in sync with the `me` meta key). */
  setOwnIdentity(me: { jid?: string; lid?: string; name?: string } | null | undefined) {
    this.ownMe = me && me.jid ? me : null
  }

  private isOwnJid(jid?: string | null): boolean {
    const me = this.ownMe
    if (!me || !jid) return false
    const n = jidNormalize(jid)
    return (!!me.jid && jidNormalize(me.jid) === n) || (!!me.lid && jidNormalize(me.lid) === n)
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  emit(event: DbEvent) {
    for (const fn of this.listeners) {
      try {
        fn(event)
      } catch (err) {
        console.error('[db] listener error', err)
      }
    }
  }

  async init() {
    if (this.loaded) return
    await this.idb.open()
    const [chats, contacts, groups, viewed] = await Promise.all([
      this.idb.getAll<ChatDTO>(STORES.chats),
      this.idb.getAll<ContactDTO>(STORES.contacts),
      this.idb.getAll<GroupDTO>(STORES.groups),
      this.idb.get<any>(STORES.kv, 'statusViewed'),
    ])
    for (const c of chats) this.chats.set(c.jid, c)
    for (const c of contacts) this.contacts.set(c.jid, c)
    for (const g of groups) this.groups.set(g.jid, g)
    if (Array.isArray(viewed)) this.statusViewed = new Set(viewed)
    this.loaded = true
    this.setOwnIdentity(await this.idb.get<any>(STORES.kv, 'me').catch(() => undefined))
    await this.migrateLidContacts()
    await this.mergeAllLidChats()
    await this.repairChatNames()
    await this.migrateStubSystemTexts()
  }

  /** Contact record for a peer JID, matching LID ↔ phone number aliases too. */
  resolveContact(jid?: string | null): ContactDTO | undefined {
    return this.getContact(jid) || this.findContactByLidOrPhone(jid)
  }

  /** Whether a chat currently shows a raw identifier/phone placeholder instead of a real name. */
  isPlaceholderChatName(chat: Pick<ChatDTO, 'jid' | 'name' | 'phone' | 'type'>): boolean {
    return isPlaceholderChatName(chat)
  }

  /** Resolve a participant JID/phone inside a chat to a display name (for stored group-event stubs). */
  private resolveStubName(chatJid: string, jid?: string, phone?: string): string {
    const group = chatJid.endsWith('@g.us') ? this.groups.get(chatJid) : undefined
    const norm = jidNormalize(jid || '')
    const candidates: string[] = []
    if (norm) candidates.push(norm)
    if (phone) {
      const pn = `${phone}@s.whatsapp.net`
      if (!candidates.includes(pn)) candidates.push(pn)
    }
    if (group) {
      const p = group.participants.find(
        (pt) => (pt.jid && candidates.includes(pt.jid)) || (pt.lid && candidates.includes(pt.lid)) || (phone && pt.phone === phone),
      )
      if (p) {
        const contact = this.getContact(p.jid) || (p.lid ? this.getContact(p.lid) : undefined)
        const name = p.name || p.notify || contact?.name || contact?.notify || contact?.username || contact?.verifiedName || ''
        if (name.trim()) return name.trim()
      }
    }
    for (const c of candidates) {
      const contact = this.getContact(c)
      const name = contact?.name || contact?.notify || contact?.username || contact?.verifiedName || ''
      if (name.trim()) return name.trim()
    }
    if (norm.endsWith('@lid')) {
      const c = this.findContactByLidOrPhone(norm)
      const name = c?.name || c?.notify || c?.username || c?.verifiedName || ''
      if (name.trim()) return name.trim()
    }
    return ''
  }

  /** Re-derive group-event/system stub text from the stored raw event (JSON participant params etc.). */
  private refreshStubSystemText(m: MessageDTO): string | null {
    if (m.content?.type !== 'system' || !m.raw?.messageStubType) return null
    try {
      const parsed = parseIncoming(m.raw, {
        resolveName: (jid, phone) => this.resolveStubName(m.chatJid, jid, phone),
      })
      if ((parsed.action === 'system' || parsed.action === 'message') && parsed.content?.systemText) {
        return parsed.content.systemText
      }
    } catch {
      // keep stored text
    }
    return null
  }

  /**
   * One-time migration: older builds stored group-event stubs with raw JSON
   * participant params (e.g. `+{"id"} added`). Recompute their localized text
   * and refresh chat previews so existing chats stop showing garbled previews.
   */
  private async migrateStubSystemTexts() {
    try {
      const ver = await this.idb.get<number>(STORES.kv, 'stubSystemTextV2')
      if (ver === 2) return
      const updates: MessageDTO[] = []
      const latestByChat = new Map<string, MessageDTO>()
      await this.idb.scan<MessageDTO>(STORES.messages, (m) => {
        if (!m || m.content?.type !== 'system') return
        const newText = this.refreshStubSystemText(m)
        if (!newText || newText === m.text) return
        const updated: MessageDTO = {
          ...m,
          content: { ...m.content, systemText: newText },
          text: newText,
        }
        updates.push(updated)
        const cur = latestByChat.get(m.chatJid)
        if (!cur || m.ts >= cur.ts) latestByChat.set(m.chatJid, updated)
      })
      if (updates.length) await this.idb.bulkPut(STORES.messages, updates)
      for (const [chatJid, latest] of latestByChat) {
        const chat = this.chats.get(chatJid)
        if (!chat) continue
        if (chat.lastMsgType === 'system' && latest.ts >= (chat.lastMsgAt || 0)) {
          chat.lastMsgText = latest.text
          await this.idb.put(STORES.chats, chat)
          this.emit({ type: 'chat', chat })
        }
      }
      await this.idb.put(STORES.kv, 2, 'stubSystemTextV2')
    } catch (err) {
      console.warn('[db] stub system text migration failed', err)
    }
  }

  disposeCache() {
    this.msgCache.clear()
    this.chatRanges.clear()
    this.pendingNew.clear()
  }

  /**
   * Merge duplicate contacts created when a LID-keyed record and a PN-keyed
   * record for the same person coexisted, and re-key contacts that carry a
   * phone number under their canonical `@s.whatsapp.net` JID. Runs on every
   * init (idempotent) so existing local databases heal automatically.
   */
  private async migrateLidContacts() {
    try {
      const list = [...this.contacts.values()].map((c) => ({ ...c }))
      if (!list.length) return
      const n = list.length
      const parent = Array.from({ length: n }, (_, i) => i)
      const find = (i: number): number => {
        while (parent[i] !== i) {
          parent[i] = parent[parent[i]]
          i = parent[i]
        }
        return i
      }
      const union = (a: number, b: number) => {
        const ra = find(a)
        const rb = find(b)
        if (ra !== rb) parent[rb] = ra
      }
      const info = list.map((c) => {
        const jid = jidNormalize(c.jid)
        const phone = (c.phone ? String(c.phone).replace(/\D/g, '') : '') || (jid.endsWith('@s.whatsapp.net') ? jidUserOf(jid) : '')
        let lid = c.lid ? jidNormalize(c.lid) : ''
        if (!lid && jid.endsWith('@lid')) lid = jid
        return { phone: phone || '', lid }
      })
      const byPhone = new Map<string, number>()
      const byLid = new Map<string, number>()
      for (let i = 0; i < n; i++) {
        const { phone, lid } = info[i]
        if (phone) {
          const prev = byPhone.get(phone)
          if (prev !== undefined) union(prev, i)
          else byPhone.set(phone, i)
        }
        if (lid) {
          const prev = byLid.get(lid)
          if (prev !== undefined) union(prev, i)
          else byLid.set(lid, i)
        }
      }
      const groups = new Map<number, number[]>()
      for (let i = 0; i < n; i++) {
        const r = find(i)
        const arr = groups.get(r)
        if (arr) arr.push(i)
        else groups.set(r, [i])
      }
      for (const idxs of groups.values()) {
        const records = idxs.map((i) => list[i])
        const phone = info[idxs[0]].phone || idxs.map((i) => info[i].phone).find(Boolean) || ''
        const lid = idxs.map((i) => info[i].lid).find(Boolean) || ''
        const pnJid =
          (phone ? `${phone}@s.whatsapp.net` : '') ||
          records.map((r) => jidNormalize(r.jid)).find((j) => j.endsWith('@s.whatsapp.net')) ||
          ''
        const canonicalJid = pnJid || lid || jidNormalize(records[0].jid)
        const needsChange =
          idxs.length > 1 ||
          records[0].jid !== canonicalJid ||
          (!!phone && records[0].phone !== phone) ||
          (!!lid && records[0].lid !== lid)
        if (!needsChange) continue
        // Prefer the PN record as the merge base when present.
        const ordered = records.slice().sort((a, b) => {
          const ap = jidNormalize(a.jid).endsWith('@s.whatsapp.net') ? 0 : 1
          const bp = jidNormalize(b.jid).endsWith('@s.whatsapp.net') ? 0 : 1
          return ap - bp
        })
        const merged: ContactDTO = { ...ordered[0], jid: canonicalJid }
        for (const r of ordered.slice(1)) {
          for (const key of ['name', 'notify', 'username', 'verifiedName', 'status', 'avatar', 'avatarFetchedAt'] as const) {
            const cur = (merged as any)[key]
            const val = (r as any)[key]
            if ((cur === undefined || cur === '' || cur === null) && val !== undefined && val !== '' && val !== null) {
              ;(merged as any)[key] = val
            }
          }
          if (!merged.phone && r.phone) merged.phone = r.phone
          if (!merged.lid && r.lid) merged.lid = r.lid
        }
        if (phone) merged.phone = phone
        if (lid) merged.lid = lid
        if (!merged.lid && canonicalJid.endsWith('@lid')) merged.lid = canonicalJid
        const staleJids = new Set(records.map((r) => r.jid).filter((j) => j && j !== canonicalJid))
        for (const stale of staleJids) {
          if (this.contacts.delete(stale)) await this.idb.delete(STORES.contacts, stale)
        }
        this.contacts.set(canonicalJid, merged)
        await this.idb.put(STORES.contacts, merged)
        await this.syncChatFromContact(merged)
      }
    } catch (err) {
      console.warn('[db] LID contact migration failed', err)
    }
  }

  /** Heal chats left under `@lid` keys by earlier builds by folding them into known PN chats. */
  private async mergeAllLidChats() {
    const lidChats = [...this.chats.keys()].filter((j) => j.endsWith('@lid'))
    for (const lidJid of lidChats) {
      const c = this.findContactByLidOrPhone(lidJid)
      if (!c) continue
      if (c.jid?.endsWith('@s.whatsapp.net')) {
        await this.mergeLidChatIntoPn(lidJid, c.jid, c.phone || jidUserOf(c.jid))
      } else if (c.phone) {
        await this.mergeLidChatIntoPn(lidJid, `${c.phone}@s.whatsapp.net`, c.phone)
      }
    }
  }

  /** Re-read everything from IndexedDB (e.g. after another tab modified data) */
  async reloadFromStorage() {
    this.chats.clear()
    this.contacts.clear()
    this.groups.clear()
    this.msgCache.clear()
    this.chatRanges.clear()
    this.pendingNew.clear()
    this.loaded = false
    await this.init()
    this.emit({ type: 'refresh' })
  }

  setActiveChat(jid: string | null) {
    this.activeChat = jid
  }
  isActiveChat(jid: string) {
    return this.activeChat === jid
  }

  /** Unread count shown on the account; channels (频道) and status are not counted. */
  totalUnread(): number {
    let n = 0
    for (const c of this.chats.values()) {
      if (c.type !== 'status' && c.type !== 'newsletter') n += c.unread || 0
    }
    return n
  }

  // ================= meta kv =================
  async getMeta<T = any>(key: string): Promise<T | undefined> {
    return this.idb.get<T>(STORES.kv, key)
  }
  async setMeta(key: string, value: any): Promise<void> {
    await this.idb.put(STORES.kv, value, key)
    if (key === 'me') this.setOwnIdentity(value)
    this.emit({ type: 'meta', key, value })
  }

  /**
   * Increment daily growth statistics stored under the `growthStats` meta key.
   * inbound = 来访 (passively discovered new direct chat/contact),
   * outbound = 圈粉 (proactively added new direct contact/chat).
   */
  async recordGrowth(kind: 'inbound' | 'outbound', delta = 1): Promise<void> {
    if (!delta) return
    const now = new Date()
    const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    try {
      const stats = (await this.getMeta<Record<string, { inbound: number; outbound: number }>>('growthStats')) || {}
      const cur = stats[key] ? { ...stats[key] } : { inbound: 0, outbound: 0 }
      cur[kind] = Math.max(0, (Number(cur[kind]) || 0) + delta)
      stats[key] = cur
      await this.setMeta('growthStats', stats)
    } catch (err) {
      console.warn('[db] recordGrowth failed', err)
    }
  }

  // ================= contacts =================
  getContact(jid?: string | null): ContactDTO | undefined {
    if (!jid) return undefined
    const direct = this.contacts.get(jid)
    if (direct) return direct
    const norm = jidNormalize(jid)
    const byNorm = this.contacts.get(norm)
    if (byNorm) return byNorm
    for (const c of this.contacts.values()) {
      if (c.lid === jid || c.lid === norm || c.phone === jidUserOf(norm)) return c
      if (c.jid === jid || c.jid === norm) return c
    }
    return undefined
  }

  findContactByLidOrPhone(value?: string | null): ContactDTO | undefined {
    if (!value) return undefined
    const norm = jidNormalize(value)
    for (const c of this.contacts.values()) {
      if (c.jid === value || c.jid === norm) return c
      if (c.lid && (c.lid === value || c.lid === norm)) return c
      if (c.phone && (c.phone === value || c.phone === jidUserOf(norm))) return c
    }
    return undefined
  }

  allContacts(): ContactDTO[] {
    return [...this.contacts.values()]
  }

  async upsertContact(patch: Partial<ContactDTO> & { jid?: string; phone?: string; lid?: string }): Promise<ContactDTO | null> {
    let jid = patch.jid ? jidNormalize(patch.jid) : ''
    let phone = patch.phone ? String(patch.phone).replace(/\D/g, '') || undefined : undefined
    let lid = patch.lid ? jidNormalize(patch.lid) : undefined
    if (lid && lid.endsWith('@s.whatsapp.net')) lid = undefined

    if (!phone && jid.endsWith('@s.whatsapp.net')) phone = jidUserOf(jid)
    if (!jid && phone) jid = `${phone}@s.whatsapp.net`
    if (!jid && lid) jid = lid
    if (!jid) return null
    if (!lid && jid.endsWith('@lid')) lid = jid

    // Collect every existing record that refers to the same peer. A contact
    // may have been stored under its LID before the phone number was learned,
    // or under a PN while a stale LID-keyed copy still exists.
    const matches: ContactDTO[] = []
    const push = (c?: ContactDTO) => {
      if (c && !matches.includes(c)) matches.push(c)
    }
    push(this.contacts.get(jid))
    if (lid) push(this.contacts.get(lid))
    if (phone) push(this.contacts.get(`${phone}@s.whatsapp.net`))
    for (const c of this.contacts.values()) {
      if (matches.includes(c)) continue
      if (c.jid === jid) {
        push(c)
        continue
      }
      if (lid && (c.lid === lid || c.jid === lid)) {
        push(c)
        continue
      }
      if (phone && (c.phone === phone || (c.jid.endsWith('@s.whatsapp.net') && jidUserOf(c.jid) === phone))) {
        push(c)
      }
    }

    const pnFromExisting = matches.find((c) => c.jid.endsWith('@s.whatsapp.net'))?.jid
    const knownPhone =
      phone ||
      matches.find((c) => c.phone)?.phone ||
      (pnFromExisting ? jidUserOf(pnFromExisting) : undefined)
    if (knownPhone) phone = knownPhone
    if (!lid) {
      const existingLid = matches.find((c) => c.lid)
      if (existingLid?.lid) lid = existingLid.lid
      else if (jid.endsWith('@lid')) lid = jid
    }
    // Canonical key: always prefer the PN jid once a phone number is known.
    const canonicalJid = phone
      ? `${phone}@s.whatsapp.net`
      : pnFromExisting || (jid.endsWith('@s.whatsapp.net') ? jid : lid || jid)

    // Names the peer had before this update; a chat still showing one of them follows the rename.
    const prevNames = new Set<string>()
    for (const c of matches) {
      for (const v of [c.name, c.notify, c.username, c.verifiedName, contactDisplayName(c)]) {
        const t = String(v || '').trim()
        if (t) prevNames.add(t)
      }
    }

    let base: ContactDTO | undefined
    for (const c of matches) {
      if (!base) {
        base = { ...c, jid: canonicalJid }
        continue
      }
      for (const key of ['name', 'notify', 'username', 'verifiedName', 'status', 'avatar', 'avatarFetchedAt'] as const) {
        const cur = (base as any)[key]
        const val = (c as any)[key]
        if ((cur === undefined || cur === '' || cur === null) && val !== undefined && val !== '' && val !== null) {
          ;(base as any)[key] = val
        }
      }
      if (!base.phone && c.phone) base.phone = c.phone
      if (!base.lid && c.lid) base.lid = c.lid
    }
    if (!base) base = { jid: canonicalJid }

    base.jid = canonicalJid
    if (patch.name !== undefined) base.name = patch.name || undefined
    if (patch.notify !== undefined) base.notify = patch.notify || undefined
    if (patch.username !== undefined) base.username = patch.username || undefined
    if (patch.verifiedName !== undefined) base.verifiedName = patch.verifiedName || undefined
    if (patch.status !== undefined) base.status = patch.status || undefined
    if (patch.avatar !== undefined) base.avatar = patch.avatar
    if (patch.avatarFetchedAt !== undefined) base.avatarFetchedAt = patch.avatarFetchedAt
    if (phone) base.phone = phone
    if (lid) base.lid = lid
    if (base.jid.endsWith('@s.whatsapp.net') && !base.phone) base.phone = jidUserOf(base.jid)
    if (!base.lid && base.jid.endsWith('@lid')) base.lid = base.jid
    if (base.phone && !base.jid.endsWith('@s.whatsapp.net')) base.jid = `${base.phone}@s.whatsapp.net`

    for (const c of matches) {
      if (c.jid !== base.jid && this.contacts.get(c.jid) === c) {
        this.contacts.delete(c.jid)
        await this.idb.delete(STORES.contacts, c.jid)
      }
    }
    this.contacts.set(base.jid, base)
    await this.idb.put(STORES.contacts, base)
    this.emit({ type: 'contact', contact: base })

    await this.syncChatFromContact(base, prevNames)
    return base
  }

  private async syncChatFromContact(c: ContactDTO, prevNames?: Set<string>) {
    const jids = new Set<string>()
    jids.add(c.jid)
    if (c.lid) jids.add(c.lid)
    if (c.phone) jids.add(`${c.phone}@s.whatsapp.net`)

    // A chat/messages may have been stored under the LID jid before we learned
    // the LID↔PN mapping. Always fold them into the canonical PN chat (merging
    // even when a PN chat already exists, so own-device messages synced under a
    // LID address don't stay hidden in a separate chat).
    if (c.lid && c.phone) {
      await this.mergeLidChatIntoPn(c.lid, `${c.phone}@s.whatsapp.net`, c.phone)
    }

    for (const jid of jids) {
      const chat = this.chats.get(jid)
      if (!chat || chat.type !== 'dm') continue
      let changed = false
      const realName = contactRealName(c)
      const name = realName || contactDisplayName(c)
      if (name && chat.name !== name) {
        const current = String(chat.name || '').trim()
        const stale =
          this.isIdName(chat, c) ||
          (!!prevNames && prevNames.has(current)) ||
          (!!realName && current === String(chat.notify || '').trim())
        if (stale) {
          chat.name = name
          changed = true
        }
      }
      if (c.phone && chat.phone !== c.phone) {
        chat.phone = c.phone
        changed = true
      }
      if (c.status !== undefined && chat.about !== c.status) {
        chat.about = c.status
        changed = true
      }
      if (c.avatar && chat.avatar !== c.avatar) {
        chat.avatar = c.avatar
        changed = true
        chat.avatarFetchedAt = Date.now()
      }
      if (changed) {
        await this.idb.put(STORES.chats, chat)
        this.emit({ type: 'chat', chat })
      }
    }
  }

  /**
   * Fold a LID-keyed chat/messages into the canonical PN chat once the mapping
   * is known. Merges with the existing PN chat if present.
   */
  private async mergeLidChatIntoPn(lidJid: string, pnJid: string, phone?: string) {
    if (!lidJid || !pnJid || lidJid === pnJid) return
    const lidChat = this.chats.get(lidJid)
    const pnChat = this.chats.get(pnJid)
    // Fast path: if there is no LID chat row (and its messages were never loaded)
    // there's nothing to fold — avoids an IDB query per contact during history sync.
    if (!lidChat && !this.msgCache.has(lidJid)) return
    const lidMsgs = await this.idb.getByIndex<MessageDTO>(STORES.messages, 'by_chat', lidJid)
    if (!lidChat && !lidMsgs.length) return

    if (lidMsgs.length) {
      const existingPn = await this.idb.getByIndex<MessageDTO>(STORES.messages, 'by_chat', pnJid)
      const pnIds = new Set(existingPn.map((m) => m.msgId))
      const toPut: MessageDTO[] = []
      const toDelete: string[] = []
      for (const m of lidMsgs) {
        toDelete.push(m.id)
        if (pnIds.has(m.msgId)) continue
        m.id = `${pnJid}:${m.msgId}`
        m.chatJid = pnJid
        if (phone && m.fromJid === lidJid) m.fromJid = pnJid
        if (phone && m.participant === lidJid) m.participant = pnJid
        toPut.push(m)
      }
      if (toDelete.length) await this.idb.deleteMany(STORES.messages, toDelete)
      if (toPut.length) await this.idb.bulkPut(STORES.messages, toPut)
    }
    this.msgCache.delete(lidJid)
    this.msgCache.delete(pnJid)
    this.chatRanges.delete(lidJid)
    this.chatRanges.delete(pnJid)
    this.pendingNew.delete(lidJid)
    this.pendingNew.delete(pnJid)

    if (lidChat) {
      this.chats.delete(lidJid)
      await this.idb.delete(STORES.chats, lidJid)
      if (!pnChat) {
        const moved = { ...lidChat, jid: pnJid, phone: phone || lidChat.phone }
        this.chats.set(pnJid, moved)
        await this.idb.put(STORES.chats, moved)
        this.emit({ type: 'chat', chat: moved })
      } else {
        const latestLid = lidMsgs.reduce<MessageDTO | undefined>((a, b) => (!a || b.ts > a.ts ? b : a), undefined)
        let changed = false
        if (latestLid && latestLid.ts >= (pnChat.lastMsgAt || 0)) {
          pnChat.lastMsgAt = latestLid.ts
          pnChat.lastMsgText = previewWithState(latestLid)
          pnChat.lastMsgFromMe = latestLid.fromMe
          pnChat.lastMsgType = latestLid.content.type
          pnChat.lastMsgSender = latestLid.participant || latestLid.fromJid
          changed = true
        }
        if (lidChat.unread && this.activeChat !== lidJid) {
          pnChat.unread = (pnChat.unread || 0) + lidChat.unread
          changed = true
        }
        if (lidChat.pinned && !pnChat.pinned) {
          pnChat.pinned = true
          changed = true
        }
        if (lidChat.mutedUntil && !pnChat.mutedUntil) {
          pnChat.mutedUntil = lidChat.mutedUntil
          changed = true
        }
        if (changed) {
          await this.idb.put(STORES.chats, pnChat)
          this.emit({ type: 'chat', chat: pnChat })
        }
        this.emit({ type: 'chat:delete', jid: lidJid })
      }
    }

    // warm cache and notify the active chat view
    const fresh = await this.idb.getByIndex<MessageDTO>(STORES.messages, 'by_chat', pnJid)
    fresh.sort(byTime)
    this.chatRanges.delete(pnJid)
    if (fresh.length || pnChat || this.msgCache.has(pnJid)) this.msgCache.set(pnJid, fresh)
    this.emit({ type: 'messages:bulk', chatJid: pnJid, messages: fresh })
  }

  /** Raw contact upsert from Baileys contacts.upsert/update event */
  async upsertContactFromBaileys(c: any) {
    if (!c?.id) return
    const id = jidNormalize(c.id)
    const lid = c.lid ? jidNormalize(c.lid) : id.endsWith('@lid') ? id : undefined
    const pn = c.phoneNumber ? jidNormalize(c.phoneNumber) : id.endsWith('@s.whatsapp.net') ? id : undefined
    const patch: Partial<ContactDTO> & { jid?: string } = {}
    if (pn) {
      patch.jid = pn
      patch.phone = jidUserOf(pn)
    } else {
      patch.jid = id
    }
    if (lid) patch.lid = lid
    if (c.name !== undefined) patch.name = c.name
    if (c.notify !== undefined) patch.notify = c.notify
    if (c.username !== undefined) patch.username = c.username
    if (c.verifiedName !== undefined) patch.verifiedName = c.verifiedName
    if (c.status !== undefined) patch.status = c.status
    if (c.imgUrl && c.imgUrl !== 'changed') patch.avatar = c.imgUrl
    if (c.imgUrl === null) patch.avatar = null
    await this.upsertContact(patch)
  }

  // ================= chats =================
  allChats(): ChatDTO[] {
    return [...this.chats.values()]
  }

  getChat(jid: string): ChatDTO | undefined {
    return this.chats.get(jid)
  }

  async upsertChat(jid: string, patch: Partial<ChatDTO> & { type?: ChatType } = {}): Promise<ChatDTO> {
    let chat = this.chats.get(jid)
    if (!chat) {
      chat = {
        jid,
        type: patch.type || chatTypeOf(jid),
        name: '',
        lastMsgAt: 0,
        lastMsgText: '',
        lastMsgFromMe: false,
        unread: 0,
        pinned: false,
        mutedUntil: null,
        archived: false,
      }
    }
    Object.assign(chat, patch)
    if (chat.type === 'dm') {
      const contact = this.resolveContact(jid)
      if (contact) {
        if (!chat.phone) chat.phone = contact.phone || jidToPhone(jid) || undefined
        if (chat.avatar === undefined && contact.avatar !== undefined) chat.avatar = contact.avatar
      } else if (!chat.phone) {
        chat.phone = jidToPhone(jid) || undefined
      }
      chat.name = this.resolveDmName(jid, chat, patch.name)
    } else if (chat.type === 'group') {
      chat.name = this.resolveGroupName(jid, chat, patch.name)
    } else if (chat.type === 'status') {
      chat.name = 'Status'
    }
    this.chats.set(jid, chat)
    await this.idb.put(STORES.chats, chat)
    this.emit({ type: 'chat', chat })
    return chat
  }

  /**
   * True when a chat's name is only an identifier: empty, a phone-number
   * placeholder, "Group", or a LID/group id rendered as raw digits / "+digits"
   * (how earlier builds displayed unknown peers).
   */
  private isIdName(chat: Pick<ChatDTO, 'jid' | 'name' | 'phone' | 'type'>, contact?: ContactDTO): boolean {
    if (isPlaceholderChatName(chat)) return true
    const current = String(chat.name || '').trim()
    for (const j of [contact?.lid, contact?.jid, chat.jid]) {
      const user = j ? jidUserOf(j) : ''
      if (user && (current === user || current === `+${user}`)) return true
    }
    return false
  }

  /**
   * Display name for a direct chat: address-book name → own account name →
   * push name → existing real name → phone number → identifier placeholder.
   * An explicit name (history sync) is only used while no real name is known.
   * LIDs are internal identifiers and never rendered as phone numbers.
   */
  private resolveDmName(jid: string, chat: ChatDTO, patchName?: string): string {
    const explicit = String(patchName || '').trim()
    const contact = this.resolveContact(jid)
    if (explicit && this.isIdName(chat, contact)) return explicit
    const real = contactRealName(contact)
    if (real) return real
    if (this.isOwnJid(jid)) {
      const own = String(this.ownMe?.name || '').trim()
      if (own) return own
    }
    const notify = String(chat.notify || '').trim()
    if (notify) return notify
    if (!this.isIdName(chat, contact)) return String(chat.name || '').trim()
    if (contact?.phone) return formatPhone(contact.phone)
    return jidPlaceholderLabel(jid)
  }

  /** Display name for a group: subject when metadata is known, else a generic label. */
  private resolveGroupName(jid: string, chat: ChatDTO, patchName?: string): string {
    const subject = String(this.groups.get(jid)?.subject || '').trim()
    if (subject) return subject
    const explicit = String(patchName || '').trim()
    if (explicit && this.isIdName(chat)) return explicit
    if (!this.isIdName(chat)) return String(chat.name || '').trim()
    return jidPlaceholderLabel(jid)
  }

  /**
   * Self-heal chat names stored as raw identifiers / LID-as-phone
   * placeholders by earlier builds. Idempotent; run at init and after history sync.
   */
  async repairChatNames() {
    try {
      for (const chat of this.chats.values()) {
        const next =
          chat.type === 'dm'
            ? this.resolveDmName(chat.jid, chat)
            : chat.type === 'group'
              ? this.resolveGroupName(chat.jid, chat)
              : chat.name
        if (next && next !== chat.name) {
          chat.name = next
          await this.idb.put(STORES.chats, chat)
        }
      }
    } catch (err) {
      console.warn('[db] placeholder name migration failed', err)
    }
  }

  async updateChat(jid: string, patch: Partial<ChatDTO>): Promise<ChatDTO | undefined> {
    const chat = this.chats.get(jid)
    if (!chat) return this.upsertChat(jid, patch)
    Object.assign(chat, patch)
    await this.idb.put(STORES.chats, chat)
    this.emit({ type: 'chat', chat })
    return chat
  }

  async incrementUnread(jid: string): Promise<void> {
    const chat = this.chats.get(jid)
    if (!chat) return
    chat.unread = (chat.unread || 0) + 1
    await this.idb.put(STORES.chats, chat)
    this.emit({ type: 'chat', chat })
  }

  async clearUnread(jid: string): Promise<void> {
    const chat = this.chats.get(jid)
    if (!chat || !chat.unread) return
    chat.unread = 0
    await this.idb.put(STORES.chats, chat)
    this.emit({ type: 'chat', chat })
  }

  async deleteChat(jid: string): Promise<void> {
    this.chats.delete(jid)
    this.msgCache.delete(jid)
    await this.idb.delete(STORES.chats, jid)
    const keys = await this.idb.getAllKeysByIndex(STORES.messages, 'by_chat', jid)
    if (keys.length) await this.idb.deleteMany(STORES.messages, keys)
    this.emit({ type: 'chat:delete', jid })
  }

  // ================= custom chat groups (local folders) =================
  async getChatGroups(): Promise<ChatGroupDTO[]> {
    const list = await this.getMeta<ChatGroupDTO[]>('chatGroups')
    return Array.isArray(list) ? list : []
  }

  private async saveChatGroups(groups: ChatGroupDTO[]): Promise<void> {
    await this.setMeta('chatGroups', groups)
  }

  async createChatGroup(name: string): Promise<ChatGroupDTO> {
    const clean = String(name || '').trim().slice(0, 40)
    if (!clean) throw new Error('分组名称不能为空')
    const groups = await this.getChatGroups()
    if (groups.some((g) => g.name === clean)) throw new Error('同名分组已存在')
    const group: ChatGroupDTO = {
      id: `g_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: clean,
      collapsed: false,
      createdAt: Date.now(),
    }
    groups.push(group)
    await this.saveChatGroups(groups)
    return group
  }

  async renameChatGroup(id: string, name: string): Promise<void> {
    const clean = String(name || '').trim().slice(0, 40)
    if (!clean) throw new Error('分组名称不能为空')
    const groups = await this.getChatGroups()
    if (groups.some((g) => g.id !== id && g.name === clean)) throw new Error('同名分组已存在')
    const next = groups.map((g) => (g.id === id ? { ...g, name: clean } : g))
    await this.saveChatGroups(next)
  }

  async setChatGroupCollapsed(id: string, collapsed: boolean): Promise<void> {
    const groups = await this.getChatGroups()
    const next = groups.map((g) => (g.id === id ? { ...g, collapsed } : g))
    await this.saveChatGroups(next)
  }

  /** Delete a custom group; chats in it fall back to "未分组". */
  async deleteChatGroup(id: string): Promise<void> {
    const groups = await this.getChatGroups()
    const next = groups.filter((g) => g.id !== id)
    await this.saveChatGroups(next)
    for (const chat of [...this.chats.values()]) {
      if (chat.customGroupId === id) {
        await this.updateChat(chat.jid, { customGroupId: undefined })
      }
    }
  }

  /** Move a chat into a custom group (or remove it when groupId is null). */
  async setChatCustomGroup(jid: string, groupId: string | null): Promise<void> {
    const chat = this.chats.get(jid)
    if (!chat) return
    let gid: string | undefined
    if (groupId) {
      const groups = await this.getChatGroups()
      if (groups.some((g) => g.id === groupId)) gid = groupId
    }
    if ((chat.customGroupId || undefined) === gid) return
    await this.updateChat(jid, { customGroupId: gid })
  }

  /** Apply a Baileys proto.IConversation chat record (history sync / chats.upsert / chats.update) */
  async applyConversation(conv: any, opts: { ignoreUnread?: boolean } = {}): Promise<ChatDTO | null> {
    if (!conv?.id) return null
    let jid = jidNormalize(conv.id)
    const type = chatTypeOf(jid)
    if (type === 'status') return null
    if (type === 'dm' && jid.endsWith('@lid')) {
      const c = this.getContact(jid) || this.findContactByLidOrPhone(jid)
      let pn = ''
      if (c?.jid && c.jid.endsWith('@s.whatsapp.net')) pn = c.jid
      else if (c?.phone) pn = `${c.phone}@s.whatsapp.net`
      if (!pn) {
        const altRaw =
          conv?.lastMessage?.key?.remoteJidAlt ||
          conv?.lastMessage?.key?.participantAlt ||
          conv?.remoteJidAlt ||
          ''
        const alt = jidNormalize(altRaw)
        if (alt.endsWith('@s.whatsapp.net')) pn = alt
      }
      if (pn) {
        // Fold any existing LID chat row into the canonical PN chat before applying.
        if (this.chats.has(jid)) {
          await this.mergeLidChatIntoPn(jid, pn, jidUserOf(pn))
        }
        jid = pn
      }
    }
    const existing = this.chats.get(jid)
    const patch: Partial<ChatDTO> = {}
    if (conv.name && (type === 'group' || type === 'newsletter' || !existing?.name)) patch.name = conv.name
    if (conv.notify) patch.notify = conv.notify
    // Live chats.update carries a per-message unreadCount (always 1–2), not the
    // cumulative local unread badge, so callers handling live events ignore it.
    if (!opts.ignoreUnread && conv.unreadCount !== undefined && conv.unreadCount !== null) {
      const serverUnread = Number(conv.unreadCount) || 0
      // Never let a late history-sync snapshot wipe an unread badge that was
      // already incremented by a live message arriving after the sync started.
      patch.unread = Math.max(existing?.unread || 0, serverUnread)
    }
    if (conv.pinned !== undefined) patch.pinned = !!conv.pinned
    if (conv.mutedUntil !== undefined && conv.mutedUntil !== null) {
      const m = Number(conv.mutedUntil) || 0
      patch.mutedUntil = m > 0 ? (m < 1e12 ? m * 1000 : m) : null
    }
    if (conv.archived !== undefined) {
      patch.archived = !!conv.archived
      if (conv.archived) patch.archivedTs = existing?.archivedTs || Date.now()
    }
    if (!existing) patch.type = type as ChatType
    const chat = await this.upsertChat(jid, patch)

    if (conv.lastMessageRecvTimestamp) {
      const ts = Number(conv.lastMessageRecvTimestamp)
      const cur = this.chats.get(jid)!
      if (ts > cur.lastMsgAt && !conv.lastMessage) {
        cur.lastMsgAt = ts
        await this.idb.put(STORES.chats, cur)
      }
    }
    return this.chats.get(jid) || chat
  }

  async canonicalJid(jid: string, msg?: any): Promise<string> {
    const norm = jidNormalize(jid)
    if (norm.endsWith('@g.us') || norm === 'status@broadcast' || norm.endsWith('@newsletter') || norm.endsWith('@broadcast')) return norm
    if (norm.endsWith('@lid')) {
      const contact = this.contacts.get(norm) || this.findContactByLidOrPhone(norm)
      if (contact?.jid && contact.jid.endsWith('@s.whatsapp.net')) return contact.jid
      if (contact?.phone) return `${contact.phone}@s.whatsapp.net`
      const alt = msg?.key?.remoteJidAlt || msg?.participantAlt
      if (alt) return jidNormalize(alt)
      return norm
    }
    return norm
  }

  // ================= messages =================
  /**
   * Messages of a chat, oldest first. Long chats are only partially cached:
   * the newest `CHAT_CACHE_MAX` are read and older pages loaded on demand
   * (`loadOlderMessages`), because deserializing thousands of records with
   * their raw payloads blocks the main thread for seconds on slow machines.
   */
  async loadMessages(chatJid: string): Promise<MessageDTO[]> {
    const cached = this.msgCache.get(chatJid)
    if (cached) return cached
    const page = await this.idb.readPage<MessageDTO>(STORES.messages, 'by_chat_ts', this.chatRange(chatJid), 'prev', CHAT_CACHE_MAX)
    page.items.sort(byTime)
    this.msgCache.set(chatJid, page.items)
    if (page.exhausted) this.chatRanges.delete(chatJid)
    else this.chatRanges.set(chatJid, { older: true, newer: false })
    this.pendingNew.delete(chatJid)
    markHang(`loadMsgs ${chatJid.slice(-6)} n=${page.items.length}${page.exhausted ? '' : ' +older'}`)
    return page.items
  }

  /** Drop whatever part of the chat is cached and load the newest messages again. */
  async loadRecentIntoCache(chatJid: string): Promise<MessageDTO[]> {
    this.msgCache.delete(chatJid)
    this.chatRanges.delete(chatJid)
    return this.loadMessages(chatJid)
  }

  /** Which parts of the chat are not in memory (both false: the whole chat is cached). */
  cacheState(chatJid: string): { older: boolean; newer: boolean } {
    return this.chatRanges.get(chatJid) || { older: false, newer: false }
  }

  /** Newest `count` messages of a chat without caching the chat (e.g. device backup). */
  async loadRecentMessages(chatJid: string, count: number): Promise<MessageDTO[]> {
    const cached = this.msgCache.get(chatJid)
    if (cached && (!this.chatRanges.get(chatJid)?.newer || false)) return cached.slice(-count)
    const page = await this.idb.readPage<MessageDTO>(STORES.messages, 'by_chat_ts', this.chatRange(chatJid), 'prev', count)
    return page.items.sort(byTime)
  }

  /** Number of messages stored before the oldest cached one (counts keys only, no deserialization). */
  async countOlderMessages(chatJid: string): Promise<number> {
    const list = this.msgCache.get(chatJid)
    if (!list || !this.chatRanges.get(chatJid)?.older) return 0
    return this.idb.countByIndex(STORES.messages, 'by_chat_ts', IDBKeyRange.upperBound([chatJid, list[0].ts]))
  }

  /** Number of messages stored after the newest cached one (only set after `loadMessagesAround`). */
  async countNewerMessages(chatJid: string): Promise<number> {
    const list = this.msgCache.get(chatJid)
    if (!list || !this.chatRanges.get(chatJid)?.newer) return 0
    return this.idb.countByIndex(STORES.messages, 'by_chat_ts', IDBKeyRange.lowerBound([chatJid, list[list.length - 1].ts]))
  }

  /** Prepend the next older page to the cached part of the chat; returns how many were added. */
  async loadOlderMessages(chatJid: string, count = CHAT_PAGE): Promise<number> {
    const list = this.msgCache.get(chatJid)
    const range = this.chatRanges.get(chatJid)
    if (!list || !range?.older || !list.length) return 0
    const loaded = new Set(list.map((m) => m.id))
    const page = await this.idb.readPage<MessageDTO>(STORES.messages, 'by_chat_ts', IDBKeyRange.upperBound([chatJid, list[0].ts]), 'prev', count, (m) => loaded.has(m.id))
    if (page.items.length) list.unshift(...page.items.sort(byTime))
    if (page.exhausted) range.older = false
    return page.items.length
  }

  /** Append the next newer page (after a jump into an unloaded part of the chat). */
  async loadNewerMessages(chatJid: string, count = CHAT_PAGE): Promise<number> {
    const list = this.msgCache.get(chatJid)
    const range = this.chatRanges.get(chatJid)
    if (!list || !range?.newer) return 0
    const loaded = new Set(list.map((m) => m.id))
    const page = await this.idb.readPage<MessageDTO>(STORES.messages, 'by_chat_ts', IDBKeyRange.lowerBound([chatJid, list[list.length - 1].ts]), 'next', count, (m) => loaded.has(m.id))
    if (page.items.length) list.push(...page.items.sort(byTime))
    if (page.exhausted) {
      range.newer = false
      this.pendingNew.delete(chatJid)
    }
    return page.items.length
  }

  /** Cache a window around a message that is not in the cached part; false if it no longer exists. */
  async loadMessagesAround(chatJid: string, msgId: string, before = 80, after = 80): Promise<boolean> {
    const cached = this.msgCache.get(chatJid)
    if (cached && !this.chatRanges.get(chatJid)?.older && !this.chatRanges.get(chatJid)?.newer) return true
    const target = await this.findMessage(chatJid, msgId)
    if (!target) return false
    const skip = (m: MessageDTO) => m.chatJid !== chatJid || m.msgId === msgId
    const older = await this.idb.readPage<MessageDTO>(STORES.messages, 'by_chat_ts', IDBKeyRange.upperBound([chatJid, target.ts]), 'prev', before, skip)
    const newer = await this.idb.readPage<MessageDTO>(STORES.messages, 'by_chat_ts', IDBKeyRange.lowerBound([chatJid, target.ts]), 'next', after, skip)
    const merged = new Map<string, MessageDTO>()
    for (const m of older.items) merged.set(m.msgId, m)
    merged.set(msgId, target)
    for (const m of newer.items) if (!merged.has(m.msgId)) merged.set(m.msgId, m)
    this.msgCache.set(chatJid, [...merged.values()].sort(byTime))
    this.chatRanges.set(chatJid, { older: !older.exhausted, newer: !newer.exhausted })
    this.pendingNew.delete(chatJid)
    return true
  }

  /** Text search over the whole chat in storage (works for the uncached part too); message ids, oldest first. */
  async searchChatMessages(chatJid: string, query: string, limit = 200): Promise<string[]> {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const ids: string[] = []
    await this.idb.scanIndex<MessageDTO>(STORES.messages, 'by_chat_ts', this.chatRange(chatJid), 'next', (m) => {
      if (ids.length >= limit) return false
      if (!m.deleted && (m.text || '').toLowerCase().includes(q)) ids.push(m.msgId)
      return true
    })
    return ids
  }

  getCachedMessages(chatJid: string): MessageDTO[] | undefined {
    return this.msgCache.get(chatJid)
  }

  /** Whether one of the newest `limit` stored messages of the chat is media without its raw payload. */
  async hasMediaWithoutRaw(chatJid: string, limit = 200): Promise<boolean> {
    let left = limit
    let found = false
    await this.idb.scanIndex<MessageDTO>(STORES.messages, 'by_chat_ts', this.chatRange(chatJid), 'prev', (m) => {
      if ((m.content as any)?.media && !m.raw?.message) {
        found = true
        return false
      }
      return --left > 0
    })
    return found
  }

  /** Oldest stored message of the chat that can anchor a history request to the phone. */
  async oldestMessageWithKey(chatJid: string): Promise<MessageDTO | undefined> {
    const page = await this.idb.readPage<MessageDTO>(STORES.messages, 'by_chat_ts', this.chatRange(chatJid), 'next', 50)
    return page.items.find((m) => m.raw?.key && m.content.type !== 'system')
  }

  private chatRange(chatJid: string): IDBKeyRange {
    return IDBKeyRange.bound([chatJid, 0], [chatJid, Number.MAX_SAFE_INTEGER])
  }

  /** Push name seen on a recent incoming message of a direct chat (for chats that have no contact name). */
  async recentSenderName(chatJid: string): Promise<string | undefined> {
    const ok = (m: MessageDTO | undefined) => !!m && !m.fromMe && !!m.senderName && m.content?.type !== 'system' && !m.revoked && !m.deleted
    const cached = this.msgCache.get(chatJid)
    if (cached && !this.chatRanges.get(chatJid)?.newer) return [...cached].reverse().find(ok)?.senderName
    const page = await this.idb.readPage<MessageDTO>(STORES.messages, 'by_chat_ts', this.chatRange(chatJid), 'prev', 30)
    return page.items.find(ok)?.senderName
  }

  async findMessageByMsgId(msgId: string, chatHint?: string): Promise<MessageDTO | undefined> {
    if (chatHint) {
      const list = this.msgCache.get(chatHint)
      if (list) {
        const found = list.find((m) => m.msgId === msgId)
        if (found) return found
      }
    }
    for (const list of this.msgCache.values()) {
      const found = list.find((m) => m.msgId === msgId)
      if (found) return found
    }
    const found = await this.idb.getByIndex<MessageDTO>(STORES.messages, 'by_msgid', msgId)
    return found[0]
  }

  async findMessage(chatJid: string, msgId: string): Promise<MessageDTO | undefined> {
    const list = this.msgCache.get(chatJid)
    if (list) {
      const f = list.find((m) => m.msgId === msgId)
      if (f) return f
    }
    const raw = await this.idb.get<MessageDTO>(STORES.messages, `${chatJid}:${msgId}`)
    return raw
  }

  private insertIntoCache(msg: MessageDTO) {
    const list = this.msgCache.get(msg.chatJid)
    if (!list) return
    const range = this.chatRanges.get(msg.chatJid)
    // an update of a cached message always lands; new ones only inside the cached part
    const idx = list.findIndex((m) => m.msgId === msg.msgId)
    if (idx < 0 && range?.newer) {
      // the cached window ends before the newest message: nothing to show yet
      this.pendingNew.set(msg.chatJid, (this.pendingNew.get(msg.chatJid) || 0) + 1)
      return
    }
    if (idx < 0 && range?.older && list.length && msg.ts < list[0].ts) return
    if (idx >= 0) {
      list[idx] = msg
      return
    }
    let lo = 0
    let hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (list[mid].ts <= msg.ts) lo = mid + 1
      else hi = mid
    }
    list.splice(lo, 0, msg)
  }

  private removeFromCache(chatJid: string, msgIds: string[]) {
    const list = this.msgCache.get(chatJid)
    if (!list) return
    const set = new Set(msgIds)
    this.msgCache.set(
      chatJid,
      list.filter((m) => !set.has(m.msgId)),
    )
  }

  private async persistMessage(msg: MessageDTO, emit = true) {
    const toStore: MessageDTO = { ...msg }
    delete toStore.mediaUrl
    delete toStore.mediaLoading
    delete toStore.mediaError
    await this.idb.put(STORES.messages, toStore)
    this.insertIntoCache(msg)
    if (emit) this.emit({ type: 'message', message: msg })
  }

  async putMessage(msg: MessageDTO, opts: { emit?: boolean; updateChat?: boolean } = {}): Promise<MessageDTO> {
    msg.chatJid = await this.canonicalJid(msg.chatJid)
    msg.id = `${msg.chatJid}:${msg.msgId}`
    msg.fromJid = jidNormalize(msg.fromJid)
    if (msg.participant) msg.participant = await this.canonicalJid(msg.participant)
    if (!msg.text) msg.text = previewText(msg.content) || ''
    await this.persistMessage(msg, opts.emit !== false)

    if (opts.updateChat !== false && msg.chatJid !== 'status@broadcast' && !msg.deleted) {
      const chat = this.chats.get(msg.chatJid)
      if (chat && msg.ts >= chat.lastMsgAt) {
        const patch: Partial<ChatDTO> = {
          lastMsgAt: msg.ts,
          lastMsgText: previewWithState(msg),
          lastMsgFromMe: msg.fromMe,
          lastMsgSender: msg.participant || msg.fromJid,
          lastMsgType: msg.content.type,
        }
        if (chat.lastMsgAt !== msg.ts || chat.lastMsgText !== patch.lastMsgText) {
          Object.assign(chat, patch)
          await this.idb.put(STORES.chats, chat)
          if (opts.emit !== false) this.emit({ type: 'chat', chat })
        }
      }
    }
    return msg
  }

  async updateMessage(chatJid: string, msgId: string, patch: Partial<MessageDTO>, emit = true): Promise<MessageDTO | undefined> {
    const existing = await this.findMessage(chatJid, msgId)
    if (!existing) return undefined
    const updated: MessageDTO = { ...existing, ...patch }
    if (patch.content && !patch.text && !patch.revoked) {
      updated.text = previewText(patch.content)
    }
    await this.persistMessage(updated, emit)
    if (patch.revoked || patch.content) {
      const chat = this.chats.get(chatJid)
      if (chat && chat.lastMsgAt === existing.ts) {
        const text = previewWithState(updated)
        if (chat.lastMsgText !== text) {
          chat.lastMsgText = text
          await this.idb.put(STORES.chats, chat)
          if (emit) this.emit({ type: 'chat', chat })
        }
      }
    }
    return updated
  }

  async deleteMessagesLocal(chatJid: string, msgIds: string[]): Promise<void> {
    if (!msgIds.length) return
    await this.idb.deleteMany(
      STORES.messages,
      msgIds.map((id) => `${chatJid}:${id}`),
    )
    this.removeFromCache(chatJid, msgIds)
    this.emit({ type: 'messages:delete', chatJid, msgIds })
  }

  async clearChatMessages(chatJid: string): Promise<void> {
    const keys = await this.idb.getAllKeysByIndex(STORES.messages, 'by_chat', chatJid)
    if (keys.length) await this.idb.deleteMany(STORES.messages, keys)
    this.msgCache.set(chatJid, [])
    this.chatRanges.delete(chatJid)
    this.pendingNew.delete(chatJid)
    const chat = this.chats.get(chatJid)
    if (chat) {
      chat.lastMsgAt = 0
      chat.lastMsgText = ''
      chat.lastMsgFromMe = false
      chat.unread = 0
      await this.idb.put(STORES.chats, chat)
      this.emit({ type: 'chat', chat })
    }
    this.emit({ type: 'messages:clear', chatJid })
  }

  async bulkIngest(messages: MessageDTO[]): Promise<void> {
    if (!messages.length) return
    const byChat = new Map<string, MessageDTO[]>()
    for (const m of messages) {
      if (m.chatJid !== 'status@broadcast') {
        m.chatJid = await this.canonicalJid(m.chatJid)
      }
      m.id = `${m.chatJid}:${m.msgId}`
      if (!m.text) m.text = previewText(m.content) || ''
      let arr = byChat.get(m.chatJid)
      if (!arr) byChat.set(m.chatJid, (arr = []))
      arr.push(m)
    }
    await this.idb.bulkPut(STORES.messages, messages)
    for (const [chatJid, list] of byChat) {
      const cached = this.msgCache.get(chatJid)
      if (cached) {
        const range = this.chatRanges.get(chatJid)
        const cutoff = range?.older && cached.length ? cached[0].ts : -Infinity
        const map = new Map(cached.map((m) => [m.msgId, m]))
        // only messages inside the cached part belong in it
        if (!range?.newer) for (const m of list) if (m.ts >= cutoff) map.set(m.msgId, m)
        this.msgCache.set(chatJid, [...map.values()].sort(byTime))
      }
      this.emit({ type: 'messages:bulk', chatJid, messages: list })
    }
  }

  async searchMessages(query: string, limit = 80): Promise<MessageDTO[]> {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const results: MessageDTO[] = []
    const seen = new Set<string>()
    for (const list of this.msgCache.values()) {
      for (const m of list) {
        if (m.deleted) continue
        if ((m.text || '').toLowerCase().includes(q)) {
          results.push(m)
          seen.add(m.id)
          if (results.length >= limit) break
        }
      }
      if (results.length >= limit) break
    }
    if (results.length < limit) {
      let scanned = 0
      await this.idb.scan<MessageDTO>(STORES.messages, (m) => {
        if (results.length >= limit || scanned > 200000) return
        scanned++
        if (seen.has(m.id) || m.deleted) return
        if ((m.text || '').toLowerCase().includes(q)) results.push(m)
      })
    }
    results.sort((a, b) => b.ts - a.ts)
    return results.slice(0, limit)
  }

  // ================= groups =================
  getGroup(jid: string): GroupDTO | undefined {
    return this.groups.get(jid)
  }
  allGroups(): GroupDTO[] {
    return [...this.groups.values()]
  }

  async upsertGroup(meta: any): Promise<GroupDTO | null> {
    if (!meta?.id) return null
    const jid = jidNormalize(meta.id)
    const participants = (meta.participants || []).map((p: any) => ({
      jid: jidNormalize(p.phoneNumber || p.id),
      lid: p.lid ? jidNormalize(p.lid) : p.id?.endsWith('@lid') ? jidNormalize(p.id) : undefined,
      phone: p.phoneNumber ? jidUserOf(p.phoneNumber) : p.id?.endsWith('@s.whatsapp.net') ? jidUserOf(p.id) : undefined,
      name: p.name || undefined,
      notify: p.notify || undefined,
      admin: p.admin || (p.isSuperAdmin ? 'superadmin' : p.isAdmin ? 'admin' : null),
      username: p.username || undefined,
    }))
    const g: GroupDTO = {
      jid,
      subject: meta.subject || '',
      description: meta.desc || undefined,
      owner: meta.owner ? jidNormalize(meta.owner) : undefined,
      announce: !!meta.announce,
      restrict: !!meta.restrict,
      joinApproval: !!meta.joinApprovalMode,
      memberAddMode: !!meta.memberAddMode,
      ephemeral: meta.ephemeralDuration || undefined,
      participants,
      joinRequests: meta.joinApprovalMode ? this.groups.get(jid)?.joinRequests : [],
      inviteCode: meta.inviteCode || this.groups.get(jid)?.inviteCode,
      createdAt: meta.creation || undefined,
      linkedParent: meta.linkedParent || undefined,
      isCommunity: meta.isCommunity || undefined,
      sendForbidden: this.groups.get(jid)?.sendForbidden || undefined,
    }
    this.groups.set(jid, g)
    await this.idb.put(STORES.groups, g)
    this.emit({ type: 'group', group: g })
    const chat = this.chats.get(jid)
    if (chat) {
      if (g.subject && chat.name !== g.subject) chat.name = g.subject
      chat.ephemeral = g.ephemeral
      await this.idb.put(STORES.chats, chat)
      this.emit({ type: 'chat', chat })
    } else {
      await this.upsertChat(jid, { type: 'group', name: g.subject, ephemeral: g.ephemeral })
    }
    for (const p of participants) {
      if (p.phone || p.jid.endsWith('@s.whatsapp.net')) {
        await this.upsertContact({
          jid: p.jid,
          lid: p.lid,
          phone: p.phone,
          name: p.name,
          notify: p.notify,
        })
      }
    }
    return g
  }

  async removeGroup(jid: string) {
    this.groups.delete(jid)
    await this.idb.delete(STORES.groups, jid)
  }

  async patchGroup(jid: string, patch: Partial<GroupDTO>): Promise<GroupDTO | null> {
    const g = this.groups.get(jid)
    if (!g) return null
    Object.assign(g, patch)
    await this.idb.put(STORES.groups, g)
    this.emit({ type: 'group', group: g })
    const chat = this.chats.get(jid)
    if (chat && patch.subject !== undefined && chat.name !== g.subject) {
      chat.name = g.subject
      await this.idb.put(STORES.chats, chat)
      this.emit({ type: 'chat', chat })
    }
    return g
  }

  async wipeAll(): Promise<void> {
    for (const store of [STORES.chats, STORES.messages, STORES.contacts, STORES.groups, STORES.media, STORES.kv]) {
      await this.idb.clear(store)
    }
    this.chats.clear()
    this.contacts.clear()
    this.groups.clear()
    this.msgCache.clear()
    this.chatRanges.clear()
    this.pendingNew.clear()
    this.statusViewed.clear()
    this.activeChat = null
    this.emit({ type: 'refresh' })
  }

  // ================= statuses =================
  isStatusViewed(msgId: string): boolean {
    return this.statusViewed.has(msgId)
  }

  async markStatusesViewed(ids: string[]): Promise<void> {
    let changed = false
    for (const id of ids) {
      if (!this.statusViewed.has(id)) {
        this.statusViewed.add(id)
        changed = true
      }
    }
    if (changed) {
      const arr = [...this.statusViewed]
      if (arr.length > 5000) this.statusViewed = new Set(arr.slice(-5000))
      await this.idb.put(STORES.kv, [...this.statusViewed], 'statusViewed')
      this.emit({ type: 'meta', key: 'statusViewed', value: [...this.statusViewed] })
    }
  }

  async getStatusGroups(meJids: string[]): Promise<StatusGroup[]> {
    const now = Date.now() / 1000
    const all = await this.idb.getByIndex<MessageDTO>(STORES.messages, 'by_chat', 'status@broadcast')
    const groupsMap = new Map<string, StatusGroup>()
    for (const m of all) {
      if (m.deleted) continue
      if (now - m.ts > 86400 + 3600) continue
      if (m.content.type === 'system') continue
      const sender = jidNormalize(m.participant || m.fromJid || '')
      if (!sender) continue
      const isMe = meJids.includes(m.fromJid) || meJids.includes(sender)
      const key = isMe ? '__me__' : sender
      let g = groupsMap.get(key)
      if (!g) {
        let name = ''
        let avatar: string | null | undefined
        if (isMe) {
          name = '我的状态'
        } else {
          const c = this.getContact(sender)
          name = c ? contactDisplayName(c) : formatPhone(jidToPhone(sender) || '')
          avatar = c?.avatar
        }
        g = { sender: isMe ? meJids[0] || 'me' : sender, senderName: name, avatar, latestTs: 0, viewed: true, items: [] }
        groupsMap.set(key, g)
      }
      const viewed = this.isStatusViewed(m.msgId)
      g.items.push({ msgId: m.msgId, sender, senderName: m.senderName, ts: m.ts, viewed, fromMe: isMe, message: m })
      g.latestTs = Math.max(g.latestTs, m.ts)
      if (!viewed) g.viewed = false
    }
    const list = [...groupsMap.values()]
    for (const g of list) g.items.sort((a, b) => a.ts - b.ts)
    list.sort((a, b) => {
      const am = a.senderName === '我的状态' ? 0 : 1
      const bm = b.senderName === '我的状态' ? 0 : 1
      if (am !== bm) return am - bm
      return b.latestTs - a.latestTs
    })
    return list
  }
}

function jidUserOf(jid: string): string {
  const i = jid.indexOf('@')
  return (i < 0 ? jid : jid.slice(0, i)).split(':')[0]
}

export function contactDisplayName(c: ContactDTO | undefined): string {
  if (!c) return ''
  return (
    c.name ||
    c.notify ||
    c.username ||
    c.verifiedName ||
    (c.phone ? formatPhone(String(c.phone).replace(/\D/g, '')) : jidPhoneLabel(c.jid))
  )
}

/**
 * True when a chat's stored name is only a raw identifier/phone placeholder
 * (e.g. "+346900000000", a LID shown as digits, "Group") rather than a name.
 */
export function isPlaceholderChatName(chat: Pick<ChatDTO, 'jid' | 'name' | 'phone' | 'type'>): boolean {
  const name = String(chat.name || '').trim()
  if (!name) return true
  // labels generated for peers whose name is not known yet
  if (name === 'WhatsApp 用户' || /^WhatsApp 用户（…\d{1,8}）$/.test(name)) return true
  const user = jidUserOf(chat.jid)
  if (user && (name === user || name === `+${user}`)) return true
  if (chat.phone && name === formatPhone(chat.phone)) return true
  if (chat.type === 'group' && (name === 'Group' || name === '群组')) return true
  return false
}

export function chatDisplayName(chat: ChatDTO): string {
  if (!isPlaceholderChatName(chat)) return chat.name
  const notify = String(chat.notify || '').trim()
  if (notify) return notify
  return jidPlaceholderLabel(chat.jid)
}

/** Name-only part of a contact (address-book name, push name, username…) without any phone fallback. */
export function contactRealName(c: ContactDTO | undefined): string {
  if (!c) return ''
  return String(c.name || c.notify || c.username || c.verifiedName || '').trim()
}

// ---------------------------------------------------------------------------
// per-account instances + active account proxy
// ---------------------------------------------------------------------------

const instances = new Map<string, AppDatabase>()

export function getAccountDb(accountId: string): AppDatabase {
  let inst = instances.get(accountId)
  if (!inst) {
    inst = new AppDatabase(accountId, getAccountIdb(accountId))
    instances.set(accountId, inst)
  }
  return inst
}

export function dropAccountDb(accountId: string) {
  const inst = instances.get(accountId)
  if (inst) {
    try {
      inst.setActiveChat(null)
    } catch {
      // ignore
    }
    instances.delete(accountId)
  }
}

let activeDb: AppDatabase | null = null

export function setActiveAppDb(d: AppDatabase | null) {
  activeDb = d
}

export function getActiveAppDb(): AppDatabase | null {
  return activeDb
}

const emptyChats = new Map<string, ChatDTO>()
const emptyContacts = new Map<string, ContactDTO>()
const emptyGroups = new Map<string, GroupDTO>()

/** Delegates to the AppDatabase of the account currently open in chat view */
export const db: AppDatabase = new Proxy({} as AppDatabase, {
  get(_target, prop) {
    const t = activeDb
    if (!t) {
      if (prop === 'chats') return emptyChats
      if (prop === 'contacts') return emptyContacts
      if (prop === 'groups') return emptyGroups
      if (prop === 'on') return () => () => {}
      return () => undefined
    }
    const v = (t as any)[prop]
    return typeof v === 'function' ? v.bind(t) : v
  },
}) as AppDatabase
