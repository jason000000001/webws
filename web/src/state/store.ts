// UI state store (zustand) for the multi-account manager.
// - Account overview state (list, statuses, unread, selection)
// - Active account chat state (chats, messages, presence, panels, modals)
// The exported `db` / `wa` proxies in protocol/ always point at the account
// opened in chat view, set through accounts.activate().

import { create } from 'zustand'
import { accounts, type AccountGroup, type AccountView } from '../protocol/accounts'
import { db, type DbEvent } from '../protocol/db'
import { wa, type WaClient } from '../protocol/client'
import { previewText } from '../protocol/normalize'
import { initTabLock, type TabRole } from './tabLock'
import { startHangWatch } from './hangWatch'
import { accountUidFromMe, contactIdFromJid, reportActiveFan } from './backend'
import {
  getNotificationSupport,
  playBeep,
  requestNotificationPermission,
  showDesktopNotification,
  unlockAudio,
} from './notify'
import {
  DEFAULT_TRANSLATE_SETTINGS,
  getIncomingTranslationTarget,
  loadTranslateSettings,
  normalizeTranslateProviders,
  normalizeTranslateSettings,
  saveTranslateSettings,
  translateText,
  type TranslateSettings,
} from './translate'
import type {
  ChatDTO,
  ChatGroupDTO,
  ConnectionSnapshot,
  ContactDTO,
  GroupDTO,
  MeInfo,
  MessageDTO,
  PresenceInfo,
  StatusGroup,
} from '../protocol/types'

export type ModalState =
  | null
  | { type: 'newChat' }
  | { type: 'newGroup' }
  | { type: 'settings' }
  | { type: 'joinGroup' }
  | { type: 'statusComposer'; file?: File | null }
  | { type: 'addAccount'; accountId?: string }
  | { type: 'importAccount' }
  | { type: 'profileEdit'; accountId: string }
  | { type: 'batchContacts' }
  | { type: 'broadcast' }
  | { type: 'stats' }
  | { type: 'readList'; chatJid: string; msgId: string }
  | { type: 'avatar'; jid: string; name: string; url?: string | null; phone?: string }

export interface ToastItem {
  id: number
  text: string
  kind: 'info' | 'error' | 'success'
}

export interface IncomingCallState {
  accountId: string
  id: string
  from: string
  callerPn?: string
  chatJid?: string
  isVideo?: boolean
  isGroup?: boolean
  startedAt: number
}

interface UiState {
  booted: boolean
  tabRole: TabRole
  view: 'accounts' | 'chats'
  accounts: AccountView[]
  accountGroups: AccountGroup[]
  selectedAccountId: string | null
  activeAccountId: string | null

  conn: ConnectionSnapshot
  me: MeInfo | null
  chats: ChatDTO[]
  contacts: ContactDTO[]
  groups: Record<string, GroupDTO>
  statusGroups: StatusGroup[]
  blocked: string[]
  activeChatJid: string | null
  messages: MessageDTO[]
  messagesLoading: boolean
  replyTo: MessageDTO | null
  editing: MessageDTO | null
  showArchived: boolean
  filter: 'all' | 'unread' | 'groups' | 'contacts' | 'strangers'
  chatGroups: ChatGroupDTO[]
  growthStats: Record<string, { inbound: number; outbound: number }>
  search: string
  chatSearch: string
  infoPanel: boolean
  modal: ModalState
  mediaViewer: { messages: MessageDTO[]; index: number } | null
  forwardMessages: MessageDTO[] | null
  statusViewer: { groups: StatusGroup[]; gi: number; ii: number } | null
  presence: Record<string, PresenceInfo>
  typing: Record<string, boolean>
  incomingCall: IncomingCallState | null
  toasts: ToastItem[]
  theme: 'dark' | 'light'
  soundEnabled: boolean
  notifyEnabled: boolean
  scrollToMsgId: string | null
  flashMsgId: string | null
  translateSettings: TranslateSettings
  /** Long chats are only partly in memory: messages before / after the loaded part still exist in storage. */
  olderAvailable: boolean
  newerAvailable: boolean
  olderCount: number
  newerCount: number
  /** Live messages that arrived below the loaded part of the open chat. */
  newBelowCount: number

  bootstrap: () => Promise<void>
  updateTranslateSettings: (patch: Partial<TranslateSettings>) => void
  toast: (text: string, kind?: ToastItem['kind']) => void
  dismissToast: (id: number) => void
  refreshAccounts: () => void
  selectAccount: (id: string | null) => void
  openAccountChats: (id: string) => Promise<void>
  backToAccounts: () => void
  accountPaired: (id: string) => Promise<void>
  reconnectAccount: (id: string) => Promise<void>
  logoutAccount: (id: string) => Promise<void>
  removeAccount: (id: string) => Promise<void>
  createAccountGroup: (name: string) => Promise<AccountGroup | null>
  renameAccountGroup: (id: string, name: string) => Promise<void>
  deleteAccountGroup: (id: string) => Promise<void>
  moveAccountToGroup: (accountId: string, groupId: string | null) => Promise<void>
  toggleAccountGroupCollapsed: (id: string) => Promise<void>

  refreshChats: () => Promise<void>
  refreshStatuses: () => Promise<void>
  selectChat: (jid: string | null) => Promise<void>
  reloadActiveMessages: () => Promise<void>
  loadMedia: (msg: MessageDTO) => Promise<string | undefined>
  replyToMessage: (msg: MessageDTO | null) => void
  editMessageStart: (msg: MessageDTO | null) => void
  openMediaViewer: (msg: MessageDTO) => void
  closeMediaViewer: () => void
  setMediaViewerIndex: (index: number) => void
  setForwardMessage: (msg: MessageDTO | null) => void
  setForwardMessages: (msgs: MessageDTO[] | null) => void
  openStatusViewer: (groups: StatusGroup[], gi: number, ii?: number) => void
  closeStatusViewer: () => void
  setStatusViewer: (gi: number, ii: number) => void
  /** Scroll to a message, loading the part of the chat around it first when needed. */
  jumpToMessage: (msgId: string) => Promise<void>
  /** Messages of the open chat stored before / after the loaded part (see `olderAvailable`). */
  loadOlderMessages: () => Promise<number>
  loadNewerMessages: () => Promise<number>
  /** Replace the loaded part with the newest messages (after a jump into old history). */
  jumpToRecent: () => Promise<void>
  /** Text search over the whole open chat in storage; message ids, oldest first. */
  searchChatMessages: (query: string) => Promise<string[]>
  /** Re-count the messages stored before / after the loaded part of the open chat. */
  refreshRangeCounts: (jid: string) => Promise<void>
  setModal: (modal: ModalState) => void
  setTheme: (theme: 'dark' | 'light') => void
  setSoundEnabled: (v: boolean) => void
  setNotifyEnabled: (v: boolean) => void
  setSearch: (s: string) => void
  setChatSearch: (s: string) => void
  setFilter: (f: 'all' | 'unread' | 'groups' | 'contacts' | 'strangers') => void
  refreshChatGroups: () => Promise<void>
  createChatGroup: (name: string) => Promise<ChatGroupDTO | null>
  renameChatGroup: (id: string, name: string) => Promise<void>
  deleteChatGroup: (id: string) => Promise<void>
  moveChatToGroup: (jid: string, groupId: string | null) => Promise<void>
  toggleChatGroupCollapsed: (id: string) => Promise<void>
  setShowArchived: (b: boolean) => void
  setInfoPanel: (b: boolean) => void
  dismissIncomingCall: (id?: string) => void
  rejectIncomingCall: (id?: string) => Promise<void>
  openChatByJid: (jid: string) => Promise<void>
  clearMediaCache: () => Promise<void>
}

let bootstrapped = false
let statusRefreshTimer: any = null
const typingTimers = new Map<string, any>()
let toastSeq = 1

// active-account event subscriptions
let dbUnsub: (() => void) | null = null
let clientUnsubs: Array<() => void> = []

function loadSetting<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`webws:${key}`)
    if (raw === null) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function saveSetting(key: string, value: any) {
  try {
    localStorage.setItem(`webws:${key}`, JSON.stringify(value))
  } catch {
    // ignore quota errors
  }
}

function applyTheme(theme: 'dark' | 'light') {
  try {
    document.documentElement.dataset.theme = theme
  } catch {
    // ignore
  }
}

function upsertBy<T>(list: T[], item: T, key: (x: T) => string): T[] {
  const k = key(item)
  const idx = list.findIndex((x) => key(x) === k)
  if (idx >= 0) {
    const next = list.slice()
    next[idx] = item
    return next
  }
  return [...list, item]
}

function upsertMessageSorted(list: MessageDTO[], msg: MessageDTO): MessageDTO[] {
  const idx = list.findIndex((m) => m.msgId === msg.msgId)
  if (idx >= 0) {
    const next = list.slice()
    next[idx] = msg
    return next
  }
  const next = list.concat(msg)
  next.sort((a, b) => a.ts - b.ts || (a.msgId < b.msgId ? -1 : a.msgId > b.msgId ? 1 : 0))
  return next
}

const initialTheme = loadSetting<'dark' | 'light'>('theme', 'light')
applyTheme(initialTheme)

export const useUi = create<UiState>((set, get) => ({
  booted: false,
  tabRole: 'leader',
  view: 'accounts',
  accounts: [],
  accountGroups: [],
  selectedAccountId: null,
  activeAccountId: null,

  conn: { status: 'idle' },
  me: null,
  chats: [],
  contacts: [],
  groups: {},
  statusGroups: [],
  blocked: [],
  activeChatJid: null,
  messages: [],
  messagesLoading: false,
  replyTo: null,
  editing: null,
  showArchived: false,
  filter: 'all',
  chatGroups: [],
  growthStats: {},
  search: '',
  chatSearch: '',
  infoPanel: false,
  modal: null,
  mediaViewer: null,
  forwardMessages: null,
  statusViewer: null,
  presence: {},
  typing: {},
  incomingCall: null,
  toasts: [],
  theme: initialTheme,
  soundEnabled: loadSetting('sound', true),
  notifyEnabled: loadSetting('notify', true),
  scrollToMsgId: null,
  flashMsgId: null,
  translateSettings: { ...DEFAULT_TRANSLATE_SETTINGS, enabledProviders: [...DEFAULT_TRANSLATE_SETTINGS.enabledProviders] },
  olderAvailable: false,
  newerAvailable: false,
  olderCount: 0,
  newerCount: 0,
  newBelowCount: 0,

  toast: (text, kind = 'info') => {
    const id = toastSeq++
    set((s) => ({ toasts: [...s.toasts, { id, text, kind }] }))
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    }, 4500)
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  // ------------------------------------------------------------------ accounts
  refreshAccounts: () => {
    const list = accounts.listViews()
    set({ accounts: list, accountGroups: accounts.listAccountGroups() })
    // The open account vanished (e.g. a duplicate record folded into its keeper): back to the list.
    const s = get()
    if (s.activeAccountId && s.view === 'chats' && !list.some((a) => a.id === s.activeAccountId)) get().backToAccounts()
    if (s.selectedAccountId && !list.some((a) => a.id === s.selectedAccountId)) set({ selectedAccountId: null })
  },

  createAccountGroup: async (name) => {
    try {
      const g = await accounts.createAccountGroup(name)
      set({ accountGroups: accounts.listAccountGroups() })
      return g
    } catch (err: any) {
      get().toast(err?.message || '新建分组失败', 'error')
      return null
    }
  },
  renameAccountGroup: async (id, name) => {
    try {
      await accounts.renameAccountGroup(id, name)
      set({ accountGroups: accounts.listAccountGroups() })
    } catch (err: any) {
      get().toast(err?.message || '重命名分组失败', 'error')
    }
  },
  deleteAccountGroup: async (id) => {
    try {
      await accounts.deleteAccountGroup(id)
      set({ accountGroups: accounts.listAccountGroups(), accounts: accounts.listViews() })
    } catch (err: any) {
      get().toast(err?.message || '删除分组失败', 'error')
    }
  },
  moveAccountToGroup: async (accountId, groupId) => {
    try {
      await accounts.setAccountCustomGroup(accountId, groupId)
      set({ accounts: accounts.listViews(), accountGroups: accounts.listAccountGroups() })
    } catch (err: any) {
      get().toast(err?.message || '移动分组失败', 'error')
    }
  },
  toggleAccountGroupCollapsed: async (id) => {
    try {
      const target = get().accountGroups.find((g) => g.id === id)
      if (!target) return
      await accounts.setAccountGroupCollapsed(id, !target.collapsed)
      set({ accountGroups: accounts.listAccountGroups() })
    } catch (err: any) {
      get().toast(err?.message || '更新分组失败', 'error')
    }
  },

  selectAccount: (id) => set({ selectedAccountId: id }),

  openAccountChats: async (id) => {
    const client = accounts.getClient(id)
    const snap = accounts.getSnapshot(id)
    if (!client || !snap) {
      get().toast('账号尚未连接，请先扫码或正在连接', 'info')
      return
    }
    // Switching accounts directly (e.g. via the rail) must clear the previous
    // account's active-chat marker; otherwise incoming messages for that chat
    // would be auto-marked read even though the user is viewing another account.
    const prevId = get().activeAccountId
    if (prevId && prevId !== id) {
      try {
        accounts.getClient(prevId)?.setActiveChat(null)
      } catch {
        // ignore
      }
    }
    accounts.activate(id)
    resetIncomingTranslationQueue()
    try {
      localStorage.setItem('webws:lastAccountId', id)
    } catch {
      // ignore
    }
    set({
      translateSettings: loadTranslateSettings(id),
      view: 'chats',
      activeAccountId: id,
      selectedAccountId: id,
      activeChatJid: null,
      messages: [],
      messagesLoading: false,
      replyTo: null,
      editing: null,
      chatSearch: '',
      search: '',
      showArchived: false,
      filter: 'all',
      chatGroups: [],
      growthStats: {},
      infoPanel: false,
      presence: {},
      typing: {},
      statusGroups: [],
      chats: [],
      contacts: [],
      groups: {},
      blocked: [],
      conn: snap,
      me: snap.me ?? null,
      scrollToMsgId: null,
      mediaViewer: null,
      statusViewer: null,
      forwardMessages: null,
    })

    // detach previous subscriptions
    if (dbUnsub) {
      dbUnsub()
      dbUnsub = null
    }
    for (const u of clientUnsubs) u()
    clientUnsubs = []

    // ---- database events for this account → UI state ----
    const onDbEvent = (ev: DbEvent) => {
      if (get().activeAccountId !== id) return
      const s = get()
      switch (ev.type) {
        case 'chat': {
          // Channels (频道) are kept in the database but never shown.
          if (ev.chat.type === 'newsletter') break
          set({ chats: upsertBy(s.chats, ev.chat, (c) => c.jid) })
          break
        }
        case 'chat:delete': {
          set({
            chats: s.chats.filter((c) => c.jid !== ev.jid),
            activeChatJid: s.activeChatJid === ev.jid ? null : s.activeChatJid,
            messages: s.activeChatJid === ev.jid ? [] : s.messages,
          })
          if (s.activeChatJid === ev.jid) client.setActiveChat(null)
          break
        }
        case 'message': {
          if (ev.message.chatJid === s.activeChatJid) {
            const known = s.messages.some((m) => m.msgId === ev.message.msgId)
            if (!known) {
              const range = db.cacheState(s.activeChatJid)
              if (range.newer) {
                // the open chat shows a window that ends before the newest message
                set({ newBelowCount: (s.newBelowCount || 0) + 1 })
                break
              }
              if (range.older && s.messages.length && ev.message.ts < s.messages[0].ts) break
            }
            const nextMessages = upsertMessageSorted(s.messages, ev.message)
            set({ messages: nextMessages })
            enqueueIncomingTranslations(nextMessages)
          }
          if (ev.message.chatJid === 'status@broadcast') {
            if (statusRefreshTimer) clearTimeout(statusRefreshTimer)
            statusRefreshTimer = setTimeout(() => {
              if (get().activeAccountId === id) void get().refreshStatuses()
            }, 300)
          }
          break
        }
        case 'messages:bulk': {
          if (ev.chatJid === s.activeChatJid) {
            const cached = db.getCachedMessages(ev.chatJid)
            if (cached) {
              const range = db.cacheState(ev.chatJid)
              set({ messages: cached.slice(), olderAvailable: range.older, newerAvailable: range.newer })
              enqueueIncomingTranslations(cached)
              if (range.older || range.newer) void get().refreshRangeCounts(ev.chatJid)
            }
          }
          if (ev.chatJid === 'status@broadcast') {
            if (statusRefreshTimer) clearTimeout(statusRefreshTimer)
            statusRefreshTimer = setTimeout(() => {
              if (get().activeAccountId === id) void get().refreshStatuses()
            }, 300)
          }
          break
        }
        case 'messages:delete': {
          if (ev.chatJid === s.activeChatJid) {
            const del = new Set(ev.msgIds)
            set({ messages: s.messages.filter((m) => !del.has(m.msgId)) })
          }
          break
        }
        case 'messages:clear': {
          if (ev.chatJid === s.activeChatJid) set({ messages: [] })
          if (ev.chatJid === 'status@broadcast') void get().refreshStatuses()
          break
        }
        case 'contact': {
          set({ contacts: upsertBy(s.contacts, ev.contact, (c) => c.jid) })
          break
        }
        case 'group': {
          set({ groups: { ...s.groups, [ev.group.jid]: ev.group } })
          break
        }
        case 'meta': {
          if (ev.key === 'statusViewed') {
            if (statusRefreshTimer) clearTimeout(statusRefreshTimer)
            statusRefreshTimer = setTimeout(() => {
              if (get().activeAccountId === id) void get().refreshStatuses()
            }, 200)
          }
          if (ev.key === 'chatGroups') {
            set({ chatGroups: Array.isArray(ev.value) ? ev.value : [] })
          }
          if (ev.key === 'growthStats') {
            set({ growthStats: ev.value && typeof ev.value === 'object' ? ev.value : {} })
          }
          break
        }
        case 'refresh': {
          if (get().activeAccountId === id) {
            void get().refreshChats()
            void get().refreshStatuses()
            void get().reloadActiveMessages()
          }
          break
        }
      }
    }
    dbUnsub = client.db.on(onDbEvent)

    // ---- client events for this account ----
    clientUnsubs.push(
      client.on('state', (snap) => {
        if (get().activeAccountId !== id) return
        const prev = get().conn
        set({ conn: snap, me: snap.me ?? get().me })
        if (snap.status === 'connected' && prev.status !== 'connected') {
          void get().refreshChats()
          void get().refreshStatuses()
          void client.sendPresence('available').catch(() => {})
          const openJid = get().activeChatJid
          if (openJid) void client.subscribePresence(openJid)
        }
      }),
    )
    clientUnsubs.push(
      client.on('presence', (p) => {
        if (get().activeAccountId !== id) return
        set((s) => ({ presence: { ...s.presence, [p.jid]: { presence: p.presence, lastSeen: p.lastSeen } } }))
        if (p.presence === 'composing' || p.presence === 'recording') {
          set((s) => ({ typing: { ...s.typing, [p.jid]: true } }))
          const prevTimer = typingTimers.get(p.jid)
          if (prevTimer) clearTimeout(prevTimer)
          typingTimers.set(
            p.jid,
            setTimeout(() => {
              set((s) => ({ typing: { ...s.typing, [p.jid]: false } }))
            }, 7000),
          )
        } else {
          const prevTimer = typingTimers.get(p.jid)
          if (prevTimer) clearTimeout(prevTimer)
          set((s) => (s.typing[p.jid] ? { ...s, typing: { ...s.typing, [p.jid]: false } } : s))
        }
      }),
    )
    clientUnsubs.push(client.on('blocklist', (list) => set({ blocked: list })))
    clientUnsubs.push(client.on('error', (text) => get().toast(text, 'error')))

    // ---- load initial data ----
    try {
      await client.db.init()
    } catch (err) {
      console.warn('[store] db init failed', err)
    }
    const storedMe = await client.db.getMeta<MeInfo>('me').catch(() => undefined)
    if (get().activeAccountId === id && !get().me && storedMe) set({ me: storedMe })
    const blo = await client.db.getMeta<string[]>('blocklist').catch(() => undefined)
    if (get().activeAccountId === id && Array.isArray(blo)) set({ blocked: blo })
    const groups = await client.db.getChatGroups().catch(() => [])
    if (get().activeAccountId === id) set({ chatGroups: groups })
    const growth = await client.db.getMeta<Record<string, { inbound: number; outbound: number }>>('growthStats').catch(() => undefined)
    if (get().activeAccountId === id) set({ growthStats: growth && typeof growth === 'object' ? growth : {} })
    client.setActiveChat(null)
    await get().refreshChats()
    await get().refreshStatuses()
    void client.sendPresence('available').catch(() => {})
  },

  backToAccounts: () => {
    const activeId = get().activeAccountId
    const prevSelected = get().selectedAccountId
    const client = activeId ? accounts.getClient(activeId) : null
    try {
      client?.setActiveChat(null)
      void client?.sendPresence('unavailable').catch(() => {})
    } catch {
      // ignore
    }
    if (dbUnsub) {
      dbUnsub()
      dbUnsub = null
    }
    for (const u of clientUnsubs) u()
    clientUnsubs = []
    resetIncomingTranslationQueue()
    accounts.deactivate()
    if (statusRefreshTimer) {
      clearTimeout(statusRefreshTimer)
      statusRefreshTimer = null
    }
    set({
      view: 'accounts',
      selectedAccountId: activeId || prevSelected,
      activeAccountId: null,
      activeChatJid: null,
      messages: [],
      messagesLoading: false,
      infoPanel: false,
      chatSearch: '',
      search: '',
      showArchived: false,
      replyTo: null,
      editing: null,
      presence: {},
      typing: {},
      statusViewer: null,
      mediaViewer: null,
      forwardMessages: null,
      statusGroups: [],
      chats: [],
      contacts: [],
      groups: {},
      blocked: [],
      conn: { status: 'idle' },
      me: null,
      chatGroups: [],
      growthStats: {},
      filter: 'all',
      translateSettings: { ...DEFAULT_TRANSLATE_SETTINGS, enabledProviders: [...DEFAULT_TRANSLATE_SETTINGS.enabledProviders] },
    })
    get().refreshAccounts()
  },

  accountPaired: async (id) => {
    get().refreshAccounts()
    set({ modal: null, selectedAccountId: id, view: 'accounts', activeAccountId: null })
    // If we were previously in chat view of another account, leave it cleanly
    const active = get().activeAccountId
    if (active && active !== id) {
      // nothing; accountPaired is invoked from account view / modal
    }
  },

  reconnectAccount: async (id) => {
    try {
      await accounts.reconnect(id)
      get().refreshAccounts()
    } catch (err: any) {
      get().toast(err?.message || '重新连接失败', 'error')
    }
  },

  logoutAccount: async (id) => {
    const wasActive = get().activeAccountId === id && get().view === 'chats'
    if (wasActive) get().backToAccounts()
    await accounts.logoutAccount(id)
    get().refreshAccounts()
    get().toast('已退出登录，本地数据已清除', 'success')
  },

  removeAccount: async (id) => {
    const wasActive = get().activeAccountId === id && get().view === 'chats'
    if (wasActive) get().backToAccounts()
    await accounts.removeAccount(id)
    if (get().selectedAccountId === id) set({ selectedAccountId: null })
    get().refreshAccounts()
    get().toast('账号已删除', 'success')
  },

  // ------------------------------------------------------------------ chat data
  refreshChats: async () => {
    // Channels (频道) are not listed: their posts are not conversations.
    const chats = db.allChats().filter((c) => c.type !== 'newsletter')
    const contacts = db.allContacts()
    const groups: Record<string, GroupDTO> = {}
    for (const g of db.allGroups()) groups[g.jid] = g
    set({ chats, contacts, groups })
  },

  refreshStatuses: async () => {
    try {
      const groups = await wa.getStatusGroups()
      set({ statusGroups: groups })
    } catch {
      // ignore
    }
  },

  selectChat: async (jid) => {
    if (!jid) {
      set({ activeChatJid: null, messages: [], replyTo: null, editing: null, olderAvailable: false, newerAvailable: false, olderCount: 0, newerCount: 0, newBelowCount: 0 })
      wa.setActiveChat(null)
      return
    }
    set({ activeChatJid: jid, messages: [], messagesLoading: true, replyTo: null, editing: null, chatSearch: '', scrollToMsgId: null })
    wa.setActiveChat(jid)
    const presence = wa.getPresence(jid)
    if (presence) set((s) => ({ presence: { ...s.presence, [jid]: presence } }))
    try {
      const loaded = await db.loadMessages(jid)
      // A message interrupted mid-translation before a reload must be re-queued.
      const msgs = loaded.map((m) => {
        if (!m.translating && !m.translateError) return m
        void db.updateMessage(m.chatJid, m.msgId, { translating: false, translateError: undefined }, false).catch(() => {})
        return { ...m, translating: false, translateError: undefined }
      })
      if (get().activeChatJid === jid) {
        const range = db.cacheState(jid)
        set({ messages: msgs, messagesLoading: false, olderAvailable: range.older, newerAvailable: range.newer, newBelowCount: 0 })
        enqueueIncomingTranslations(msgs)
        if (range.older || range.newer) void get().refreshRangeCounts(jid)
      }
      const chat = db.getChat(jid)
      if (chat && chat.unread) set((s) => ({ chats: upsertBy(s.chats, { ...chat, unread: 0 }, (c) => c.jid) }))
    } catch (err) {
      console.warn('[store] load messages failed', err)
      if (get().activeChatJid === jid) set({ messagesLoading: false })
    }
  },

  reloadActiveMessages: async () => {
    const jid = get().activeChatJid
    if (!jid) return
    const msgs = db.getCachedMessages(jid) || (await db.loadMessages(jid))
    if (get().activeChatJid === jid) {
      const cleaned = msgs.map((m) => (m.translating ? { ...m, translating: false } : m))
      const range = db.cacheState(jid)
      set({ messages: cleaned.slice(), olderAvailable: range.older, newerAvailable: range.newer })
      enqueueIncomingTranslations(cleaned)
      if (range.older || range.newer) void get().refreshRangeCounts(jid)
    }
  },

  updateTranslateSettings: (patch) => {
    const id = get().activeAccountId
    const prev = get().translateSettings
    const next = normalizeTranslateSettings({ ...prev, ...patch }, prev)
    set({ translateSettings: next })
    if (id) saveTranslateSettings(id, next)
    const targetChanged = getIncomingTranslationTarget(prev) !== getIncomingTranslationTarget(next)
    resetIncomingTranslationQueue()
    if (targetChanged) {
      for (const m of get().messages) {
        if (m.content.type !== 'text') continue
        if (m.translatedText || m.translatedLang || m.translateError || m.translating) {
          updateMsgTranslationState(m.chatJid, m.msgId, {
            translatedText: undefined,
            translatedLang: undefined,
            translateError: undefined,
            translating: false,
          })
        }
      }
    } else {
      for (const m of get().messages) {
        if (m.translating || m.translateError) {
          updateMsgTranslationState(m.chatJid, m.msgId, { translating: false, translateError: undefined })
        }
      }
    }
    if (next.showTranslation !== false) enqueueIncomingTranslations(get().messages)
  },

  loadMedia: async (msg) => {
    if (msg.mediaUrl) return msg.mediaUrl
    if (msg.mediaLoading) return undefined
    if (msg.mediaError) {
      await db.updateMessage(msg.chatJid, msg.msgId, { mediaError: undefined })
    }
    set((s) => {
      if (s.activeChatJid !== msg.chatJid) return {}
      return { messages: s.messages.map((m) => (m.msgId === msg.msgId ? { ...m, mediaLoading: true } : m)) }
    })
    return await wa.loadMedia(msg)
  },

  replyToMessage: (msg) => set({ replyTo: msg, editing: null }),
  editMessageStart: (msg) => set({ editing: msg, replyTo: null }),

  openMediaViewer: (msg) => {
    const mediaMsgs = get().messages.filter((m) => m.content.media && ['image', 'video', 'sticker'].includes(m.content.type))
    const idx = Math.max(0, mediaMsgs.findIndex((m) => m.msgId === msg.msgId))
    set({ mediaViewer: { messages: mediaMsgs.length ? mediaMsgs : [msg], index: idx } })
  },
  closeMediaViewer: () => set({ mediaViewer: null }),
  setMediaViewerIndex: (index) => {
    const mv = get().mediaViewer
    if (!mv) return
    const len = mv.messages.length
    const next = ((index % len) + len) % len
    set({ mediaViewer: { ...mv, index: next } })
  },
  setForwardMessage: (msg) => set({ forwardMessages: msg ? [msg] : null }),
  setForwardMessages: (msgs) => set({ forwardMessages: msgs && msgs.length ? msgs : null }),

  openStatusViewer: (groups, gi, ii = 0) => set({ statusViewer: { groups, gi, ii } }),
  closeStatusViewer: () => set({ statusViewer: null }),
  setStatusViewer: (gi, ii) => {
    const sv = get().statusViewer
    if (!sv) return
    const group = sv.groups[gi]
    if (!group) return set({ statusViewer: null })
    const safeIi = Math.max(0, Math.min(group.items.length - 1, ii))
    set({ statusViewer: { ...sv, gi, ii: safeIi } })
  },

  jumpToMessage: async (msgId) => {
    const jid = get().activeChatJid
    if (jid && get().activeAccountId && !get().messages.some((m) => m.msgId === msgId)) {
      // the target is outside the loaded part of a long chat
      if (!(await db.loadMessagesAround(jid, msgId))) {
        get().toast('未找到该消息', 'error')
        return
      }
      if (get().activeChatJid !== jid) return
      const range = db.cacheState(jid)
      set({ messages: (db.getCachedMessages(jid) || []).slice(), olderAvailable: range.older, newerAvailable: range.newer, newBelowCount: 0 })
      void get().refreshRangeCounts(jid)
    }
    set({ scrollToMsgId: msgId, flashMsgId: msgId })
    setTimeout(() => {
      if (get().flashMsgId === msgId) set({ flashMsgId: null })
    }, 1800)
  },

  loadOlderMessages: async () => {
    const jid = get().activeChatJid
    if (!jid || !get().activeAccountId) return 0
    const added = await db.loadOlderMessages(jid)
    if (added && get().activeChatJid === jid) {
      const range = db.cacheState(jid)
      set({ messages: (db.getCachedMessages(jid) || []).slice(), olderAvailable: range.older })
      void get().refreshRangeCounts(jid)
    }
    return added
  },

  loadNewerMessages: async () => {
    const jid = get().activeChatJid
    if (!jid || !get().activeAccountId) return 0
    const added = await db.loadNewerMessages(jid)
    if (added && get().activeChatJid === jid) {
      const range = db.cacheState(jid)
      set({ messages: (db.getCachedMessages(jid) || []).slice(), newerAvailable: range.newer, newBelowCount: 0 })
      void get().refreshRangeCounts(jid)
    }
    return added
  },

  jumpToRecent: async () => {
    const jid = get().activeChatJid
    if (!jid || !get().activeAccountId) return
    await db.loadRecentIntoCache(jid)
    if (get().activeChatJid !== jid) return
    const range = db.cacheState(jid)
    set({ messages: (db.getCachedMessages(jid) || []).slice(), olderAvailable: range.older, newerAvailable: range.newer, newBelowCount: 0 })
    void get().refreshRangeCounts(jid)
  },

  searchChatMessages: async (query) => {
    const jid = get().activeChatJid
    if (!jid || !get().activeAccountId) return []
    return db.searchChatMessages(jid, query)
  },

  refreshRangeCounts: async (jid) => {
    if (!get().activeAccountId) return
    const [olderCount, newerCount] = await Promise.all([db.countOlderMessages(jid), db.countNewerMessages(jid)])
    if (get().activeChatJid === jid) set({ olderCount, newerCount })
  },

  setModal: (modal) => set({ modal }),
  setTheme: (theme) => {
    applyTheme(theme)
    saveSetting('theme', theme)
    set({ theme })
  },
  setSoundEnabled: (v) => {
    saveSetting('sound', v)
    set({ soundEnabled: v })
    if (v) playBeep()
  },
  setNotifyEnabled: (v) => {
    saveSetting('notify', v)
    set({ notifyEnabled: v })
  },
  setSearch: (s) => set({ search: s }),
  setChatSearch: (s) => set({ chatSearch: s }),
  setFilter: (f) => set({ filter: f }),

  refreshChatGroups: async () => {
    if (!get().activeAccountId) return
    try {
      const groups = await db.getChatGroups()
      set({ chatGroups: groups })
    } catch (err) {
      console.warn('[store] load chat groups failed', err)
    }
  },
  createChatGroup: async (name) => {
    try {
      const g = await db.createChatGroup(name)
      const groups = await db.getChatGroups().catch(() => [])
      set({ chatGroups: groups })
      return g
    } catch (err: any) {
      get().toast(err?.message || '新建分组失败', 'error')
      return null
    }
  },
  renameChatGroup: async (id, name) => {
    try {
      await db.renameChatGroup(id, name)
      const groups = await db.getChatGroups().catch(() => [])
      set({ chatGroups: groups })
    } catch (err: any) {
      get().toast(err?.message || '重命名分组失败', 'error')
    }
  },
  deleteChatGroup: async (id) => {
    try {
      await db.deleteChatGroup(id)
      const groups = await db.getChatGroups().catch(() => [])
      set({ chatGroups: groups })
    } catch (err: any) {
      get().toast(err?.message || '删除分组失败', 'error')
    }
  },
  moveChatToGroup: async (jid, groupId) => {
    try {
      await db.setChatCustomGroup(jid, groupId)
    } catch (err: any) {
      get().toast(err?.message || '移动分组失败', 'error')
    }
  },
  toggleChatGroupCollapsed: async (id) => {
    try {
      const groups = get().chatGroups
      const target = groups.find((g) => g.id === id)
      if (!target) return
      const next = !target.collapsed
      await db.setChatGroupCollapsed(id, next)
      set({ chatGroups: groups.map((g) => (g.id === id ? { ...g, collapsed: next } : g)) })
    } catch (err: any) {
      get().toast(err?.message || '更新分组失败', 'error')
    }
  },
  setShowArchived: (b) => set({ showArchived: b }),
  setInfoPanel: (b) => set({ infoPanel: b }),

  dismissIncomingCall: (id) => {
    const cur = get().incomingCall
    if (!cur) return
    if (id && cur.id !== id) return
    set({ incomingCall: null })
  },

  rejectIncomingCall: async (id) => {
    const cur = get().incomingCall
    if (!cur) return
    if (id && cur.id !== id) return
    set({ incomingCall: null })
    try {
      const client = accounts.getClient(cur.accountId)
      if (!client) throw new Error('账号未连接')
      await client.rejectCall(cur.id, cur.from || cur.chatJid || '')
      get().toast(cur.isVideo ? '已挂断视频来电' : '已挂断语音来电', 'info')
    } catch (err: any) {
      get().toast(`挂断失败：${err?.message || err}`, 'error')
    }
  },

  openChatByJid: async (jid) => {
    const norm = jidNormalizeSafe(jid)
    if (!db.getChat(norm)) {
      const contact = db.getContact(norm)
      const isGroup = norm.endsWith('@g.us')
      const now = Math.floor(Date.now() / 1000)
      await db.upsertChat(norm, {
        type: isGroup ? 'group' : 'dm',
        name: contact?.name || contact?.notify || undefined,
        // Mark proactively-created direct chats as existing so a later first incoming
        // message doesn't also count as a passive visitor.
        ...(isGroup ? {} : { lastMsgAt: now }),
      })
      // Proactively creating a new non-group conversation counts as 圈粉.
      if (!isGroup && norm !== 'status@broadcast' && !norm.endsWith('@newsletter') && !norm.endsWith('@broadcast')) {
        void db.recordGrowth('outbound').catch(() => {})
        try {
          const activeId = get().activeAccountId
          const client = activeId ? accounts.getClient(activeId) : null
          const me: any = client?.getSnapshot().me || get().me
          const uid = accountUidFromMe(me)
          const contact = db.getContact(norm)
          const contactId = contactIdFromJid(norm, contact?.phone)
          if (uid && contactId) {
            void reportActiveFan({ uid, contactId, message: '' }).catch((err) =>
              console.warn('[fan] report active failed', err),
            )
          }
        } catch (err) {
          console.warn('[fan] report active failed', err)
        }
      }
    }
    set({ modal: null })
    await get().selectChat(norm)
  },

  clearMediaCache: async () => {
    const id = get().activeAccountId
    const client = id ? accounts.getClient(id) : null
    if (client) {
      await client.db.idb.clear('media')
      get().toast('媒体缓存已清除，重新打开聊天时会按需重新下载', 'success')
    }
  },

  bootstrap: async () => {
    if (bootstrapped) {
      // Re-entering the workspace after logging in again in the same page:
      // pull any device sessions stored on the backend since the last visit
      // and recreate WhatsApp connections released when kicked offline.
      void accounts.restoreFromBackend(true)
      accounts.resumeStored()
      return
    }
    bootstrapped = true
    // Only one tab may own WhatsApp sockets at a time (same IndexedDB creds);
    // other tabs stand by and take over when this one closes.
    const role = await initTabLock({
      onRole: (r) => set({ tabRole: r }),
      onStepDown: () => {
        if (dbUnsub) {
          dbUnsub()
          dbUnsub = null
        }
        for (const u of clientUnsubs) u()
        clientUnsubs = []
        try {
          accounts.releaseAll()
        } catch {
          // ignore
        }
        set({ activeAccountId: null, activeChatJid: null, conn: { status: 'idle' }, me: null })
      },
    })
    set({ booted: true, tabRole: role })
    if (role === 'follower') return
    // Only the tab that owns the sockets records hang diagnostics (localStorage is shared).
    startHangWatch()
    // Unlock audio playback on the first user gesture so notification sounds
    // triggered later by websocket events are allowed by autoplay policies.
    const unlockOnce = () => unlockAudio()
    window.addEventListener('pointerdown', unlockOnce, { once: true, capture: true })
    window.addEventListener('keydown', unlockOnce, { once: true, capture: true })
    window.addEventListener('touchstart', unlockOnce, { once: true, capture: true })
    await accounts.init()
    get().refreshAccounts()
    accounts.onChange(() => {
      get().refreshAccounts()
    })
    accounts.onNotify(({ accountId, message }) => {
      const s = get()
      // (incoming calls are handled independently below)
      const client = accounts.getClient(accountId)
      const chat = client?.db.getChat(message.chatJid)
      // Muted chats stay silent (unread badge still counts normally).
      if (chat?.mutedUntil && chat.mutedUntil > Date.now()) return
      // Channel posts are not shown anywhere, so they do not ring or pop up either.
      if (chat?.type === 'newsletter' || message.chatJid.endsWith('@newsletter')) return
      if (s.soundEnabled) playBeep()
      if (!s.notifyEnabled) return
      const viewingChat =
        s.view === 'chats' &&
        s.activeAccountId === accountId &&
        s.activeChatJid === message.chatJid &&
        document.visibilityState === 'visible' &&
        (typeof document.hasFocus !== 'function' || document.hasFocus())
      if (viewingChat) return
      const info = getNotificationSupport()
      if (!info.supported || info.permission !== 'granted') return
      const rec = accounts.getRecord(accountId)
      const accName = rec?.name || (rec?.phone ? `+${rec.phone}` : '')
      const isGroup = (chat?.type === 'group' || message.chatJid.endsWith('@g.us'))
      const sender =
        message.senderName ||
        (isGroup ? client?.db.getContact(message.participant || message.fromJid)?.name || '' : '')
      const chatName = isGroup
        ? `${chat?.name || client?.db.getGroup(message.chatJid)?.subject || '群组'}${sender ? ` · ${sender}` : ''}`
        : chat?.name || message.senderName || '新消息'
      const title = accName ? `${accName} · ${chatName}` : chatName
      const body = message.content.type === 'text' ? message.text : previewText(message.content) || '[消息]'
      showDesktopNotification({
        title,
        body: String(body || '[消息]').slice(0, 300),
        tag: `${accountId}:${message.chatJid}`,
        icon: chat?.avatar || rec?.avatar || null,
        onClick: () => {
          void (async () => {
            if (get().view !== 'chats' || get().activeAccountId !== accountId) {
              await get().openAccountChats(accountId)
            }
            await get().selectChat(message.chatJid)
          })()
        },
      })
    })
    accounts.onCall(({ accountId, call }) => {
      const id = String(call?.id || '')
      if (!id) return
      const status = String(call?.status || '')
      if (status === 'offer') {
        // Old offline offers are missed-call replays, not live ringing calls.
        if (call?.offline) return
        const cur = get().incomingCall
        if (cur && cur.id === id) return
        set({
          incomingCall: {
            accountId,
            id,
            from: String(call.from || ''),
            callerPn: call.callerPn ? String(call.callerPn) : undefined,
            chatJid: call.chatJid ? String(call.chatJid) : undefined,
            isVideo: !!call.isVideo,
            isGroup: !!call.isGroup,
            startedAt: Date.now(),
          },
        })
        return
      }
      if (status === 'reject' || status === 'terminate' || status === 'timeout' || status === 'accept') {
        const cur = get().incomingCall
        if (cur && cur.id === id) set({ incomingCall: null })
      }
    })
    // periodic refresh of account list (unread counters etc.)
    setInterval(() => {
      if (get().view === 'accounts') get().refreshAccounts()
    }, 15000)

    // Reconnect immediately when the network comes back or the tab becomes
    // visible again (background tabs get their timers throttled by the browser).
    window.addEventListener('online', () => accounts.resumeAll())
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') accounts.resumeAll()
    })

    // Initial view: open the "消息" workspace of the last used / first usable
    // account; if there are no accounts yet show the account manager.
    const usable = accounts.listRecords().filter((r) => !r.loggedOut)
    if (usable.length === 0) {
      set({ view: 'accounts' })
    } else {
      let saved: string | null = null
      try {
        saved = localStorage.getItem('webws:lastAccountId')
      } catch {
        saved = null
      }
      const target = usable.find((r) => r.id === saved) || usable[0]
      if (target) void get().openAccountChats(target.id)
      else set({ view: 'accounts' })
    }
  },
}))

// ---------------------------------------------------------------------------
// Incoming-message translation queue (active account / open chat only)
// ---------------------------------------------------------------------------
const INCOMING_TRANSLATE_CONCURRENCY = 3

interface IncomingTranslateTask {
  accountId: string
  chatJid: string
  msgId: string
  text: string
  from: string
  to: string
  providers: any
  generation: number
}

const incomingTranslatePending: IncomingTranslateTask[] = []
const incomingTranslateQueued = new Set<string>()
let incomingTranslateInFlight = 0
let incomingTranslateGeneration = 0

function resetIncomingTranslationQueue() {
  incomingTranslateGeneration++
  incomingTranslatePending.length = 0
  incomingTranslateQueued.clear()
}

function incomingTaskKey(t: { accountId: string; chatJid: string; msgId: string; to: string }): string {
  return `${t.accountId}|${t.chatJid}|${t.msgId}|${t.to}`
}

/** Update a message's translation fields in the active UI state and persist silently (no db event loop). */
function updateMsgTranslationState(chatJid: string, msgId: string, patch: Partial<MessageDTO>) {
  useUi.setState((s) => {
    if (s.activeChatJid !== chatJid) return {}
    return { messages: s.messages.map((m) => (m.chatJid === chatJid && m.msgId === msgId ? { ...m, ...patch } : m)) }
  })
  void db.updateMessage(chatJid, msgId, patch, false).catch(() => {})
}

// Own sent messages are translated for display too (e.g. messages typed in /
// auto-translated to a foreign language show a translation in the user's language).
function qualifiesForIncomingTranslation(m: MessageDTO): boolean {
  if (!m || m.deleted || m.revoked) return false
  const c: any = m.content
  if (!c || c.type !== 'text') return false
  const text = String(c.text || m.text || '').trim()
  if (!text) return false
  if (m.translatedText || m.translating || m.translateError) return false
  return true
}

/** Queue text messages (received and own) in the currently open chat for display translation. */
function enqueueIncomingTranslations(list: MessageDTO[] = []) {
  const st = useUi.getState()
  const cfg = st.translateSettings
  const { activeAccountId: accountId, activeChatJid: chatJid } = st
  if (!accountId || !chatJid || !cfg || cfg.showTranslation === false) return
  const target = getIncomingTranslationTarget(cfg)
  const providers = normalizeTranslateProviders(cfg.enabledProviders)
  const generation = incomingTranslateGeneration
  // Bound work for very long chats to the latest 150 messages.
  const candidates = list.length > 150 ? list.slice(-150) : list
  for (const m of candidates) {
    if (!m || m.chatJid !== chatJid) continue
    if (m.translatedText && (m.translatedLang || '').toLowerCase() !== target.toLowerCase()) {
      updateMsgTranslationState(m.chatJid, m.msgId, {
        translatedText: undefined,
        translatedLang: undefined,
        translateError: undefined,
        translating: false,
      })
      continue
    }
    if (!qualifiesForIncomingTranslation(m)) continue
    const text = String((m.content as any)?.text || m.text || '').trim()
    if (!text) continue
    const task: IncomingTranslateTask = {
      accountId,
      chatJid: m.chatJid,
      msgId: m.msgId,
      text,
      from: 'auto',
      to: target,
      providers,
      generation,
    }
    const key = incomingTaskKey(task)
    if (incomingTranslateQueued.has(key)) continue
    incomingTranslateQueued.add(key)
    updateMsgTranslationState(m.chatJid, m.msgId, { translating: true, translateError: undefined })
    incomingTranslatePending.push(task)
  }
  pumpIncomingTranslations()
}

function pumpIncomingTranslations() {
  while (incomingTranslateInFlight < INCOMING_TRANSLATE_CONCURRENCY && incomingTranslatePending.length) {
    const task = incomingTranslatePending.shift()!
    incomingTranslateInFlight++
    void runIncomingTranslation(task).finally(() => {
      incomingTranslateInFlight = Math.max(0, incomingTranslateInFlight - 1)
      incomingTranslateQueued.delete(incomingTaskKey(task))
      pumpIncomingTranslations()
    })
  }
}

async function runIncomingTranslation(task: IncomingTranslateTask) {
  if (task.generation !== incomingTranslateGeneration) return
  try {
    const translated = await translateText({
      from: task.from,
      to: task.to,
      content: task.text,
      enabledProviders: task.providers,
    })
    if (task.generation !== incomingTranslateGeneration) return
    if (useUi.getState().activeAccountId !== task.accountId) return
    const out = String(translated || '').trim()
    if (!out) throw new Error('翻译结果为空')
    updateMsgTranslationState(task.chatJid, task.msgId, {
      translatedText: out,
      translatedLang: task.to,
      translateError: undefined,
      translating: false,
    })
  } catch (err: any) {
    if (task.generation !== incomingTranslateGeneration) return
    if (useUi.getState().activeAccountId !== task.accountId) return
    const message = String(err?.message || err || '翻译失败')
    updateMsgTranslationState(task.chatJid, task.msgId, { translating: false, translateError: message })
    console.warn('[翻译] 对方消息翻译失败', { msgid: task.msgId, error: message })
  }
}

function jidNormalizeSafe(jid: string): string {
  const idx = jid.indexOf('@')
  if (idx < 0) return jid
  const user = jid.slice(0, idx).split(':')[0]
  let server = jid.slice(idx + 1)
  if (server === 'c.us') server = 's.whatsapp.net'
  return `${user}@${server}`
}

export function useActiveChat(): ChatDTO | undefined {
  return useUi((s) => (s.activeChatJid ? s.chats.find((c) => c.jid === s.activeChatJid) : undefined))
}

export function requestNotifyPermission() {
  return requestNotificationPermission()
}
