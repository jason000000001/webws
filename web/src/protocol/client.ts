// Browser-side WhatsApp client: runs the Baileys socket directly in the page
// (official WhatsApp Web multi-device protocol over WSS), normalizes protocol
// events into the local database and exposes high-level actions to the UI.

import { Buffer } from 'buffer'
import pino from 'pino'
import { loadBaileys, type BaileysModule } from './loader'
import { createSocketCallsWithStanza, getVoip, preloadVoip, SocketCalls, type SocketCallEvent } from './calls'
import { createBrowserAuthState, type BrowserAuthState } from './authState'
import { accountUidFromMe, contactIdFromJid, reportActiveFan, reportPassiveFan } from '../state/backend'
import { chatTypeOf, contactDisplayName, type AppDatabase } from './db'
import { getGroupSendRestriction } from './groupPermissions'
import {
  extractPinMessage,
  formatDuration,
  formatPhone,
  jidIsGroup,
  jidIsNewsletter,
  jidIsStatus,
  jidNormalize,
  jidPhoneLabel,
  jidPlaceholderLabel,
  jidToPhone,
  jidUser,
  parseEditedContent,
  parseIncoming,
  previewText,
  toNumber,
} from './normalize'
import {
  ensureMediaUrl,
  prepareAudio,
  prepareDocument,
  prepareImage,
  prepareSticker,
  prepareVideo,
  type PreparedUpload,
} from './media'
import type {
  ChatDTO,
  ConnectionCloseInfo,
  ConnectionSnapshot,
  ContactAddProgress,
  ContactBatchSummary,
  ContactDTO,
  GroupDTO,
  GroupJoinRequestDTO,
  MeInfo,
  MessageContent,
  MessageDTO,
  MessagePreview,
  PresenceInfo,
  QuotedInfo,
  StatusItem,
} from './types'

type Handler = (...args: any[]) => void

class Emitter {
  private handlers = new Map<string, Set<Handler>>()
  on(event: string, fn: Handler): () => void {
    let set = this.handlers.get(event)
    if (!set) this.handlers.set(event, (set = new Set()))
    set.add(fn)
    return () => set!.delete(fn)
  }
  emit(event: string, ...args: any[]) {
    const set = this.handlers.get(event)
    if (!set) return
    for (const fn of set) {
      try {
        fn(...args)
      } catch (err) {
        console.error(`[client] listener error (${event})`, err)
      }
    }
  }
}

function genMsgId(): string {
  const bytes = new Uint8Array(9)
  crypto.getRandomValues(bytes)
  let hex = ''
  for (const b of bytes) hex += b.toString(16).padStart(2, '0').toUpperCase()
  return `3EB0${hex}`
}

function digitsOnly(s: string): string {
  return (s || '').replace(/\D/g, '')
}

function vcardFor(name: string, phone: string): string {
  const p = digitsOnly(phone)
  return ['BEGIN:VCARD', 'VERSION:3.0', `FN:${name || '+' + p}`, `TEL;type=CELL;type=VOICE;waid=${p}:+${p}`, 'END:VCARD'].join('\n')
}

const REVOKED_STUB = 1

class AsyncLimiter {
  private active = 0
  private queue: Array<() => void> = []
  constructor(private readonly max: number) {}
  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const grant = () => {
        this.active += 1
        let released = false
        resolve(() => {
          if (released) return
          released = true
          this.active -= 1
          this.pump()
        })
      }
      if (this.active < this.max) grant()
      else this.queue.push(grant)
    })
  }
  private pump() {
    while (this.active < this.max && this.queue.length) {
      const next = this.queue.shift()
      if (next) next()
    }
  }
}

// Limit simultaneous WhatsApp socket handshakes so importing 100+ accounts does
// not starve the browser/main thread and leave accounts stuck in "connecting".
// Browsers/WhatsApp cap simultaneous WebSockets per host/IP around 100.
// Keep the first 85 accounts on the direct WhatsApp endpoint and relay the rest
// through our same-origin /wa-ws tunnel so 100+ accounts can stay online.
const WA_DIRECT_LIMIT = 85
const directWaAccounts = new Set<string>()
function waSocketUrlFor(accountId: string): string | undefined {
  if (directWaAccounts.has(accountId)) return undefined
  if (directWaAccounts.size < WA_DIRECT_LIMIT) {
    directWaAccounts.add(accountId)
    return undefined
  }
  const proto = typeof location !== 'undefined' && location.protocol === 'https:' ? 'wss:' : 'ws:'
  const host = typeof location !== 'undefined' ? location.host : ''
  return `${proto}//${host}/wa-ws`
}

const connectLimiter = new AsyncLimiter(8)
// Heavy post-connect socket queries (blocklist/groups/status/avatar refresh).
const afterConnectLimiter = new AsyncLimiter(4)
// Full contact/group/on-demand history sync jobs across accounts.
const fullSyncLimiter = new AsyncLimiter(3)

/** User-facing reason when an account has no app-state sync key (cannot write to the phone's address book). */
const NO_APP_STATE_KEY_MSG = '当前账号（协议号导入）没有 WhatsApp 应用状态同步密钥，无法写入手机通讯录'

export class WaClient {
  constructor(
    public readonly accountId: string,
    public readonly db: AppDatabase,
  ) {}

  private B: BaileysModule | null = null
  private sock: any = null
  private auth: BrowserAuthState | null = null
  private logger = pino({ level: 'warn' })
  private events = new Emitter()
  /** Guards against double-counting the same message as a new visitor when events race. */
  private growthSeen = new Set<string>()
  private snapshot: ConnectionSnapshot = { status: 'loading' }
  private reconnectTimer: any = null
  private reconnectAttempts = 0
  private pairPhone: string | null = null
  /** App-state sync key id named by server patches but not stored locally (asked from the phone). */
  private appStateKeyIdHint: string | null = null
  private appStateKeyRequestAt = 0
  /** Voice/video call engine bound to the current socket (created on first use). */
  private calls: SocketCalls | null = null
  private pairingRequested = false
  private manualClose = false
  private loggingOut = false
  private connectQueued = false
  private connectSlotRelease: (() => void) | null = null
  private connectTimeoutTimer: any = null
  private initPromise: Promise<void> | null = null
  private presences = new Map<string, PresenceInfo>()
  private privacyCache: Record<string, string> | null = null
  private linkPreviewsDisabled = false
  private avatarInflight = new Map<string, Promise<string | null | undefined>>()
  private blocked = new Set<string>()
  private avatarJobRunning = false
  private syncProgress: { active: boolean; progress?: number | null; phase?: string | null; done?: boolean } = { active: false }

  // ------------------------------------------------------------------ events
  on(event: 'state', fn: (s: ConnectionSnapshot) => void): () => void
  on(event: 'notify', fn: (m: MessageDTO) => void): () => void
  on(event: 'presence', fn: (p: { jid: string; presence: string; lastSeen?: number }) => void): () => void
  on(event: 'blocklist', fn: (list: string[]) => void): () => void
  on(event: 'call', fn: (c: any) => void): () => void
  on(event: 'call:event', fn: (ev: SocketCallEvent) => void): () => void
  on(event: 'error', fn: (msg: string) => void): () => void
  on(event: string, fn: Handler): () => void {
    return this.events.on(event, fn)
  }

  getSnapshot(): ConnectionSnapshot {
    return { ...this.snapshot, sync: this.syncProgress.active || this.syncProgress.done ? { ...this.syncProgress } : undefined }
  }

  private setSnapshot(patch: Partial<ConnectionSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    this.events.emit('state', this.getSnapshot())
  }

  private setSync(patch: Partial<{ active: boolean; progress?: number | null; phase?: string | null; done?: boolean }>) {
    this.syncProgress = { ...this.syncProgress, ...patch }
    this.setSnapshot({})
  }

  private historyIdleTimer: any = null

  /** Mark that history chunks are arriving; auto-clears the banner after a quiet period */
  private touchHistorySync(progress: number | null) {
    if (this.historyIdleTimer) clearTimeout(this.historyIdleTimer)
    this.setSync({ active: true, progress, done: false })
    this.historyIdleTimer = setTimeout(() => {
      this.historyIdleTimer = null
      this.setSync({ active: false, done: true })
    }, 5000)
  }

  private endHistorySync() {
    if (this.historyIdleTimer) {
      clearTimeout(this.historyIdleTimer)
      this.historyIdleTimer = null
    }
    this.setSync({ active: false, done: true })
  }

  private emitError(message: string) {
    this.events.emit('error', message)
  }

  getPresence(jid: string): PresenceInfo | undefined {
    return this.presences.get(jid)
  }

  isBlocked(jid: string): boolean {
    return this.blocked.has(jid)
  }

  // ------------------------------------------------------------------ lifecycle
  init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.doInit().finally(() => {
        // allow retrying after a failed init (B / auth not ready)
        if (!this.B || !this.auth) this.initPromise = null
      })
    }
    return this.initPromise
  }

  private async doInit(): Promise<void> {
    let storedMe: MeInfo | undefined
    let blo: string[] | undefined
    try {
      await this.db.init()
      storedMe = await this.db.getMeta<MeInfo>('me')
      this.setSnapshot({ status: 'loading', me: storedMe || null })
    } catch (err: any) {
      console.error('[client] failed to init local database', err)
      this.setSnapshot({ status: 'error', error: `本地数据库初始化失败: ${err?.message || err}` })
      return
    }
    try {
      this.B = await loadBaileys()
    } catch (err: any) {
      console.error('[client] failed to load baileys', err)
      this.setSnapshot({ status: 'error', error: `协议库加载失败: ${err?.message || err}` })
      return
    }
    try {
      this.auth = await createBrowserAuthState(this.B, this.db.idb)
    } catch (err: any) {
      console.error('[client] failed to init auth state', err)
      this.setSnapshot({ status: 'error', error: `本地认证存储初始化失败: ${err?.message || err}` })
      return
    }
    try {
      blo = await this.db.getMeta<string[]>('blocklist')
    } catch {
      blo = undefined
    }
    if (Array.isArray(blo)) this.blocked = new Set(blo)
    try {
      this.linkPreviewsDisabled = !!(await this.db.getMeta<boolean>('linkPreviewsDisabled'))
    } catch {
      this.linkPreviewsDisabled = false
    }

    // A session is established once we have our own JID. Note: QR pairing in
    // Baileys 7 does not set `creds.registered` (only phone pairing-code does),
    // so checking `registered` alone would strand QR-paired accounts in "idle".
    const creds = this.auth.state.creds
    if (creds?.registered || creds?.me?.id) {
      // existing session → reconnect automatically
      await this.connect()
    } else {
      this.setSnapshot({ status: 'idle' })
    }
  }

  private releaseConnectSlot() {
    const release = this.connectSlotRelease
    this.connectSlotRelease = null
    if (release) {
      try {
        release()
      } catch {
        // ignore
      }
    }
  }

  private clearConnectWatchdog() {
    if (this.connectTimeoutTimer) {
      clearTimeout(this.connectTimeoutTimer)
      this.connectTimeoutTimer = null
    }
  }

  private handleConnectTimeout(sock: any) {
    if (this.sock !== sock) return
    if (this.snapshot.status !== 'connecting') return
    this.diag(`connect-timeout account=${this.accountId}`)
    this.clearConnectWatchdog()
    this.releaseConnectSlot()
    this.sock = null
    try {
      sock.ev?.removeAllListeners?.('connection.update')
    } catch {
      // ignore
    }
    try {
      void sock.end?.(undefined)
    } catch {
      // ignore
    }
    try {
      sock.ws?.close?.()
    } catch {
      // ignore
    }
    const attempt = this.reconnectAttempts + 1
    this.reconnectAttempts = attempt
    const retryIn = Math.min(30000, 1000 * attempt) + Math.floor(Math.random() * 2500)
    this.setSnapshot({
      status: 'connecting',
      qr: null,
      pairingCode: null,
      error: null,
      closeInfo: { reason: '连接超时，正在重试', attempt, at: Date.now(), retryAt: Date.now() + retryIn },
    })
    this.scheduleReconnect(retryIn)
  }

  /** Start the connection (shows QR or uses saved credentials). */
  async connect(opts: { pairingPhone?: string } = {}) {
    if (this.connectQueued) return
    if (!this.B || !this.auth) {
      await this.init()
    }
    if (!this.B || !this.auth) return
    if (this.sock || this.connectQueued) return
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.manualClose = false
    this.pairPhone = opts.pairingPhone ? digitsOnly(opts.pairingPhone) : null
    this.pairingRequested = false
    // keep any closeInfo while reconnecting so the UI can show why we are reconnecting
    this.setSnapshot({ status: 'connecting', qr: null, pairingCode: null, error: null })

    this.connectQueued = true
    let release: () => void
    try {
      release = await connectLimiter.acquire()
    } catch (err) {
      this.connectQueued = false
      console.warn('[client] connect limiter failed', err)
      return
    }
    this.connectQueued = false
    if (this.manualClose || this.sock) {
      release()
      return
    }
    this.connectSlotRelease = release

    const B = this.B!
    try {
      // APP-imported accounts are the phone's primary device (device id 0).
      // Those need a mobile client payload (Android browser preset) and an
      // Android app version; ordinary QR-paired companions stay on Web.
      const credMeId = String(this.auth!.state.creds?.me?.id || '')
      const meMatch = /^(\d+)(?::(\d+))?@/.exec(credMeId)
      const isPrimaryDevice = !!meMatch && (!meMatch[2] || meMatch[2] === '0')
      const waWsUrl = waSocketUrlFor(this.accountId)
      const sock = B.makeWASocket({
        ...(waWsUrl ? { waWebSocketUrl: waWsUrl } : {}),
        version: isPrimaryDevice ? [2, 26, 41] : (B.DEFAULT_CONNECTION_CONFIG as any).version,
        auth: {
          creds: this.auth!.state.creds,
          keys: B.makeCacheableSignalKeyStore(this.auth!.state.keys, this.logger as any),
        },
        logger: this.logger as any,
        printQRInTerminal: false,
        browser: isPrimaryDevice ? ['Chrome', 'Android', ''] : B.Browsers.ubuntu('Chrome'),
        syncFullHistory: true,
        shouldSyncHistoryMessage: () => true,
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false,
        emitOwnEvents: true,
        getMessage: async (key: any) => {
          try {
            const m = await this.db.findMessageByMsgId(key.id, jidNormalize(key.remoteJid || ''))
            return m?.raw?.message
          } catch {
            return undefined
          }
        },
        cachedGroupMetadata: async (jid: string) => {
          const g = this.db.getGroup(jidNormalize(jid))
          return g ? groupDTOToMetadata(g) : undefined
        },
      } as any)
      this.sock = sock
      this.attachSocketHandlers(sock)
      this.installCallTap(sock)
      this.clearConnectWatchdog()
      this.connectTimeoutTimer = setTimeout(() => this.handleConnectTimeout(sock), 30000)
    } catch (err: any) {
      this.releaseConnectSlot()
      this.clearConnectWatchdog()
      console.error('[client] failed to create socket', err)
      const message = String(err?.message || err)
      const attempt = this.reconnectAttempts + 1
      this.reconnectAttempts = attempt
      const retryIn = Math.min(10000, 1000 * attempt)
      this.setSnapshot({
        status: 'connecting',
        error: null,
        closeInfo: { reason: `创建连接失败：${message}`, attempt, at: Date.now(), retryAt: Date.now() + retryIn },
      })
      this.scheduleReconnect(retryIn)
    }
  }

  /** Request a pairing code (alternative to QR). */
  async requestPairingCode(phone: string) {
    const digits = digitsOnly(phone)
    if (digits.length < 6) throw new Error('请输入带国家区号的手机号')
    this.pairPhone = digits
    this.pairingRequested = false
    this.setSnapshot({ pairingPhone: digits, error: null })
    if (!this.sock) {
      await this.connect({ pairingPhone: digits })
    } else if (this.snapshot.qr) {
      await this.doRequestPairingCode()
    } else if (this.snapshot.status !== 'loading' && this.snapshot.status !== 'idle' && this.snapshot.status !== 'connecting') {
      // A socket exists but nothing is pending (expired QR, closed connection):
      // reconnect with the pairing phone so a code is actually issued.
      await this.restart({ pairingPhone: digits })
    }
    // While a connection is still being established the QR handler requests the
    // code as soon as the session is ready (pairPhone is already set).
  }

  private async doRequestPairingCode() {
    if (this.pairingRequested || !this.sock || !this.pairPhone) return
    this.pairingRequested = true
    try {
      const code: string = await this.sock.requestPairingCode(this.pairPhone)
      this.setSnapshot({ status: 'pairing', pairingCode: code, qr: null })
    } catch (err: any) {
      this.pairingRequested = false
      this.emitError(`配对码获取失败: ${err?.message || err}`)
    }
  }

  async logout() {
    this.loggingOut = true
    this.manualClose = true
    try {
      if (this.sock) await this.sock.logout()
    } catch (err) {
      console.warn('[client] logout error', err)
    }
    this.destroySocket()
    await this.auth?.clearAll().catch(() => {})
    await this.db.wipeAll().catch(() => {})
    this.blocked.clear()
    this.presences.clear()
    this.syncProgress = { active: false }
    this.reconnectAttempts = 0
    this.setSnapshot({ status: 'logged_out', me: null, qr: null, pairingCode: null, pairingPhone: null, error: null, closeInfo: null })
    this.loggingOut = false
  }

  /** Destroy & reconnect (new QR). */
  async restart(opts?: { pairingPhone?: string }) {
    this.manualClose = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.destroySocket()
    this.syncProgress = { active: false }
    this.reconnectAttempts = 0
    await this.connect(opts)
  }

  /** Release socket, timers and auth state (used when switching/re-pairing/removing an account) */
  dispose() {
    this.manualClose = true
    this.loggingOut = false
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.clearConnectWatchdog()
    this.releaseConnectSlot()
    this.endHistorySync()
    const sock = this.sock
    this.sock = null
    if (sock) {
      try {
        sock.ev?.removeAllListeners?.('connection.update')
      } catch {
        // ignore
      }
      try {
        void sock.end?.(undefined)
      } catch {
        // ignore
      }
      // Force-close the underlying transport right away so another browser
      // logging in does not fight over the same WhatsApp companion device.
      try {
        sock.ws?.close?.()
      } catch {
        // ignore
      }
      try {
        sock.ws?.terminate?.()
      } catch {
        // ignore
      }
    }
    try {
      this.auth?.destroy()
    } catch {
      // ignore
    }
  }

  private destroySocket() {
    this.clearConnectWatchdog()
    this.releaseConnectSlot()
    const calls = this.calls
    this.calls = null
    if (calls) void calls.destroy()
    const sock = this.sock
    this.sock = null
    if (sock) {
      try {
        sock.ev.removeAllListeners('connection.update')
        sock.end?.(undefined)
      } catch {
        // ignore
      }
    }
  }

  private scheduleReconnect(delayMs: number) {
    if (this.manualClose || this.loggingOut) return
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.sock && !this.manualClose) void this.connect()
    }, delayMs)
  }

  /** Flush pending auth-state writes to IndexedDB (used before exporting an account). */
  flushAuth() {
    try {
      this.auth?.destroy()
    } catch {
      // ignore
    }
  }

  /** Skip any pending reconnect backoff and reconnect now (e.g. tab became visible / network is back). */
  resume() {
    if (this.manualClose || this.loggingOut) return
    if (this.sock) return
    const st = this.snapshot.status
    if (st !== 'connecting' && st !== 'error') return
    if (!this.auth || !this.B) return
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    void this.connect()
  }

  private describeClose(lastDisconnect: any): { text: string; code?: number; initiatedBy?: string } {
    const err = lastDisconnect?.error
    const code: number | undefined = err?.output?.statusCode
    const initiatedBy: string | undefined = lastDisconnect?.initiatedBy
    const raw = String(err?.message || '').trim()
    let text: string
    switch (code) {
      case 402:
        text = '账号受到风控限制'
        break
      case 440:
        text = '连接被其他客户端替换'
        break
      case 401:
        text = '登录已失效'
        break
      case 403:
        text = '账号已封禁'
        break
      case 404:
        text = '登录环境失效'
        break
      case 405:
        text = '客户端版本过低'
        break
      case 408:
        text = '网络超时或连接中断'
        break
      case 429:
        text = '请求过于频繁（风控限流）'
        break
      case 463:
        text = '账号受到风控限制'
        break
      case 411:
        text = '多设备协议不匹配'
        break
      case 428:
        text = initiatedBy === 'transport' ? '网络连接中断' : '连接被关闭'
        break
      case 500:
        text = 'WhatsApp 服务器内部错误'
        break
      case 503:
        text = 'WhatsApp 服务暂时不可用'
        break
      case 515:
        text = '连接需要重启'
        break
      default:
        text = raw || (code ? `连接中断 (${code})` : '连接中断')
    }
    return { text, code, initiatedBy }
  }

  private requireSock() {
    if (!this.sock) throw new Error('未连接到 WhatsApp')
    return this.sock
  }

  private meJids(): string[] {
    const me = this.snapshot.me || (this.sock?.user ? this.meFromSocket() : null)
    return [me?.jid, me?.lid].filter(Boolean) as string[]
  }

  private meFromSocket(): MeInfo | null {
    const sock = this.sock
    const credsMe = sock?.authState?.creds?.me || sock?.user
    if (!credsMe) return null
    const id = jidNormalize(credsMe.id || sock?.user?.id)
    if (!id) return null
    const lid = credsMe.lid ? jidNormalize(credsMe.lid) : undefined
    const rawName = credsMe.name || sock?.user?.name || sock?.user?.notify
    const name = rawName && rawName !== '~' ? rawName : undefined
    return {
      jid: id,
      lid,
      name,
      phone: jidToPhone(id) || jidUser(id),
    }
  }

  /** Record the account's own push name (from messages / history / app state) into creds + profile UI. */
  private applyOwnName(raw?: string | null) {
    const name = String(raw || '').trim()
    if (!name || name === '~') return
    const creds = this.auth?.state.creds
    if (creds?.me && creds.me.name !== name) {
      creds.me.name = name
      void this.auth?.saveCreds().catch(() => {})
    }
    const cur = this.snapshot.me || (this.sock ? this.meFromSocket() : null)
    if (!cur || cur.name === name) return
    const updated = { ...cur, name }
    this.setSnapshot({ me: updated })
    void this.db.setMeta('me', updated)
  }

  /** Baileys updates creds on push-name / lid changes (e.g. via app-state sync); reflect them in our profile. */
  private syncMeFromCreds() {
    const creds = this.auth?.state.creds
    if (!creds?.me?.id) return
    const rawName = creds.me.name && creds.me.name !== '~' ? creds.me.name : undefined
    if (rawName) {
      // applyOwnName handles snapshot/meta/record updates
      this.applyOwnName(rawName)
      return
    }
    const cur = this.snapshot.me
    if (!cur) return
    const jid = jidNormalize(creds.me.id)
    const lid = creds.me.lid ? jidNormalize(creds.me.lid) : cur.lid
    if (jid === cur.jid && (lid || undefined) === (cur.lid || undefined)) return
    const updated: MeInfo = { ...cur, jid: jid || cur.jid, lid: lid || cur.lid }
    this.setSnapshot({ me: updated })
    void this.db.setMeta('me', updated)
  }

  /** Best-effort own name lookup from saved contacts / history (self JID entries carry notify/name). */
  private refreshOwnNameFromContacts() {
    try {
      const cur = this.snapshot.me || (this.sock ? this.meFromSocket() : null)
      if (!cur || cur.name) return
      const c = (cur.jid && this.db.getContact(cur.jid)) || (cur.lid ? this.db.getContact(cur.lid) : undefined)
      const candidate = String(c?.name || c?.notify || '').trim()
      // skip phone-like placeholder names
      if (candidate && !/^[+\d][\d\s()-]*$/.test(candidate)) this.applyOwnName(candidate)
    } catch {
      // ignore
    }
  }

  // ------------------------------------------------------------------ socket handlers
  private attachSocketHandlers(sock: any) {
    const B = this.B!
    const isCurrent = () => this.sock === sock

    this.auth?.setAppStateKeyMissingListener?.((ids: string[]) => {
      if (isCurrent()) this.onAppStateKeyMissing(ids)
    })

    sock.ev.on('creds.update', (update: any) => {
      if (!isCurrent()) return
      if (update?.myAppStateKeyId) {
        this.appStateKeyIdHint = update.myAppStateKeyId
        this.diag(`app-state-key-shared ${String(update.myAppStateKeyId).slice(0, 6)}…`)
      }
      this.auth?.saveCreds().catch((err) => console.warn('[client] saveCreds failed', err))
      // Creds may carry a new push name (app-state pushNameSetting sync, own message pushName) or LID
      this.syncMeFromCreds()
    })

    sock.ev.on('connection.update', (update: any) => {
      if (!isCurrent()) return
      void this.onConnectionUpdate(update, sock)
    })

    // Raw stanza diagnostics: record addressing attributes of every <message>
    // stanza so own-device sync issues can be identified from the in-page log.
    try {
      sock.ws?.on?.('CB:message', (node: any) => {
        if (!isCurrent()) return
        const a = node?.attrs || {}
        const kids = Array.isArray(node?.content)
          ? node.content
              .map((c: any) => c?.tag)
              .filter(Boolean)
              .join(',')
          : ''
        this.diag(
          `stanza from=${a.from || ''} to=${a.to || ''} recipient=${a.recipient || ''} participant=${a.participant || ''} type=${a.type || ''} addr=${a.addressing_mode || ''} cat=${a.category || ''} off=${a.offline || ''} kids=${kids}`,
        )
      })
    } catch {
      // ignore
    }
    try {
      sock.ws?.on?.('CB:receipt', (node: any) => {
        if (!isCurrent()) return
        const a = node?.attrs || {}
        this.diag(
          `receipt from=${a.from || ''} to=${a.to || ''} recipient=${a.recipient || ''} participant=${a.participant || ''} type=${a.type ?? ''} id=${a.id || ''} t=${a.t || ''}`,
        )
      })
    } catch {
      // ignore
    }
    try {
      sock.ws?.on?.('CB:presence', (node: any) => {
        if (!isCurrent()) return
        const a = node?.attrs || {}
        const kids = Array.isArray(node?.content)
          ? node.content.map((c: any) => c?.tag + (c?.attrs?.media ? `:${c.attrs.media}` : '')).join(',')
          : ''
        this.diag(
          `raw-presence from=${a.from || ''} participant=${a.participant || ''} type=${a.type || ''} last=${a.last ?? ''} count=${a.count ?? ''} kids=${kids}`,
        )
      })
      sock.ws?.on?.('CB:chatstate', (node: any) => {
        if (!isCurrent()) return
        const a = node?.attrs || {}
        const kids = Array.isArray(node?.content)
          ? node.content.map((c: any) => c?.tag + (c?.attrs?.media ? `:${c.attrs.media}` : '')).join(',')
          : ''
        this.diag(
          `raw-chatstate from=${a.from || ''} to=${a.to || ''} participant=${a.participant || ''} kids=${kids}`,
        )
      })
    } catch {
      // ignore
    }

    sock.ev.on('messages.upsert', async (data: any) => {
      if (!isCurrent()) return
      try {
        for (const msg of data.messages || []) {
          try {
            const k = msg?.key || {}
            const outer = msg?.message
            const keys = outer && typeof outer === 'object' ? Object.keys(outer).join(',') : ''
            this.diag(
              `upsert type=${data.type || ''} id=${k.id} remote=${k.remoteJid} alt=${k.remoteJidAlt || ''} fromMe=${!!k.fromMe} part=${k.participant || ''} stub=${msg?.messageStubType ?? ''} keys=${keys}`,
            )
            await this.handleIncomingWA(msg, data.type || 'notify')
          } catch (err) {
            console.warn('[client] failed to handle message', err)
            this.diag(`upsert-error id=${msg?.key?.id} err=${String((err as any)?.message || err)}`)
          }
        }
      } catch (err) {
        console.warn('[client] messages.upsert error', err)
      }
    })

    sock.ev.on('messages.update', async (updates: any[]) => {
      if (!isCurrent()) return
      try {
        await this.onMessagesUpdate(updates)
      } catch (err) {
        console.warn('[client] messages.update error', err)
      }
    })

    sock.ev.on('messages.delete', async (item: any) => {
      if (!isCurrent()) return
      try {
        if (item?.all && item.jid) {
          const jid = await this.db.canonicalJid(jidNormalize(item.jid))
          await this.db.clearChatMessages(jid)
        } else if (item?.keys) {
          for (const key of item.keys) {
            if (!key?.remoteJid || !key.id) continue
            const chatJid = await this.db.canonicalJid(jidNormalize(key.remoteJid), { key })
            await this.db.deleteMessagesLocal(chatJid, [key.id])
          }
        }
      } catch (err) {
        console.warn('[client] messages.delete error', err)
      }
    })

    sock.ev.on('messages.reaction', async (reactions: any[]) => {
      if (!isCurrent()) return
      try {
        for (const item of reactions || []) {
          const key = item?.key
          const reaction = item?.reaction
          if (!key?.remoteJid || !key.id) continue
          const chatJid = await this.db.canonicalJid(jidNormalize(key.remoteJid), { key })
          const sender = this.senderFromReaction(reaction, key)
          await this.applyReaction(chatJid, key.id, sender, reaction?.text || '', Math.floor((toNumber(reaction?.senderTimestampMs) || Date.now() * 1000) / 1000))
        }
      } catch (err) {
        console.warn('[client] messages.reaction error', err)
      }
    })

    sock.ev.on('message-receipt.update', async (items: any[]) => {
      if (!isCurrent()) return
      try {
        await this.onReceipts(items)
      } catch (err) {
        console.warn('[client] receipt error', err)
      }
    })

    sock.ev.on('presence.update', (data: any) => {
      if (!isCurrent()) return
      try {
        void this.onPresence(data)
      } catch (err) {
        console.warn('[client] presence error', err)
      }
    })

    sock.ev.on('chats.upsert', async (chats: any[]) => {
      if (!isCurrent()) return
      try {
        for (const conv of chats || []) {
          await this.handleConversation(conv)
        }
      } catch (err) {
        console.warn('[client] chats.upsert error', err)
      }
    })

    sock.ev.on('chats.update', async (chats: any[]) => {
      if (!isCurrent()) return
      try {
        for (const conv of chats || []) {
          await this.handleConversation(conv)
        }
      } catch (err) {
        console.warn('[client] chats.update error', err)
      }
    })

    sock.ev.on('chats.delete', async (jids: string[]) => {
      if (!isCurrent()) return
      try {
        for (const jid of jids || []) {
          await this.db.deleteChat(jidNormalize(jid))
        }
      } catch (err) {
        console.warn('[client] chats.delete error', err)
      }
    })

    sock.ev.on('contacts.upsert', async (contacts: any[]) => {
      if (!isCurrent()) return
      try {
        for (const c of contacts || []) {
          await this.db.upsertContactFromBaileys(c)
        }
      } catch (err) {
        console.warn('[client] contacts.upsert error', err)
      }
    })

    sock.ev.on('contacts.update', async (contacts: any[]) => {
      if (!isCurrent()) return
      try {
        for (const c of contacts || []) {
          if (c?.imgUrl === 'changed') {
            const jid = jidNormalize(c.id || '')
            await this.invalidateAvatar(jid)
            continue
          }
          await this.db.upsertContactFromBaileys(c)
        }
      } catch (err) {
        console.warn('[client] contacts.update error', err)
      }
    })

    sock.ev.on('groups.upsert', async (groups: any[]) => {
      if (!isCurrent()) return
      try {
        for (const g of groups || []) await this.db.upsertGroup(g)
      } catch (err) {
        console.warn('[client] groups.upsert error', err)
      }
    })

    sock.ev.on('groups.update', async (updates: any[]) => {
      if (!isCurrent()) return
      try {
        for (const u of updates || []) {
          if (!u?.id) continue
          const jid = jidNormalize(u.id)
          const patch: any = {}
          if (u.subject !== undefined) patch.subject = u.subject
          if (u.desc !== undefined) patch.description = u.desc
          if (u.announce !== undefined) patch.announce = !!u.announce
          if (u.restrict !== undefined) patch.restrict = !!u.restrict
          if (u.joinApprovalMode !== undefined) patch.joinApproval = !!u.joinApprovalMode
          if (u.memberAddMode !== undefined) patch.memberAddMode = !!u.memberAddMode
          if (u.ephemeralDuration !== undefined) patch.ephemeral = u.ephemeralDuration || undefined
          if (u.linkedParent !== undefined) patch.linkedParent = u.linkedParent || undefined
          const existing = this.db.getGroup(jid)
          if (existing) await this.db.patchGroup(jid, patch)
          else {
            try {
              const meta = await sock.groupMetadata(jid)
              await this.db.upsertGroup(meta)
            } catch {
              // ignore
            }
          }
          if (u.subject !== undefined || u.desc !== undefined) await this.invalidateAvatar(jid)
        }
      } catch (err) {
        console.warn('[client] groups.update error', err)
      }
    })

    sock.ev.on('group-participants.update', async (ev: any) => {
      if (!isCurrent()) return
      try {
        if (!ev?.id) return
        const jid = jidNormalize(ev.id)
        try {
          const meta = await sock.groupMetadata(jid)
          await this.db.upsertGroup(meta)
        } catch (err) {
          // fallback local patch
          const g = this.db.getGroup(jid)
          if (g) {
            const changed: string[] = (ev.participants || []).map((p: any) => jidNormalize(p.phoneNumber || p.id || p)).filter(Boolean)
            let parts = g.participants
            if (ev.action === 'add') {
              const have = new Set(parts.map((p) => p.jid))
              for (const p of ev.participants || []) {
                const pj = jidNormalize(p.phoneNumber || p.id || p)
                if (pj && !have.has(pj)) parts = [...parts, { jid: pj, admin: null }]
              }
            } else if (ev.action === 'remove' || ev.action === 'leave') {
              parts = parts.filter((p) => !changed.includes(p.jid) && !changed.includes(p.lid || ''))
            } else if (ev.action === 'promote') {
              parts = parts.map((p) => (changed.includes(p.jid) ? { ...p, admin: 'admin' as const } : p))
            } else if (ev.action === 'demote') {
              parts = parts.map((p) => (changed.includes(p.jid) ? { ...p, admin: null } : p))
            }
            await this.db.patchGroup(jid, { participants: parts })
          }
        }
        // Approvals/removals may change the pending join-request list.
        await this.fetchGroupJoinRequests(jid).catch(() => {})
      } catch (err) {
        console.warn('[client] group-participants.update error', err)
      }
    })

    sock.ev.on('group.join-request', async (ev: any) => {
      if (!isCurrent()) return
      try {
        if (!ev?.id) return
        const jid = jidNormalize(ev.id)
        try {
          const meta = await sock.groupMetadata(jid)
          await this.db.upsertGroup(meta)
        } catch {
          // metadata refresh may fail (e.g. left group); still refresh the request list below
        }
        await this.fetchGroupJoinRequests(jid).catch(() => {})
      } catch {
        // ignore
      }
    })

    sock.ev.on('messaging-history.set', async (data: any) => {
      if (!isCurrent()) return
      try {
        await this.onHistorySet(data)
      } catch (err) {
        console.warn('[client] history sync error', err)
      }
    })

    sock.ev.on('messaging-history.status', (status: any) => {
      if (!isCurrent()) return
      if (status?.status === 'complete') {
        this.endHistorySync()
        void this.afterSync()
      } else if (status?.status === 'paused') {
        this.endHistorySync()
      }
    })

    sock.ev.on('call', (calls: any[]) => {
      if (!isCurrent()) return
      void this.onCalls(calls)
    })

    sock.ev.on('blocklist.set', (ev: any) => {
      if (!isCurrent()) return
      this.blocked = new Set((ev?.blocklist || []).map((j: string) => jidNormalize(j)))
      void this.db.setMeta('blocklist', [...this.blocked])
      this.events.emit('blocklist', [...this.blocked])
    })

    sock.ev.on('blocklist.update', (ev: any) => {
      if (!isCurrent()) return
      for (const j of ev?.blocklist || []) {
        const n = jidNormalize(j)
        if (ev.type === 'add') this.blocked.add(n)
        else this.blocked.delete(n)
      }
      void this.db.setMeta('blocklist', [...this.blocked])
      this.events.emit('blocklist', [...this.blocked])
    })

    sock.ev.on('settings.update', (update: any) => {
      if (!isCurrent()) return
      try {
        if (update?.setting === 'disableLinkPreviews') {
          this.linkPreviewsDisabled = !!update?.value?.isPreviewsDisabled
          void this.db.setMeta('linkPreviewsDisabled', this.linkPreviewsDisabled).catch(() => {})
        } else if (update?.setting === 'statusPrivacy') {
          // Status/story audience is stored in app state; keep a mirror for UI info.
          const list = Array.isArray(update?.value?.list) ? update.value.list : []
          const mode = list.length > 0 ? 'contact_blacklist' : 'all'
          this.privacyCache = { ...(this.privacyCache || {}), statusview: mode }
        }
      } catch {
        // ignore
      }
    })

    sock.ev.on('lid-mapping.update', async (mapping: any) => {
      if (!isCurrent()) return
      try {
        if (!mapping?.lid || !mapping?.pn) return
        const lid = jidNormalize(mapping.lid)
        const pn = jidNormalize(mapping.pn)
        await this.db.upsertContact({ jid: pn, lid, phone: jidUser(pn) })
      } catch (err) {
        console.warn('[client] lid-mapping.update error', err)
      }
    })
  }

  private async onConnectionUpdate(update: any, sock: any) {
    const B = this.B!
    const { connection, lastDisconnect, qr } = update
    const loggedOut = () => {
      const code = lastDisconnect?.error?.output?.statusCode
      return code === (B.DisconnectReason as any).loggedOut || code === 401
    }

    if (qr) {
      if (this.pairPhone) {
        void this.doRequestPairingCode()
      } else {
        this.setSnapshot({ status: 'qr', qr, pairingCode: null })
      }
    }

    if (connection === 'connecting') {
      if (this.snapshot.status !== 'qr' && this.snapshot.status !== 'pairing') {
        this.setSnapshot({ status: 'connecting' })
      }
    }

    if (connection === 'open' || connection === 'close') {
      this.clearConnectWatchdog()
      this.releaseConnectSlot()
    }

    if (connection === 'open') {
      this.reconnectAttempts = 0
      this.pairPhone = null
      this.pairingRequested = false
      const me = this.meFromSocket()
      if (me) {
        // keep a previously synced name if creds don't carry it yet
        const prev = this.snapshot.me
        if (!me.name && prev?.name) me.name = prev.name
        void this.db.setMeta('me', me)
      }
      if (this.auth && !this.auth.state.creds.registered) {
        this.auth.state.creds.registered = true
        void this.auth.saveCreds().catch(() => {})
      }
      this.setSnapshot({ status: 'connected', me, qr: null, pairingCode: null, pairingPhone: null, error: null, closeInfo: null })
      console.log('[client] connected', this.accountId)
      await this.afterConnect(sock)
    }

    if (connection === 'close') {
      const closed = this.describeClose(lastDisconnect)
      const statusCode = closed.code
      console.warn('[client] connection closed', {
        accountId: this.accountId,
        code: statusCode,
        reason: closed.text,
        initiatedBy: closed.initiatedBy,
        attempt: this.reconnectAttempts + 1,
        loggingOut: this.loggingOut,
        manualClose: this.manualClose,
      })
      if (this.sock === sock) this.sock = null
      if (this.loggingOut) return
      if (loggedOut()) {
        // session invalidated on the phone
        await this.auth?.clearAll().catch(() => {})
        await this.db.wipeAll().catch(() => {})
        this.blocked.clear()
        this.presences.clear()
        this.syncProgress = { active: false }
        this.reconnectAttempts = 0
        this.setSnapshot({
          status: 'logged_out',
          me: null,
          qr: null,
          pairingCode: null,
          error: null,
          closeInfo: { code: statusCode, reason: '登录已失效，请重新扫码登录', attempt: 1, at: Date.now(), initiatedBy: closed.initiatedBy },
        })
        // immediately start a fresh login attempt so a QR is shown
        if (!this.manualClose) {
          this.manualClose = false
          this.scheduleReconnect(300)
        }
        return
      }
      this.endHistorySync()
      this.syncProgress = { active: false }
      if (this.manualClose) {
        this.setSnapshot({ status: 'idle', qr: null, pairingCode: null })
        return
      }
      // 403 (forbidden/banned) and 405 (client version too low) won't fix
      // themselves by reconnecting; surface the reason instead of spinning.
      if (statusCode === 403 || statusCode === 405) {
        this.setSnapshot({
          status: 'error',
          qr: null,
          pairingCode: null,
          error: `${closed.text}（${statusCode}）`,
          closeInfo: {
            code: statusCode,
            reason: closed.text,
            attempt: 1,
            at: Date.now(),
            initiatedBy: closed.initiatedBy,
          },
        })
        return
      }
      // Always keep trying: including 440 (connection replaced) — the other
      // connection may be a stale tab that is about to go away. Backoff with
      // jitter avoids reconnect storms when the network is flapping.
      const attempt = this.reconnectAttempts + 1
      this.reconnectAttempts = attempt
      const retryIn = statusCode === 515 ? 200 : Math.min(35000, Math.round(900 * Math.pow(1.7, Math.min(attempt - 1, 6)) + Math.random() * 3000))
      const closeInfo: ConnectionCloseInfo = {
        code: statusCode,
        reason: closed.text,
        attempt,
        at: Date.now(),
        retryAt: Date.now() + retryIn,
        initiatedBy: closed.initiatedBy,
      }
      let detail = closed.text
      if (statusCode === 440 && attempt > 3) {
        detail = '连接被其他页面替换（请只保留一个标签页）'
      }
      this.setSnapshot({
        status: 'connecting',
        qr: null,
        pairingCode: null,
        error: null,
        closeInfo: { ...closeInfo, reason: detail },
      })
      this.scheduleReconnect(retryIn)
    }
  }

  private async afterConnect(sock: any) {
    const releaseConnectWork = await afterConnectLimiter.acquire()
    try {
    // History sync starts asynchronously; the "syncing" banner only shows while
    // chunks are actually arriving (see touchHistorySync).
    this.syncProgress = { active: false, done: false }
    this.setSnapshot({})
    // own profile details
    const me = this.snapshot.me
    if (me) {
      try {
        const st = await sock.fetchStatus(me.jid)
        const about = st?.[0]?.status?.status
        if (about) {
          me.status = about
          await this.db.setMeta('me', me)
          this.setSnapshot({ me: { ...me } })
        }
      } catch (err) {
        console.warn('[client] fetch own status failed', err)
      }
      // Own push name: try locally known contacts first, then app-state critical_block
      if (!me.name) {
        this.refreshOwnNameFromContacts()
        if (!this.snapshot.me?.name) {
          try {
            void Promise.resolve(sock.resyncAppState?.(['critical_block'], false)).catch((err) =>
              console.warn('[client] resync critical_block failed', err?.message || err),
            )
          } catch {
            // ignore
          }
        }
      }
      void this.refreshOwnAvatar()
    }
    // blocklist
    try {
      const list = await sock.fetchBlocklist()
      this.blocked = new Set((list || []).filter(Boolean).map((j: string) => jidNormalize(j)))
      await this.db.setMeta('blocklist', [...this.blocked])
      this.events.emit('blocklist', [...this.blocked])
    } catch (err) {
      console.warn('[client] fetch blocklist failed', err)
    }
    // participating groups
    try {
      const groups = await sock.groupFetchAllParticipating()
      for (const g of Object.values(groups || {}) as any[]) {
        try {
          await this.db.upsertGroup(g)
        } catch {
          // ignore one bad group
        }
      }
      // refresh avatars for groups (and existing chats) in background
      void this.refreshAvatars()
    } catch (err) {
      console.warn('[client] groupFetchAllParticipating failed', err)
      void this.refreshAvatars()
    }
    // Sessions imported from the APP six-segment format carry no app-state sync
    // key. Reading the address-book collection makes the server patches reveal
    // the key id in use, which is then requested from the phone (see
    // onAppStateKeyMissing) so contact names and contact edits can sync.
    if (!this.auth?.state?.creds?.myAppStateKeyId) {
      try {
        void Promise.resolve(sock.resyncAppState?.(['critical_unblock_low'], false)).catch(() => {})
      } catch {
        // ignore
      }
    }
    // Restored accounts (e.g. credentials pulled from backend in a new browser)
    // need one explicit sync request for contacts, groups and chat history.
    void this.postConnectSync(sock)
    } finally {
      releaseConnectWork()
    }
  }

  private async postConnectSync(sock: any) {
    try {
      const pending = await this.db.getMeta<boolean>('waFullSyncPending')
      if (pending) {
        await new Promise((r) => setTimeout(r, 1800))
        if (this.sock === sock) await this.performFullWhatsAppSync(sock)
        return
      }
      const checked = await this.db.getMeta<boolean>('waAutoSyncChecked')
      if (checked) {
        void this.repairMissingMediaRaw(sock)
        return
      }
      await new Promise((r) => setTimeout(r, 12000))
      if (this.sock !== sock) return
      if (this.db.allChats().length > 0) {
        await this.db.setMeta('waAutoSyncChecked', true)
        void this.repairMissingMediaRaw(sock)
        return
      }
      await this.performFullWhatsAppSync(sock)
    } catch (err) {
      console.warn('[client] postConnectSync failed', err)
    }
  }

  /** Public entry to request a full WhatsApp sync now (used after merging restored chat metadata). */
  async triggerFullWhatsAppSync(): Promise<void> {
    const sock = this.sock
    if (!sock || this.snapshot.status !== 'connected') return
    try {
      await this.db.setMeta('waFullSyncPending', true)
      await this.performFullWhatsAppSync(sock)
    } catch (err) {
      console.warn('[client] triggerFullWhatsAppSync failed', err)
    }
  }

  /**
   * Re-fetch recent on-demand history for chats that have media messages
   * restored from backend backup without a downloadable raw payload.
   */
  private async repairMissingMediaRaw(sock: any) {
    try {
      const targets: string[] = []
      for (const chat of this.db.allChats()) {
        try {
          const list = await this.db.loadMessages(chat.jid)
          if (list.some((m: any) => m?.content?.media && !m?.raw?.message)) targets.push(chat.jid)
        } catch {
          // ignore
        }
      }
      if (!targets.length) return
      const last = await this.db.getMeta<number>('waRawRepairAt')
      if (last && Date.now() - last < 10 * 60 * 1000) return
      await this.db.setMeta('waRawRepairAt', Date.now())
      for (const jid of targets.slice(0, 50)) {
        if (this.sock !== sock) return
        try {
          await sock.fetchMessageHistory(50, { remoteJid: jid, fromMe: false, id: '0' }, Date.now())
        } catch {
          // ignore one chat
        }
        await new Promise((r) => setTimeout(r, 150))
      }
    } catch (err) {
      console.warn('[client] repairMissingMediaRaw failed', err)
    }
  }

  /**
   * Ask WhatsApp once for a fresh snapshot of contacts/app state and groups,
   * then pull recent on-demand history for known chats/contacts/groups.
   */
  private async performFullWhatsAppSync(sock: any) {
    const release = await fullSyncLimiter.acquire()
    try {
      await this.performFullWhatsAppSyncInner(sock)
    } finally {
      release()
    }
  }

  private async performFullWhatsAppSyncInner(sock: any) {
    try {
      console.log('[client] requesting full WhatsApp sync', this.accountId)
      // 1) Force a fresh app-state snapshot (contacts, archive/mute/pin chat state).
      try {
        const keys: any = (this.auth as any)?.state?.keys
        if (keys?.set) {
          await keys.set({
            'app-state-sync-version': {
              critical_unblock_low: null,
              critical_block: null,
              regular: null,
              regular_low: null,
              regular_high: null,
            },
          })
        }
        await Promise.resolve(
          sock.resyncAppState?.(['critical_unblock_low', 'critical_block', 'regular_low', 'regular_high', 'regular'], true),
        )
      } catch (err) {
        console.warn('[client] full sync app state failed', err)
      }
      if (this.sock !== sock) return

      // 2) All participating groups.
      try {
        const groups = await sock.groupFetchAllParticipating()
        for (const g of Object.values(groups || {}) as any[]) {
          try {
            await this.db.upsertGroup(g)
            const gj = jidNormalize(g?.id || g?.jid || '')
            if (gj && !this.db.getChat(gj)) {
              await this.db.upsertChat(gj, { type: 'group', name: g?.subject || '' })
            }
          } catch {
            // ignore one bad group
          }
        }
      } catch (err) {
        console.warn('[client] full sync groups failed', err)
      }
      if (this.sock !== sock) return

      // 3) On-demand recent history for chats, groups and saved contacts.
      const candidates = new Set<string>()
      const addCandidate = (jid?: string) => {
        const j = jidNormalize(jid || '')
        if (!j) return
        if (j === 'status@broadcast' || j.endsWith('@broadcast') || j.endsWith('@newsletter')) return
        candidates.add(j)
      }
      try {
        const chats = this.db
          .allChats()
          .slice()
          .sort((a, b) => (b.lastMsgAt || 0) - (a.lastMsgAt || 0))
        for (const c of chats) addCandidate(c.jid)
      } catch {
        // ignore
      }
      try {
        for (const g of this.db.allGroups()) addCandidate(g.jid)
      } catch {
        // ignore
      }
      try {
        for (const c of this.db.allContacts()) {
          if (String(c.jid || '').endsWith('@s.whatsapp.net')) addCandidate(c.jid)
        }
      } catch {
        // ignore
      }
      const list = [...candidates].slice(0, 150)
      for (const jid of list) {
        if (this.sock !== sock) return
        try {
          await sock.fetchMessageHistory(50, { remoteJid: jid, fromMe: false, id: '0' }, Date.now())
        } catch {
          // ignore failed chat request
        }
        await new Promise((r) => setTimeout(r, 120))
      }
      await new Promise((r) => setTimeout(r, 1200))
      await this.db.setMeta('waFullSyncPending', false)
      await this.db.setMeta('waAutoSyncChecked', true)
      await this.db.setMeta('waFullSyncAt', Date.now())
      console.log('[client] full WhatsApp sync requested', this.accountId, 'chats=', list.length)
      void this.refreshAvatars()
    } catch (err) {
      console.warn('[client] performFullWhatsAppSync failed', err)
    }
  }

  private async afterSync() {
    void this.refreshAvatars()
    void this.repairPlaceholderNames()
    // make sure group metadata is loaded for groups seen via history
    const sock = this.sock
    if (!sock) return
    for (const chat of this.db.allChats()) {
      if (chat.type === 'group' && !this.db.getGroup(chat.jid)) {
        try {
          const meta = await sock.groupMetadata(chat.jid)
          await this.db.upsertGroup(meta)
        } catch {
          // ignore
        }
      }
    }
    await this.db.repairChatNames().catch(() => {})
  }

  /**
   * After history sync: resolve chats that still show an identifier instead of
   * a name — fold LID chats whose phone-number mapping is now known, and take
   * the sender push name from stored messages for unnamed direct chats.
   */
  private async repairPlaceholderNames() {
    const sock = this.sock
    if (!sock) return
    await this.db.repairChatNames().catch(() => {})
    try {
      const mapping = sock.signalRepository?.lidMapping
      const lidChats = this.db.allChats().filter((c) => c.type === 'dm' && c.jid.endsWith('@lid'))
      if (mapping && typeof mapping.getPNsForLIDs === 'function' && lidChats.length) {
        const pairs = await mapping.getPNsForLIDs(lidChats.map((c) => c.jid)).catch(() => null)
        for (const pair of Array.isArray(pairs) ? pairs : []) {
          const lid = jidNormalize(pair?.lid || '')
          const phone = jidToPhone(pair?.pn || '')
          if (!lid.endsWith('@lid') || !phone) continue
          await this.db.upsertContact({ jid: `${phone}@s.whatsapp.net`, lid, phone })
        }
      }
    } catch (err) {
      console.warn('[client] LID mapping repair failed', err)
    }
    let scanned = 0
    for (const chat of this.db.allChats()) {
      if (this.sock !== sock) return
      if (chat.type !== 'dm' || !this.db.isPlaceholderChatName(chat)) continue
      if (++scanned > 300) break
      try {
        const senderName = await this.db.recentSenderName(chat.jid)
        if (senderName) await this.db.upsertChat(chat.jid, { notify: senderName })
      } catch {
        // ignore
      }
    }
  }

  // ------------------------------------------------------------------ avatars
  private async refreshOwnAvatar(force = false) {
    const sock = this.sock
    const me = this.snapshot.me
    if (!sock || !me) return
    try {
      const url = await sock.profilePictureUrl(me.jid, 'preview')
      if (url && url !== me.avatar) {
        this.setSnapshot({ me: { ...me, avatar: url } })
        const stored = (await this.db.getMeta<MeInfo>('me')) || me
        await this.db.setMeta('me', { ...stored, avatar: url })
      } else if (!url && me.avatar) {
        this.setSnapshot({ me: { ...me, avatar: null } })
      }
    } catch {
      // no avatar or offline
    }
  }

  private async invalidateAvatar(jid: string) {
    const chat = this.db.getChat(jid)
    if (chat) await this.db.updateChat(jid, { avatar: null, avatarFetchedAt: 0 })
    const contact = this.db.getContact(jid)
    if (contact) await this.db.upsertContact({ jid: contact.jid, avatar: null, avatarFetchedAt: 0 })
    void this.refreshAvatars()
  }

  async refreshAvatar(jid: string, force = true): Promise<string | null | undefined> {
    const sock = this.sock
    if (!sock) return undefined
    const chat = this.db.getChat(jid)
    const now = Date.now()
    if (!force && chat?.avatarFetchedAt && now - chat.avatarFetchedAt < 12 * 3600 * 1000) {
      return chat.avatar
    }
    try {
      const url = (await sock.profilePictureUrl(jid, 'preview')) || null
      if (chat) await this.db.updateChat(jid, { avatar: url, avatarFetchedAt: now })
      const contact = this.db.getContact(jid)
      if (contact) await this.db.upsertContact({ jid: contact.jid, avatar: url, avatarFetchedAt: now })
      if (jid === this.snapshot.me?.jid && this.snapshot.me) {
        this.setSnapshot({ me: { ...this.snapshot.me, avatar: url } })
      }
      return url
    } catch {
      if (chat && !chat.avatarFetchedAt) await this.db.updateChat(jid, { avatarFetchedAt: now })
      return chat?.avatar
    }
  }

  /** Full-size profile picture for the avatar viewer; falls back to the preview URL. */
  async getFullAvatar(jid: string, fallback?: string | null): Promise<string | null | undefined> {
    const sock = this.sock
    if (!sock) return fallback ?? undefined
    try {
      return (await sock.profilePictureUrl(jid, 'image', 15000)) || fallback || null
    } catch {
      return fallback ?? null
    }
  }

  /**
   * Lazy avatar loader for group message senders (participants generally have
   * no chat row, so refreshAvatars would never fetch theirs). Caches in the
   * contact record and de-duplicates concurrent requests.
   */
  async ensureAvatar(jid: string): Promise<string | null | undefined> {
    const sock = this.sock
    if (!sock || !jid) return undefined
    const norm = jidNormalize(jid)
    if (!norm) return undefined
    const c = this.db.getContact(norm) || this.db.findContactByLidOrPhone(norm)
    if (c?.avatar) return c.avatar
    const now = Date.now()
    if (c?.avatarFetchedAt && now - c.avatarFetchedAt < 12 * 3600 * 1000) return c.avatar ?? null
    const targetJid =
      c?.jid && c.jid.endsWith('@s.whatsapp.net')
        ? c.jid
        : c?.phone
          ? `${String(c.phone).replace(/\D/g, '')}@s.whatsapp.net`
          : norm
    const inflightKey = jidNormalize(targetJid)
    const existing = this.avatarInflight.get(inflightKey)
    if (existing) return existing
    const p = (async () => {
      try {
        const url = (await sock.profilePictureUrl(targetJid, 'preview', 10000)) || null
        await this.db.upsertContact({
          jid: c?.jid || norm,
          lid: c?.lid || (norm.endsWith('@lid') ? norm : undefined),
          phone: c?.phone,
          avatar: url,
          avatarFetchedAt: Date.now(),
        })
        return url
      } catch {
        try {
          await this.db.upsertContact({
            jid: c?.jid || norm,
            lid: c?.lid || (norm.endsWith('@lid') ? norm : undefined),
            phone: c?.phone,
            avatarFetchedAt: Date.now(),
          })
        } catch {
          // ignore
        }
        return null
      } finally {
        this.avatarInflight.delete(inflightKey)
      }
    })()
    this.avatarInflight.set(inflightKey, p)
    return p
  }

  private async refreshAvatars() {
    if (this.avatarJobRunning) return
    this.avatarJobRunning = true
    const sock = this.sock
    try {
      const now = Date.now()
      const targets = this.db
        .allChats()
        .filter((c) => c.type !== 'status' && c.type !== 'broadcast' && (!c.avatarFetchedAt || now - c.avatarFetchedAt > 24 * 3600 * 1000))
        .sort((a, b) => b.lastMsgAt - a.lastMsgAt)
        .slice(0, 150)
      for (const chat of targets) {
        if (this.sock !== sock) break
        await this.refreshAvatar(chat.jid, false)
        await new Promise((r) => setTimeout(r, 120))
      }
    } finally {
      this.avatarJobRunning = false
    }
  }

  // ------------------------------------------------------------------ incoming messages
  private currentAccountUid(): string {
    const me: any = this.snapshot.me || this.meFromSocket() || this.auth?.state?.creds?.me || null
    if (!me) return ''
    return accountUidFromMe({ phone: me.phone, jid: me.jid || me.id || '', lid: me.lid })
  }

  /** Report a new inbound direct conversation (来访 +1) to the backend. */
  private reportInboundFan(chatJid: string, pushname?: string) {
    const uid = this.currentAccountUid()
    if (!uid) return
    const c = this.db.getContact(chatJid)
    const contactId = contactIdFromJid(chatJid, c?.phone)
    if (!contactId) return
    const push = String(pushname || c?.notify || c?.name || '').trim()
    void reportPassiveFan({ uid, contactId, pushname: push === '~' ? '' : push }).catch((err) =>
      console.warn('[fan] report passive failed', err),
    )
  }

  /** Report a new outbound direct conversation/contact (主动圈粉 +1) to the backend. */
  private reportOutboundFan(chatJid: string, message?: string) {
    const uid = this.currentAccountUid()
    if (!uid) return
    const c = this.db.getContact(chatJid)
    const contactId = contactIdFromJid(chatJid, c?.phone)
    if (!contactId) return
    void reportActiveFan({ uid, contactId, message: message || '' }).catch((err) =>
      console.warn('[fan] report active failed', err),
    )
  }

  /** Append a compact diagnostic line to the in-page ring buffer (window.__WEBWS_LOGS__). */
  private diag(line: string) {
    try {
      const g: any = globalThis
      const logs: string[] = (g.__WEBWS_LOGS__ = g.__WEBWS_LOGS__ || [])
      logs.push(`${new Date().toISOString().slice(11, 19)} [wa] ${line}`)
      if (logs.length > 800) logs.splice(0, logs.length - 800)
    } catch {
      // ignore
    }
  }

  /**
   * Resolve a 1:1 remote JID to the canonical chat JID. For `@lid` addresses we
   * consult the contact mapping, Baileys' persisted LID↔PN repository and finally
   * a validated `remoteJidAlt` (never our own identity). This is essential for
   * messages synced from the primary phone, whose recipient can be LID-addressed
   * while the chat itself lives under the PN JID.
   */
  private async resolvePeerJid(remoteJid: string, msg: any, meJid: string): Promise<string> {
    const norm = jidNormalize(remoteJid)
    if (!norm.endsWith('@lid')) return norm
    const key = msg?.key || {}
    const meLid = jidNormalize(this.snapshot.me?.lid || '')
    const contact = this.db.findContactByLidOrPhone(norm)
    const contactPn = contact?.jid?.endsWith('@s.whatsapp.net')
      ? contact.jid
      : contact?.phone
        ? `${contact.phone}@s.whatsapp.net`
        : ''
    let repoPn = ''
    try {
      const lm = this.sock?.signalRepository?.lidMapping
      const pn = lm?.getPNForLID ? await lm.getPNForLID(norm) : undefined
      const n = jidNormalize(pn || '')
      if (n.endsWith('@s.whatsapp.net') && n !== meJid) repoPn = n
    } catch {
      // ignore
    }
    const alt = jidNormalize(key.remoteJidAlt || '')
    const altPn = alt.endsWith('@s.whatsapp.net') && alt !== meJid && alt !== meLid ? alt : ''
    const pn = contactPn || repoPn || altPn
    if (!pn) return norm
    if (!contact || contact.jid !== pn || contact.lid !== norm) {
      try {
        await this.db.upsertContact({ jid: pn, lid: norm, phone: jidUser(pn) })
      } catch {
        // ignore
      }
    }
    return pn
  }

  /** Resolve group-event stub participants (JIDs/phones from JSON params) to display names. */
  private makeStubNameResolver(chatJid?: string): (jid?: string, phone?: string) => string {
    const group = chatJid && jidIsGroup(chatJid) ? this.db.getGroup(chatJid) : undefined
    return (jid?: string, phone?: string): string => {
      const norm = jidNormalize(jid || '')
      const candidates: string[] = []
      if (norm) candidates.push(norm)
      if (phone) {
        const pn = `${phone}@s.whatsapp.net`
        if (!candidates.includes(pn)) candidates.push(pn)
      }
      if (group) {
        const p = group.participants.find(
          (pt) =>
            (pt.jid && candidates.includes(pt.jid)) ||
            (pt.lid && candidates.includes(pt.lid)) ||
            (phone && pt.phone === phone),
        )
        if (p) {
          const contact = this.db.getContact(p.jid) || (p.lid ? this.db.getContact(p.lid) : undefined)
          const name = p.name || p.notify || contact?.name || contact?.notify || contact?.username || contact?.verifiedName || ''
          if (name.trim()) return name.trim()
        }
      }
      for (const c of candidates) {
        const contact = this.db.getContact(c)
        const name = contact?.name || contact?.notify || contact?.username || contact?.verifiedName || ''
        if (name.trim()) return name.trim()
      }
      if (norm.endsWith('@lid')) {
        const c = this.db.findContactByLidOrPhone(norm)
        const name = c?.name || c?.notify || c?.username || c?.verifiedName || ''
        if (name.trim()) return name.trim()
      }
      return ''
    }
  }

  private async handleIncomingWA(msg: any, type: string) {
    const key = msg?.key
    if (!key?.remoteJid || !key.id) return
    if (key.fromMe && msg.pushName) this.applyOwnName(msg.pushName)
    // pin / unpin message notifications are not shown as bubbles; they update the chat's pinned banner
    const pinInfo = extractPinMessage(msg)
    if (pinInfo) {
      const remote = jidNormalize(key.remoteJid)
      if (!jidIsStatus(remote)) {
        const meJidForPin = this.snapshot.me?.jid || jidNormalize(this.sock?.user?.id)
        const chatJid =
          jidIsGroup(remote) || jidIsNewsletter(remote)
            ? await this.db.canonicalJid(remote, msg)
            : await this.resolvePeerJid(remote, msg, meJidForPin)
        const sender = key.fromMe ? meJidForPin : jidNormalize(key.participant || key.remoteJid || '')
        await this.applyIncomingPin(chatJid, pinInfo, sender)
      }
      return
    }
    const parsed = parseIncoming(msg, {
      resolveName: this.makeStubNameResolver(jidNormalize(key.remoteJid || '')),
    })
    if (parsed.action === 'ignore') {
      const outer = msg?.message
      this.diag(
        `ignore id=${key.id} remote=${key.remoteJid} alt=${key.remoteJidAlt || ''} fromMe=${!!key.fromMe} stub=${msg?.messageStubType ?? ''} keys=${outer && typeof outer === 'object' ? Object.keys(outer).join(',') : ''}`,
      )
      return
    }
    const meInfo = this.snapshot.me
    const meJid = meInfo?.jid || jidNormalize(this.sock?.user?.id)
    const remoteJidNorm = jidNormalize(key.remoteJid)
    const isStatus = jidIsStatus(remoteJidNorm)
    const isGroup = jidIsGroup(remoteJidNorm)
    const isNewsletter = jidIsNewsletter(remoteJidNorm)
    const fromMe = !!key.fromMe
    const isDirect = !isStatus && !isGroup && !isNewsletter
    const tsForStats = toNumber(msg.messageTimestamp) || Math.floor(Date.now() / 1000)
    const recentForStats = Math.abs(Math.floor(Date.now() / 1000) - tsForStats) < 120

    let chatJid: string
    if (isStatus) chatJid = 'status@broadcast'
    else if (isGroup || isNewsletter) chatJid = remoteJidNorm
    else chatJid = await this.resolvePeerJid(remoteJidNorm, msg, meJid)

    const senderJid = fromMe
      ? meJid
      : isStatus || isGroup
        ? jidNormalize(key.participant || key.participantAlt || '')
        : chatJid
    const ts = toNumber(msg.messageTimestamp) || Math.floor(Date.now() / 1000)

    if (parsed.action === 'reaction') {
      const sender = fromMe ? meJid : senderJid || chatJid
      if (parsed.targetId) await this.applyReaction(chatJid, parsed.targetId, sender, parsed.emoji || '', ts)
      return
    }
    if (parsed.action === 'revoke') {
      if (parsed.targetId) await this.applyRevoke(chatJid, parsed.targetId)
      return
    }

    if (parsed.action === 'ephemeral') {
      if (!isStatus) {
        await this.db.upsertChat(chatJid, { ephemeral: parsed.seconds || undefined })
        const content: MessageContent = {
          type: 'system',
          systemText:
            parsed.seconds > 0
              ? `Messages are set to disappear after ${formatDuration(parsed.seconds)}`
              : 'Disappearing messages were turned off',
        }
        const dto: MessageDTO = {
          id: `${chatJid}:${key.id}`,
          chatJid,
          msgId: key.id,
          fromMe,
          fromJid: fromMe ? meJid : senderJid,
          participant: isGroup ? (fromMe ? meJid : senderJid) : undefined,
          senderName: msg.pushName || undefined,
          ts,
          content,
          text: content.systemText || '',
          status: 0,
        }
        if (!(await this.db.findMessage(chatJid, key.id))) await this.db.putMessage(dto, { updateChat: false })
      }
      return
    }

    if (parsed.action !== 'message' && parsed.action !== 'system') return
    const content = parsed.content
    if (content.type === 'system' && !content.systemText) return

    const text = previewText(content) || parsed.text || ''

    // Enrich contacts from the sender's push name. LID-addressed senders (how
    // QR-linked accounts see most peers) are stored under their LID too, so a
    // chat gets a real display name before the phone-number mapping arrives.
    if (!fromMe && msg.pushName && senderJid && !isStatus && !isNewsletter) {
      const isLid = senderJid.endsWith('@lid')
      const known = this.db.getContact(senderJid) || (isLid ? this.db.findContactByLidOrPhone(senderJid) : undefined)
      if (!known || (!known.name && known.notify !== msg.pushName)) {
        try {
          await this.db.upsertContact({
            jid: senderJid,
            phone: jidToPhone(senderJid) || undefined,
            ...(isLid ? { lid: senderJid } : {}),
            notify: msg.pushName,
          })
        } catch {
          // ignore
        }
      }
    }

    // Determine whether this incoming direct message starts a brand-new conversation.
    // Baileys' chats.update event can run before messages.upsert and create a bare
    // placeholder chat row (lastMsgAt=0, no messages) for the same incoming message,
    // so a present chat row alone does not mean the conversation already existed.
    const priorChat = this.db.getChat(chatJid)
    const priorHasConversation =
      !!priorChat &&
      ((priorChat.lastMsgAt || 0) > 0 ||
        (this.db.getCachedMessages(chatJid)?.length || 0) > 0 ||
        !!priorChat.lastMsgText)
    const isNewInbound =
      isDirect && !fromMe && !priorHasConversation && (type === 'notify' || (type === 'append' && recentForStats))

    // ensure chat row exists (direct chats take their name from the contact / push name)
    let chat = priorChat
    const pushName = !fromMe && !isStatus && !isNewsletter ? msg.pushName || '' : ''
    if (!chat) {
      const initialName =
        chatJid === 'status@broadcast' ? 'Status' : isGroup ? this.db.getGroup(chatJid)?.subject || '' : pushName
      chat = await this.db.upsertChat(chatJid, { type: chatTypeOf(chatJid), name: initialName })
    } else if (chat.type === 'dm' && pushName && chat.notify !== pushName) {
      // a changed push name re-names chats that have no address-book name
      await this.db.upsertChat(chatJid, { notify: pushName })
      chat = this.db.getChat(chatJid) || chat
    }

    const senderName = fromMe
      ? meInfo?.name || undefined
      : msg.pushName || (isGroup || isStatus ? contactDisplayName(this.db.getContact(senderJid)) || undefined : undefined)

    const existing = await this.db.findMessage(chatJid, key.id)
    if (existing) {
      // A placeholder stub (e.g. "Waiting for this message" from a failed/retried
      // decryption or a placeholder-resend) can later be replaced by the real
      // decrypted message with the same id — swap in the real content.
      const wasPlaceholder = existing.content.type === 'system' && content.type !== 'system'
      if (wasPlaceholder) {
        await this.db.updateMessage(existing.chatJid, existing.msgId, {
          content,
          text,
          raw: sanitizeRaw(msg, ts),
          status: toNumber(msg.status) || existing.status || (fromMe ? 2 : 0),
          senderName: senderName || existing.senderName,
        })
        this.diag(`placeholder->content id=${key.id} chat=${chatJid} type=${content.type}`)
        return
      }
      // history/offline duplicate: merge quietly
      const needsUpdate = existing.raw === undefined && msg.message
      if (needsUpdate) {
        await this.db.updateMessage(existing.chatJid, existing.msgId, { raw: sanitizeRaw(msg, ts) }, false)
      }
      this.diag(`duplicate id=${key.id} chat=${chatJid} fromMe=${fromMe} type=${existing.content.type}`)
      return
    }
    if (isNewInbound) {
      const gk = `${chatJid}:${key.id}`
      if (!this.growthSeen.has(gk)) {
        this.growthSeen.add(gk)
        if (this.growthSeen.size > 800) {
          const first = this.growthSeen.values().next().value
          if (first) this.growthSeen.delete(first)
        }
        void this.db.recordGrowth('inbound').catch(() => {})
        this.reportInboundFan(chatJid, msg.pushName)
        this.diag(`growth inbound +1 chat=${chatJid}`)
      }
    }
    this.diag(`store id=${key.id} chat=${chatJid} fromMe=${fromMe} type=${content.type} action=${parsed.action}`)

    const dto: MessageDTO = {
      id: `${chatJid}:${key.id}`,
      chatJid,
      msgId: key.id,
      fromMe,
      fromJid: fromMe ? meJid : senderJid || chatJid,
      participant: isGroup || isStatus ? (fromMe ? meJid : senderJid) : undefined,
      senderName: senderName || undefined,
      ts,
      content,
      text,
      status: toNumber(msg.status) || (fromMe ? 2 : 0),
      raw: sanitizeRaw(msg, ts),
    }
    if (Array.isArray(msg.reactions) && msg.reactions.length) {
      dto.reactions = msg.reactions
        .map((r: any) => ({
          sender: this.senderFromReaction(r, { fromMe: r.key?.fromMe, remoteJid: key.remoteJid }),
          emoji: r.text || '',
        }))
        .filter((r: any) => r.emoji)
    }

    await this.db.putMessage(dto)

    // Join-approval request events (stub 172) — refresh the pending request list.
    if (isGroup && toNumber(msg.messageStubType) === 172) {
      void this.fetchGroupJoinRequests(chatJid).catch(() => {})
    }

    const recent = Math.abs(Math.floor(Date.now() / 1000) - ts) < 90
    if (!fromMe && !isStatus && (type === 'notify' || (type === 'append' && recent))) {
      if (this.isActivelyViewingChat(chatJid)) {
        void this.markRead(chatJid, [dto])
      } else {
        await this.db.incrementUnread(chatJid)
      }
      // Emit for active chats as well: the store decides whether to beep and
      // whether a desktop notification is needed (hidden/other chat/muted).
      this.events.emit('notify', dto)
    }
  }

  /**
   * Official WhatsApp only sends read receipts for a chat when that chat is
   * open AND the page is actually visible and focused. If the window is hidden
   * or another app/tab has focus, incoming messages must stay unread until the
   * user returns. The store calls markRead on focus/visibility change then.
   */
  private isActivelyViewingChat(chatJid: string): boolean {
    if (!this.db.isActiveChat(chatJid)) return false
    try {
      if (typeof document !== 'undefined') {
        if (document.visibilityState && document.visibilityState !== 'visible') return false
        if (typeof document.hasFocus === 'function' && !document.hasFocus()) return false
      }
    } catch {
      // ignore
    }
    return true
  }

  private senderFromReaction(reaction: any, fallbackKey: any): string {
    const k = reaction?.key || {}
    if (k.fromMe) return this.snapshot.me?.jid || 'me'
    const p = jidNormalize(k.participant || k.participantAlt || '')
    if (p) return p
    const jid = jidNormalize(k.remoteJid || fallbackKey?.remoteJid || '')
    return jid
  }

  private async applyReaction(chatJid: string, targetId: string, sender: string, emoji: string, ts?: number) {
    const target = await this.db.findMessageByMsgId(targetId, chatJid)
    if (!target) return
    const senderNorm = jidNormalize(sender) || sender
    const reactions = (target.reactions || []).filter((r) => jidNormalize(r.sender) !== senderNorm)
    if (emoji) reactions.push({ sender: senderNorm, emoji, ts: ts || Math.floor(Date.now() / 1000) })
    await this.db.updateMessage(target.chatJid, target.msgId, { reactions })
  }

  private async applyRevoke(targetChat: string, targetId: string) {
    const target = await this.db.findMessageByMsgId(targetId, targetChat)
    if (!target || target.revoked) return
    await this.db.updateMessage(target.chatJid, target.msgId, { revoked: true })
  }

  private async onMessagesUpdate(updates: any[]) {
    const B = this.B!
    const meJid = this.snapshot.me?.jid || ''
    for (const u of updates || []) {
      const key = u?.key
      const upd = u?.update || {}
      if (!key?.remoteJid || !key.id) continue
      const remote = jidNormalize(key.remoteJid)
      const chatJid = remote === 'status@broadcast' ? remote : await this.db.canonicalJid(remote, { key })

      // revoked message
      if (upd.messageStubType === REVOKED_STUB || (upd.message === null && upd.messageStubType === REVOKED_STUB)) {
        await this.applyRevoke(chatJid, key.id)
        continue
      }

      // edited message
      if (upd.message?.editedMessage?.message) {
        const parsed = parseEditedContent(upd.message)
        if (parsed) {
          const target = await this.db.findMessage(chatJid, key.id)
          if (target) {
            const newContent: MessageContent = { ...parsed.content, isEdited: true, quoted: parsed.content.quoted || target.content.quoted }
            await this.db.updateMessage(target.chatJid, target.msgId, {
              content: newContent,
              text: previewText(newContent) || parsed.text,
              editedAt: toNumber(upd.messageTimestamp) || Math.floor(Date.now() / 1000),
            })
          }
        }
      }

      // status ticks
      if (upd.status !== undefined) {
        const st = toNumber(upd.status)
        if (st > 0 && st <= 5) {
          let target = await this.db.findMessage(chatJid, key.id)
          // Receipts for messages authored on another own device (e.g. the primary
          // phone) can carry a different (LID/PN) chat form than where we stored
          // the message — fall back to the globally unique message id.
          if (!target) target = await this.db.findMessageByMsgId(key.id)
          if (target && target.fromMe && st > (target.status || 0)) {
            await this.db.updateMessage(target.chatJid, target.msgId, { status: st })
            this.diag(`status id=${key.id} chat=${target.chatJid} remote=${remote} -> ${st}`)
          } else if (!target) {
            this.diag(`status-miss id=${key.id} remote=${remote} st=${st}`)
          }
        }
      }

      // poll votes
      if (Array.isArray(upd.pollUpdates) && upd.pollUpdates.length) {
        const target = await this.db.findMessage(chatJid, key.id)
        if (target?.content.poll && target.raw?.message) {
          try {
            const prev: any[] = [...(target.content.poll.updates || [])]
            for (const nu of upd.pollUpdates) {
              const author = B.getKeyAuthor ? B.getKeyAuthor(nu.pollUpdateMessageKey, meJid) : nu.pollUpdateMessageKey?.participant || nu.pollUpdateMessageKey?.remoteJid || ''
              const filtered = prev.filter((p) => (B.getKeyAuthor ? B.getKeyAuthor(p.pollUpdateMessageKey, meJid) : p.pollUpdateMessageKey?.participant || p.pollUpdateMessageKey?.remoteJid || '') !== author)
              filtered.push(nu)
              prev.length = 0
              prev.push(...filtered)
            }
            const votes = B.getAggregateVotesInPollMessage({ message: target.raw.message, pollUpdates: prev }, meJid)
            const poll = { ...target.content.poll, updates: prev, votes }
            await this.db.updateMessage(target.chatJid, target.msgId, { content: { ...target.content, poll } })
          } catch (err) {
            console.warn('[client] poll aggregate failed', err)
          }
        }
      }
    }
  }

  private async onReceipts(items: any[]) {
    for (const item of items || []) {
      const key = item?.key
      const receipt = item?.receipt
      if (!key?.remoteJid || !key.id || !receipt) continue
      const remote = jidNormalize(key.remoteJid)
      const chatJid = remote === 'status@broadcast' ? remote : await this.db.canonicalJid(remote, { key })
      let target = await this.db.findMessage(chatJid, key.id)
      // See onMessagesUpdate: receipts may reference a different chat form (LID/PN).
      if (!target) target = await this.db.findMessageByMsgId(key.id)
      if (!target) {
        this.diag(`receipt-miss id=${key.id} remote=${remote}`)
        continue
      }
      const user = jidNormalize(receipt.userJid || '') || 'peer'
      const receipts = { ...(target.receipts || {}) }
      const cur = { ...(receipts[user] || {}) }
      let derived = 0
      if (toNumber(receipt.receiptTimestamp)) {
        cur.delivered = toNumber(receipt.receiptTimestamp)
        derived = Math.max(derived, 3)
      }
      if (toNumber(receipt.readTimestamp)) {
        cur.read = toNumber(receipt.readTimestamp)
        derived = Math.max(derived, 4)
      }
      if (toNumber(receipt.playedTimestamp)) {
        cur.played = toNumber(receipt.playedTimestamp)
        derived = Math.max(derived, 5)
      }
      if (!derived) continue
      receipts[user] = cur
      const status = Math.max(target.status || 0, derived)
      await this.db.updateMessage(target.chatJid, target.msgId, { receipts, status })
      this.diag(`receipt id=${key.id} chat=${target.chatJid} -> ${status}`)
    }
  }

  private async onPresence(data: any) {
    if (!data?.id) return
    const outerJid = jidNormalize(data.id)
    const chatJid = await this.db.canonicalJid(outerJid)
    const isGroupPresence = jidIsGroup(outerJid)
    const presences = data.presences || {}
    let groupTyping = false
    for (const pjid of Object.keys(presences)) {
      const info = presences[pjid] || {}
      const jid = jidNormalize(pjid)
      let mapped = jid === outerJid ? chatJid : jid
      // Presence/chatstate stanzas may carry the peer's LID while the chat is
      // stored under its PN (or vice versa) — always map to the canonical chat.
      if (mapped.endsWith('@lid')) {
        const canon = await this.db.canonicalJid(mapped)
        if (canon && canon !== mapped) mapped = canon
      }
      const lastKnownPresence = info.lastKnownPresence || 'unavailable'
      const lastSeen = toNumber(info.lastSeen) || undefined
      this.presences.set(mapped, { presence: lastKnownPresence, lastSeen })
      if (lastKnownPresence === 'composing' || lastKnownPresence === 'recording') groupTyping = true
      this.diag(`presence-in id=${data.id} pjid=${pjid} mapped=${mapped} state=${lastKnownPresence}`)
      this.events.emit('presence', { jid: mapped, presence: lastKnownPresence, lastSeen })
    }
    if (isGroupPresence) {
      // Group chatstate updates are keyed by participant; mirror the latest
      // typing state onto the group JID so the chat header/list can show it.
      const state = groupTyping ? 'composing' : 'available'
      this.events.emit('presence', { jid: chatJid, presence: state })
    }
  }

  private async onCalls(calls: any[]) {
    for (const c of calls || []) {
      const call = c?.call || c
      if (!call?.id) continue
      const chatJid = await this.db.canonicalJid(jidNormalize(call.chatId || call.from || ''))
      if (!chatJid) continue
      const ts = Math.floor((call.date ? new Date(call.date).getTime() : Date.now()) / 1000)
      const status = call.status
      if (!['timeout', 'reject', 'terminate', 'accept', 'offer'].includes(status)) continue
      const missed = status === 'timeout' || status === 'reject'
      const content: MessageContent = { type: 'call', call: { isVideo: !!call.isVideo, missed }, text: missed ? (call.isVideo ? 'Missed video call' : 'Missed voice call') : call.isVideo ? 'Video call' : 'Voice call' }
      const existing = await this.db.findMessage(chatJid, call.id)
      if (!this.db.getChat(chatJid)) await this.db.upsertChat(chatJid, { type: chatTypeOf(chatJid) })
      const dto: MessageDTO = {
        id: `${chatJid}:${call.id}`,
        chatJid,
        msgId: call.id,
        fromMe: false,
        fromJid: jidNormalize(call.from || chatJid),
        participant: jidIsGroup(chatJid) ? jidNormalize(call.from || '') : undefined,
        ts,
        content,
        text: content.call?.missed ? (call.isVideo ? 'Missed video call' : 'Missed voice call') : call.isVideo ? 'Video call' : 'Voice call',
        status: 0,
        raw: existing?.raw,
      }
      await this.db.putMessage(dto)
      this.events.emit('call', { ...call, chatJid })
    }
  }

  // ------------------------------------------------------------------ calls
  /**
   * Takes ownership of `<call>` stanzas. Baileys 7.2 lets a hook decide who acks
   * each one, so the engine can send its typed acks. The engine itself is only
   * created when a stanza actually arrives (or a call is placed), which is when
   * the 4 MB WASM module gets fetched.
   */
  private installCallTap(sock: any) {
    if (typeof sock.setCallStanzaHandler !== 'function') return
    const B = this.B
    void preloadVoip().catch((err) => this.diag(`voip-preload-failed ${String(err?.message || err).slice(0, 120)}`))
    sock.setCallStanzaHandler((node: any) => {
      if (this.sock !== sock) return undefined
      if (!this.calls) {
        const voip = getVoip()
        if (!voip || !B?.encodeBinaryNode) return undefined
        try {
          const created = createSocketCallsWithStanza(
            this.accountId,
            sock,
            (n) => B.encodeBinaryNode(n),
            node,
            (event) => this.events.emit('call:event', event),
            (line) => this.diag(line),
          )
          this.calls = created.calls
          return created.decision
        } catch (err: any) {
          this.diag(`voip-create-failed ${String(err?.message || err).slice(0, 160)}`)
          return undefined
        }
      }
      // The manager installs its own tap when created; this handler is replaced by then.
      return undefined
    })
  }

  /** Makes sure the call engine exists for the current socket. */
  private async ensureCalls(): Promise<SocketCalls> {
    let calls = this.calls
    if (!calls) {
      const sock = this.sock
      if (!sock) throw new Error('账号尚未连接')
      const voip = await preloadVoip()
      if (this.sock !== sock) throw new Error('账号连接已断开，请重试')
      if (this.calls) return this.calls
      calls = new SocketCalls(this.accountId, sock, voip, (event) => this.events.emit('call:event', event), (line) => this.diag(line))
      this.calls = calls
    }
    return calls
  }

  /** Calls a peer (PN or LID user jid); `video` starts a video call. */
  async placeCall(peerJid: string, video: boolean): Promise<{ callId: string }> {
    const calls = await this.ensureCalls()
    const call = await calls.place(peerJid, video)
    this.diag(`call-place id=${call.id} video=${video}`)
    return { callId: call.id }
  }

  /** Answers a ringing call; `video` answers a video call with video. */
  async acceptCall(callId: string, video: boolean): Promise<{ callId: string }> {
    const calls = await this.ensureCalls()
    const call = await calls.accept(callId, video)
    this.diag(`call-accept id=${call.id} video=${video}`)
    return { callId: call.id }
  }

  /** Declines a ringing call on every device. */
  async declineCall(callId: string): Promise<void> {
    const calls = this.calls
    const offer = calls?.getOffer(callId)
    await this.rejectCall(callId, offer?.from || '')
  }

  getSocketCalls(): SocketCalls | null {
    return this.calls
  }

  /**
   * True for a session logged in as a phone (imported APP sessions), as opposed to a
   * QR-linked companion. Call signalling differs between the two: see withPhoneCallIdentity.
   */
  usesPhoneIdentity(): boolean {
    return !this.sock?.authState?.creds?.account
  }

  /** Loads the call engine for the current socket without placing a call (settings self-test). */
  async loadCallEngine(): Promise<{ ok: true }> {
    const calls = await this.ensureCalls()
    await (calls.manager as any).ready
    return { ok: true }
  }

  /** Marks the chat's call-log entry for `callId` as a missed call. */
  private async markCallLogMissed(callId: string) {
    try {
      const existing = await this.db.findMessageByMsgId(callId)
      if (existing && existing.content.type === 'call') {
        const isVideo = !!existing.content.call?.isVideo
        const text = isVideo ? 'Missed video call' : 'Missed voice call'
        const content: MessageContent = {
          ...existing.content,
          call: { ...existing.content.call, missed: true },
          text,
        }
        await this.db.putMessage({ ...existing, content, text })
      }
    } catch {
      // best effort
    }
  }

  /**
   * Actively reject/hang up an incoming call. Sends WhatsApp's call reject
   * stanza to the caller and updates the local call log to a missed call.
   */
  async rejectCall(callId: string, callFrom: string) {
    if (!callId) return
    const sock = this.sock
    if (!sock) throw new Error('账号尚未连接')
    // With the call engine up, let it decline so its own state stays consistent.
    if (this.calls && this.calls.getOffer(callId)) {
      const offer = this.calls.getOffer(callId)!
      await this.calls.reject(callId, callFrom || offer.from, offer.caller)
      this.diag(`call-reject id=${callId} from=${callFrom} via=engine`)
      await this.markCallLogMissed(callId)
      this.events.emit('call', { id: callId, from: callFrom, status: 'reject' })
      return
    }
    try {
      await sock.rejectCall(callId, callFrom)
      this.diag(`call-reject id=${callId} from=${callFrom}`)
    } catch (err: any) {
      this.diag(`call-reject-fail id=${callId} err=${String(err?.message || err)}`)
      throw err
    }
    try {
      const existing = await this.db.findMessageByMsgId(callId)
      if (existing && existing.content.type === 'call') {
        const isVideo = !!existing.content.call?.isVideo
        const text = isVideo ? 'Missed video call' : 'Missed voice call'
        const content: MessageContent = {
          ...existing.content,
          call: { ...existing.content.call, missed: true },
          text,
        }
        await this.db.updateMessage(existing.chatJid, existing.msgId, { content, text })
      }
    } catch {
      // ignore local log update failure
    }
    this.events.emit('call', { id: callId, from: callFrom, status: 'reject' })
  }

  private async handleConversation(conv: any) {
    let normalizedConv = conv
    try {
      const cid = conv?.id ? jidNormalize(conv.id) : ''
      if (cid.endsWith('@lid')) {
        const meJid = this.snapshot.me?.jid || jidNormalize(this.sock?.user?.id)
        const lastKey = conv?.lastMessage?.key || {}
        const keyHint = {
          remoteJidAlt: lastKey.remoteJidAlt || conv?.remoteJidAlt || '',
          participantAlt: lastKey.participantAlt || '',
        }
        const pn = await this.resolvePeerJid(cid, { key: keyHint }, meJid)
        if (pn && pn !== cid) normalizedConv = { ...conv, id: pn }
      }
    } catch {
      // keep original
    }
    try {
      // Live chats.upsert/update events precede messages.upsert for the same
      // message. Applying their per-message unreadCount here and then incrementing
      // again in handleIncomingWA would double-count (one message showing unread=2).
      await this.db.applyConversation(normalizedConv, { ignoreUnread: true })
    } catch (err) {
      console.warn('[client] applyConversation failed', err)
    }
    if (conv?.lastMessage) {
      try {
        await this.handleIncomingWA(
          { ...conv.lastMessage, messageTimestamp: conv.lastMessage.messageTimestamp || conv.lastMessageRecvTimestamp },
          'append',
        )
      } catch (err) {
        console.warn('[client] conv.lastMessage ingest failed', err)
      }
    }
  }

  private async onHistorySet(data: any) {
    const { chats = [], contacts = [], messages = [], progress, isLatest } = data || {}
    this.touchHistorySync(typeof progress === 'number' ? progress : null)

    for (const c of contacts) {
      try {
        await this.db.upsertContactFromBaileys(c)
      } catch {
        // skip bad contact
      }
    }

    for (const conv of chats) {
      try {
        await this.db.applyConversation(conv)
      } catch {
        // skip bad conv
      }
    }
    this.refreshOwnNameFromContacts()

    const meInfo = this.snapshot.me
    const meJid = meInfo?.jid || jidNormalize(this.sock?.user?.id)
    const dtos: MessageDTO[] = []
    const revokes: Array<{ chatJid: string; targetId: string }> = []
    for (const wm of messages) {
      try {
        if (wm?.key?.fromMe && wm.pushName) this.applyOwnName(wm.pushName)
        const histPin = extractPinMessage(wm)
        if (histPin) {
          const remote = jidNormalize(wm.key?.remoteJid)
          if (remote && !jidIsStatus(remote)) {
            const chatJid = await this.db.canonicalJid(remote, wm)
            const sender = wm.key?.fromMe ? meJid : jidNormalize(wm.key?.participant || wm.key?.remoteJid || '')
            await this.applyIncomingPin(chatJid, histPin, sender)
          }
          continue
        }
        const dto = this.dtoFromHistoryMessage(wm, meJid)
        if (dto === 'revoke') {
          const key = wm.key
          const parsed = parseIncoming(wm, {
            resolveName: this.makeStubNameResolver(jidNormalize(wm.key?.remoteJid || '')),
          })
          if (parsed.action === 'revoke' && parsed.targetId) {
            const remote = jidNormalize(key.remoteJid)
            const chatJid = remote === 'status@broadcast' ? remote : jidNormalize(key.remoteJidAlt && remote.endsWith('@lid') ? key.remoteJidAlt : remote)
            revokes.push({ chatJid, targetId: parsed.targetId })
          }
        } else if (dto) {
          dtos.push(dto)
        }
      } catch (err) {
        console.warn('[client] history message parse failed', err)
      }
    }
    if (dtos.length) await this.db.bulkIngest(dtos)
    for (const r of revokes) {
      try {
        await this.applyRevoke(r.chatJid, r.targetId)
      } catch {
        // ignore
      }
    }

    // update chat previews / names from freshly ingested messages
    const latest = new Map<string, MessageDTO>()
    for (const d of dtos) {
      if (d.chatJid === 'status@broadcast' || d.content.type === 'system') continue
      const cur = latest.get(d.chatJid)
      if (!cur || d.ts >= cur.ts) latest.set(d.chatJid, d)
    }
    for (const [chatJid, m] of latest) {
      const chat = this.db.getChat(chatJid)
      if (!chat) {
        const c = this.db.getContact(chatJid)
        await this.db.upsertChat(chatJid, { type: chatTypeOf(chatJid), name: c ? contactDisplayName(c) : undefined })
      }
      const cur = this.db.getChat(chatJid)
      if (cur && m.ts >= (cur.lastMsgAt || 0)) {
        await this.db.updateChat(chatJid, {
          lastMsgAt: m.ts,
          lastMsgText: m.revoked ? `${m.text || previewText(m.content) || '此消息' }（已删除）` : m.text || previewText(m.content),
          lastMsgFromMe: m.fromMe,
          lastMsgType: m.content.type,
          lastMsgSender: m.participant || m.fromJid,
        })
      }
    }

    // ensure chats referenced by conversations with lastMessage show previews
    for (const conv of chats) {
      if (conv.lastMessage) {
        try {
          // 'history' type: store the message without re-incrementing unread or
          // firing live notification/growth counters (history sync already applied them).
          await this.handleIncomingWA({ ...conv.lastMessage, messageTimestamp: conv.lastMessage.messageTimestamp || conv.lastMessageRecvTimestamp }, 'history')
        } catch {
          // ignore
        }
      }
    }

    this.touchHistorySync(typeof progress === 'number' ? progress : null)
    if (isLatest) {
      // latest chunk received; history sync is winding down
    }
  }

  private dtoFromHistoryMessage(wm: any, meJid: string): MessageDTO | 'revoke' | null {
    const key = wm?.key
    if (!key?.remoteJid || !key.id) return null
    const parsed = parseIncoming(wm, {
      resolveName: this.makeStubNameResolver(jidNormalize(wm?.key?.remoteJid || '')),
    })
    if (parsed.action === 'ignore') return null
    if (parsed.action === 'reaction') return null
    if (parsed.action === 'revoke') return 'revoke'
    if (parsed.action === 'ephemeral') {
      return null
    }
    if (parsed.action !== 'message' && parsed.action !== 'system') return null
    const content = parsed.content
    if (content.type === 'system' && !content.systemText) return null

    const remoteNorm = jidNormalize(key.remoteJid)
    const isStatus = jidIsStatus(remoteNorm)
    const isGroup = jidIsGroup(remoteNorm)
    const isNewsletter = jidIsNewsletter(remoteNorm)
    const fromMe = !!key.fromMe
    let chatJid: string
    if (isStatus) chatJid = 'status@broadcast'
    else if (isGroup || isNewsletter) chatJid = remoteNorm
    else if (remoteNorm.endsWith('@lid')) {
      const alt = key.remoteJidAlt ? jidNormalize(key.remoteJidAlt) : ''
      const contact = this.db.getContact(remoteNorm)
      chatJid = (alt && alt.endsWith('@s.whatsapp.net') && alt) || (contact?.jid?.endsWith('@s.whatsapp.net') ? contact.jid : '') || (contact?.phone ? `${contact.phone}@s.whatsapp.net` : '') || remoteNorm
    } else chatJid = remoteNorm

    const senderJid = fromMe ? meJid : isStatus || isGroup ? jidNormalize(key.participant || key.participantAlt || '') || chatJid : chatJid
    const ts = toNumber(wm.messageTimestamp) || 0
    const dto: MessageDTO = {
      id: `${chatJid}:${key.id}`,
      chatJid,
      msgId: key.id,
      fromMe,
      fromJid: fromMe ? meJid : senderJid,
      participant: isGroup || isStatus ? (fromMe ? meJid : senderJid) : undefined,
      senderName: wm.pushName || undefined,
      ts,
      content,
      text: previewText(content) || parsed.text || '',
      status: toNumber(wm.status) || (fromMe ? 3 : 0),
      raw: sanitizeRaw(wm, ts),
    }
    if (Array.isArray(wm.reactions) && wm.reactions.length) {
      const rs = wm.reactions
        .map((r: any) => ({ sender: this.senderFromReaction(r, key), emoji: r.text || '' }))
        .filter((r: any) => r.emoji)
      if (rs.length) dto.reactions = rs
    }
    return dto
  }

  // ------------------------------------------------------------------ outgoing: read/typing/chat actions
  setActiveChat(jid: string | null) {
    this.db.setActiveChat(jid)
    if (jid) {
      void this.subscribePresence(jid)
      void this.markRead(jid)
    }
  }

  async markRead(chatJid: string, specific?: MessageDTO[]) {
    const sock = this.sock
    if (!sock) return
    const chat = this.db.getChat(chatJid)
    let incoming: MessageDTO[]
    if (specific) incoming = specific.filter((m) => !m.fromMe && !m.revoked)
    else {
      const msgs = await this.db.loadMessages(chatJid)
      const need = Math.max(chat?.unread || 0, 1)
      incoming = msgs.filter((m) => !m.fromMe && m.content.type !== 'system' && m.content.type !== 'call').slice(-Math.min(need, 100))
    }
    if (!incoming.length) {
      await this.db.clearUnread(chatJid).catch(() => {})
      return
    }
    const keys = incoming.map((m) => this.keyForMessage(m))
    try {
      await sock.readMessages(keys)
    } catch (err) {
      console.warn('[client] readMessages failed', err)
    }
    await this.db.clearUnread(chatJid)
  }

  private keyForMessage(m: MessageDTO): any {
    if (m.raw?.key) return m.raw.key
    const key: any = { remoteJid: m.chatJid, fromMe: m.fromMe, id: m.msgId }
    if (m.participant) key.participant = m.participant
    return key
  }

  private async resolveLidForPn(pnJid: string): Promise<string> {
    try {
      const norm = jidNormalize(pnJid)
      if (!norm.endsWith('@s.whatsapp.net')) return ''
      const lm = this.sock?.signalRepository?.lidMapping
      if (!lm?.getLIDForPN) return ''
      const lid = await lm.getLIDForPN(norm)
      const n = jidNormalize(lid || '')
      return n.endsWith('@lid') ? n : ''
    } catch {
      return ''
    }
  }

  async subscribePresence(jid: string) {
    try {
      if (!this.sock) return
      // Subscribe under the canonical JID plus the peer's LID when known:
      // WhatsApp routes some presence updates by LID only.
      const targets = new Set<string>()
      const norm = jidNormalize(jid)
      if (norm) targets.add(norm)
      const contact = this.db.getContact(norm) || this.db.findContactByLidOrPhone(norm)
      let lid = contact?.lid ? jidNormalize(contact.lid) : ''
      if (!lid && (norm.endsWith('@s.whatsapp.net') || contact?.phone)) {
        lid =
          (await this.resolveLidForPn(norm.endsWith('@s.whatsapp.net') ? norm : `${contact?.phone}@s.whatsapp.net`)) || ''
        if (lid) {
          try {
            await this.db.upsertContact({
              jid: norm.endsWith('@s.whatsapp.net') ? norm : `${contact?.phone}@s.whatsapp.net`,
              lid,
              phone: contact?.phone || jidUser(norm),
            })
          } catch {
            // ignore
          }
        }
      }
      if (lid) targets.add(lid)
      if (norm.endsWith('@lid')) {
        if (contact?.jid?.endsWith('@s.whatsapp.net')) targets.add(jidNormalize(contact.jid))
        else if (contact?.phone) targets.add(`${contact.phone}@s.whatsapp.net`)
      }
      for (const t of targets) {
        if (!t || t === 'status@broadcast' || t.endsWith('@newsletter')) continue
        try {
          await this.sock.presenceSubscribe(t)
          this.diag(`presence-subscribe to=${t} ok`)
        } catch (err: any) {
          this.diag(`presence-subscribe to=${t} err=${String(err?.message || err)}`)
        }
      }
    } catch (err: any) {
      this.diag(`presence-subscribe err=${String(err?.message || err)}`)
    }
  }

  async sendPresence(state: 'available' | 'unavailable') {
    try {
      if (!this.sock) return
      const me = this.auth?.state.creds?.me
      if ((state === 'available' || state === 'unavailable') && !me?.name) {
        // Baileys silently drops presence updates when push name is missing;
        // fall back to a placeholder so we still appear online.
        me.name = this.snapshot.me?.name || '~'
      }
      await this.sock.sendPresenceUpdate(state)
      this.diag(`presence-send state=${state} name=${me?.name || ''}`)
    } catch (err: any) {
      this.diag(`presence-send state=${state} err=${String(err?.message || err)}`)
    }
  }

  async sendTyping(chatJid: string, state: 'composing' | 'paused' | 'recording') {
    try {
      if (!this.sock) return
      // Chatstate must use the same addressing mode as the chat (LID when the
      // conversation is LID-addressed); sending from the wrong namespace is
      // silently ignored by WhatsApp.
      const norm = jidNormalize(chatJid)
      let target = norm
      const contact = this.db.getContact(norm) || this.db.findContactByLidOrPhone(norm)
      const me = this.auth?.state.creds?.me
      let lid = contact?.lid ? jidNormalize(contact.lid) : ''
      if (!lid && norm.endsWith('@s.whatsapp.net')) {
        lid = await this.resolveLidForPn(norm)
      }
      if (lid && norm.endsWith('@s.whatsapp.net')) {
        // Prefer the peer's LID for presence/chatstate, matching the LID
        // addressing the server uses for this conversation.
        target = lid
      }
      if (target.endsWith('@lid') && !me?.lid) {
        // Baileys sends from me.lid for LID targets; fall back to PN if unknown.
        target = norm
      }
      await this.sock.sendPresenceUpdate(state, target)
      this.diag(`typing-send jid=${chatJid} target=${target} state=${state} from=${target.endsWith('@lid') ? me?.lid || '' : me?.id || ''}`)
    } catch (err: any) {
      this.diag(`typing-send jid=${chatJid} state=${state} err=${String(err?.message || err)}`)
    }
  }

  private withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(message)), ms)
      p.then(
        (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        (e) => {
          clearTimeout(timer)
          reject(e)
        },
      )
    })
  }

  async fetchPrivacySettings(): Promise<{ settings: Record<string, string>; linkPreviewsDisabled: boolean }> {
    const sock = this.requireSock()
    const settings = await this.withTimeout(sock.fetchPrivacySettings(true), 12000, '读取隐私设置超时，请检查网络后重试')
    this.privacyCache = { ...(settings || {}) }
    return {
      settings: { ...(settings || {}) },
      linkPreviewsDisabled: this.linkPreviewsDisabled,
    }
  }

  async updatePrivacySetting(
    key: string,
    value: string | boolean,
  ): Promise<{ settings: Record<string, string>; linkPreviewsDisabled: boolean }> {
    const sock = this.requireSock()
    if (key === 'disableLinkPreviews') {
      const disabled = !!value
      try {
        await this.withTimeout(sock.updateDisableLinkPreviewsPrivacy(disabled), 12000, '更新链接预览设置超时，请重试')
      } catch (err: any) {
        if (/app state key/i.test(String(err?.message || err))) {
          throw new Error('当前账号尚未完成应用状态同步，暂不能修改链接预览设置')
        }
        throw err
      }
      this.linkPreviewsDisabled = disabled
      await this.db.setMeta('linkPreviewsDisabled', disabled).catch(() => {})
      return {
        settings: { ...(this.privacyCache || {}) },
        linkPreviewsDisabled: this.linkPreviewsDisabled,
      }
    }
    const v = String(value)
    let updatePromise: Promise<any>
    switch (key) {
      case 'last':
        updatePromise = sock.updateLastSeenPrivacy(v)
        break
      case 'online':
        updatePromise = sock.updateOnlinePrivacy(v)
        break
      case 'profile':
        updatePromise = sock.updateProfilePicturePrivacy(v)
        break
      case 'status':
        updatePromise = sock.updateStatusPrivacy(v)
        break
      case 'readreceipts':
        updatePromise = sock.updateReadReceiptsPrivacy(v)
        break
      case 'groupadd':
        updatePromise = sock.updateGroupsAddPrivacy(v)
        break
      case 'calladd':
        updatePromise = sock.updateCallPrivacy(v)
        break
      case 'messages':
        updatePromise = sock.updateMessagesPrivacy(v)
        break
      default:
        // Categories without a dedicated Baileys helper (e.g. statusview) use
        // the same official privacy IQ stanza.
        updatePromise = sock.query({
          tag: 'iq',
          attrs: { xmlns: 'privacy', to: 's.whatsapp.net', type: 'set' },
          content: [
            {
              tag: 'privacy',
              attrs: {},
              content: [{ tag: 'category', attrs: { name: key, value: v } }],
            },
          ],
        })
        break
    }
    await this.withTimeout(updatePromise, 12000, '更新隐私设置超时，请重试')
    // fetchPrivacySettings(true) also refreshes Baileys' cached privacy map
    // (used when deciding read-receipt types).
    let settings: Record<string, string> = {}
    try {
      settings = (await this.withTimeout(sock.fetchPrivacySettings(true), 10000, 'refresh privacy timeout')) || {}
    } catch {
      settings = { ...(this.privacyCache || {}), [key]: v }
    }
    this.privacyCache = { ...(settings || {}) }
    this.diag(`privacy-update ${key}=${v}`)
    return {
      settings: { ...(settings || {}) },
      linkPreviewsDisabled: this.linkPreviewsDisabled,
    }
  }

  async chatModify(jid: string, action: 'pin' | 'unpin' | 'mute' | 'unmute' | 'archive' | 'unarchive' | 'clear' | 'delete' | 'unread' | 'read') {
    const sock = this.requireSock()
    const chat = this.db.getChat(jid)
    const recent = await this.recentMinimalMessages(jid)
    switch (action) {
      case 'pin':
      case 'unpin': {
        const pin = action === 'pin'
        await sock.chatModify({ pin }, jid)
        await this.db.updateChat(jid, { pinned: pin })
        break
      }
      case 'mute':
        await this.muteChat(jid, 8 * 3600 * 1000)
        break
      case 'unmute':
        await sock.chatModify({ mute: null }, jid)
        await this.db.updateChat(jid, { mutedUntil: null })
        break
      case 'archive':
      case 'unarchive': {
        const archive = action === 'archive'
        await sock.chatModify({ archive, lastMessages: recent }, jid)
        await this.db.updateChat(jid, { archived: archive, archivedTs: archive ? Date.now() : undefined })
        break
      }
      case 'clear':
        await sock.chatModify({ clear: true, lastMessages: recent }, jid)
        await this.db.clearChatMessages(jid)
        break
      case 'delete':
        await sock.chatModify({ delete: true, lastMessages: recent }, jid)
        await this.db.deleteChat(jid)
        break
      case 'read':
        await this.markRead(jid)
        break
      case 'unread':
        // local only (WhatsApp Web has no remote mark-unread via chatModify here)
        await this.db.updateChat(jid, { unread: Math.max(1, chat?.unread || 1) })
        break
    }
  }

  async muteChat(jid: string, durationMs: number) {
    const sock = this.requireSock()
    await sock.chatModify({ mute: durationMs }, jid)
    await this.db.updateChat(jid, { mutedUntil: Date.now() + durationMs })
  }

  private async recentMinimalMessages(jid: string) {
    const msgs = (await this.db.loadMessages(jid)).filter((m) => m.raw?.key).slice(-10)
    msgs.sort((a, b) => b.ts - a.ts)
    return msgs.map((m) => ({ key: m.raw.key, messageTimestamp: m.ts }))
  }

  // ------------------------------------------------------------------ outgoing: messages
  private async ensureChatForOutgoing(chatJid: string) {
    if (!this.db.getChat(chatJid)) {
      const c = this.db.getContact(chatJid)
      const g = this.db.getGroup(chatJid)
      const type = chatTypeOf(chatJid)
      await this.db.upsertChat(chatJid, {
        type,
        name: jidIsGroup(chatJid) ? g?.subject : c ? contactDisplayName(c) : jidPlaceholderLabel(chatJid),
      })
      // Proactively starting a brand-new direct conversation counts as 圈粉.
      if (type === 'dm') {
        void this.db.recordGrowth('outbound').catch(() => {})
        this.reportOutboundFan(chatJid)
      }
    }
  }

  private quotedInfoFromMessage(m: MessageDTO): QuotedInfo {
    const preview: MessagePreview = {
      type: m.content.type,
      text: m.content.text || m.text,
      mediaKind: m.content.media?.kind,
      pollName: m.content.poll?.name,
      contactName: m.content.contacts?.[0]?.displayName,
      fileName: m.content.media?.fileName,
      locationName: m.content.location?.name || m.content.location?.address,
    }
    return {
      chatJid: m.chatJid,
      msgId: m.msgId,
      sender: m.fromJid,
      fromMe: m.fromMe,
      senderName: m.senderName,
      preview,
    }
  }

  private async rawForQuoted(replyTo?: MessageDTO): Promise<any | undefined> {
    if (!replyTo) return undefined
    if (replyTo.raw?.key && replyTo.raw?.message) return replyTo.raw
    const B = this.B!
    return {
      key: { remoteJid: replyTo.chatJid, fromMe: replyTo.fromMe, id: replyTo.msgId, participant: replyTo.participant },
      message: { conversation: replyTo.text || previewText(replyTo.content) || '' },
      messageTimestamp: replyTo.ts,
    }
  }

  private async finalizeSent(dto: MessageDTO, sent: any): Promise<MessageDTO | undefined> {
    if (!sent) {
      return this.db.updateMessage(dto.chatJid, dto.msgId, { pending: false, status: 2 })
    }
    const parsed = parseIncoming(sent)
    const content = parsed.action === 'message' ? parsed.content : dto.content
    let finalMsgId = dto.msgId
    let finalChat = dto.chatJid
    // In DM chats WhatsApp may return the message under the LID remote jid; keep our canonical chat & id
    const status = toNumber(sent.status) || 2
    const updated = await this.db.updateMessage(dto.chatJid, dto.msgId, {
      content: { ...content, quoted: dto.content.quoted, mentions: dto.content.mentions },
      text: previewText(content) || dto.text,
      raw: sanitizeRaw(sent, dto.ts),
      pending: false,
      status,
      error: undefined,
    })
    return updated
  }

  private async sendWithOptimistic(
    chatJid: string,
    optimistic: MessageDTO,
    build: (quoted: any) => Promise<any>,
    quoteTarget?: MessageDTO,
  ): Promise<MessageDTO | undefined> {
    await this.ensureChatForOutgoing(chatJid)
    await this.db.putMessage(optimistic)
    try {
      const quoted = await this.rawForQuoted(quoteTarget)
      console.log('[send] calling sock.sendMessage', chatJid, optimistic.msgId)
      let timer: any
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('发送超时（45 秒）：未能收到 WhatsApp 服务器的确认，请检查网络后重试')), 45000)
      })
      let sent: any
      try {
        sent = await Promise.race([build(quoted), timeout])
      } finally {
        clearTimeout(timer)
      }
      console.log('[send] sock.sendMessage resolved', chatJid, optimistic.msgId, !!sent)
      const result = await this.finalizeSent(optimistic, sent)
      console.log('[send] finalized', optimistic.msgId)
      if (jidIsGroup(chatJid) && this.db.getGroup(chatJid)?.sendForbidden) {
        void this.db.patchGroup(chatJid, { sendForbidden: false }).catch(() => {})
      }
      return result
    } catch (err: any) {
      console.error('[client] send failed', err)
      const rawMsg = err?.message || String(err)
      const code = err?.output?.statusCode ?? err?.statusCode
      const forbidden = code === 403 || /forbidden/i.test(rawMsg)
      let msg = rawMsg
      if (forbidden && jidIsGroup(chatJid)) {
        // pull fresh group metadata so the UI locks the composer if needed
        try {
          await this.refreshGroup(chatJid)
        } catch (refreshErr) {
          console.warn('[client] refreshGroup after forbidden failed', refreshErr)
        }
        const group = this.db.getGroup(chatJid)
        const restriction = getGroupSendRestriction(group, this.snapshot.me)
        console.warn('[client] group send forbidden', {
          chatJid,
          announce: group?.announce,
          restriction: restriction?.reason,
          meAdmin: group?.participants?.find((p) => p.jid === this.snapshot.me?.jid || (p.lid && p.lid === this.snapshot.me?.lid))?.admin,
        })
        if (restriction?.reason === 'not_member') {
          msg = '你已不在该群组中，无法发送消息'
        } else if (restriction?.reason === 'announce') {
          msg = '只有群管理员可以发送消息（此群已开启「仅管理员可发言」）'
        } else {
          // Metadata says we should be able to send, yet the server rejected:
          // the group is banned / send-restricted.
          if (group) {
            await this.db.patchGroup(chatJid, { sendForbidden: true }).catch(() => {})
          } else {
            try {
              await this.db.upsertGroup({
                id: chatJid,
                subject: this.db.getChat(chatJid)?.name || '群组',
                announce: false,
                restrict: false,
                participants: [],
              })
              await this.db.patchGroup(chatJid, { sendForbidden: true })
            } catch {
              // ignore
            }
          }
          msg = '此群聊已被封禁或限制发言，暂时无法发送消息'
        }
      }
      await this.db.updateMessage(chatJid, optimistic.msgId, { pending: false, error: msg })
      throw new Error(msg)
    }
  }

  /** Clear a previous "forbidden" lock and re-fetch the group metadata (重新检测). */
  async recheckGroup(jid: string): Promise<GroupDTO | null> {
    const g = this.db.getGroup(jid)
    if (g?.sendForbidden) {
      await this.db.patchGroup(jid, { sendForbidden: false }).catch(() => {})
    }
    try {
      return await this.refreshGroup(jid)
    } catch {
      return this.db.getGroup(jid) || null
    }
  }

  async sendText(chatJid: string, text: string, opts: { replyTo?: MessageDTO; mentions?: string[] } = {}): Promise<MessageDTO | undefined> {
    const sock = this.requireSock()
    const me = this.snapshot.me
    const msgId = genMsgId()
    const ts = Math.floor(Date.now() / 1000)
    const content: MessageContent = { type: 'text', text }
    if (opts.mentions?.length) content.mentions = opts.mentions
    if (opts.replyTo) content.quoted = this.quotedInfoFromMessage(opts.replyTo)
    const dto: MessageDTO = {
      id: `${chatJid}:${msgId}`,
      chatJid,
      msgId,
      fromMe: true,
      fromJid: me?.jid || '',
      ts,
      content,
      text,
      status: 1,
      pending: true,
    }
    if (opts.replyTo) dto.content.quoted = this.quotedInfoFromMessage(opts.replyTo)
    return this.sendWithOptimistic(
      chatJid,
      dto,
      (quoted) =>
        sock.sendMessage(
          chatJid,
          // disable link preview generation on our side (server-side preview still arrives from recipients' devices)
          { text, mentions: opts.mentions },
          { messageId: msgId, timestamp: new Date(ts * 1000), quoted },
        ),
      opts.replyTo,
    )
  }

  async sendMedia(
    chatJid: string,
    file: Blob,
    kind: 'image' | 'video' | 'audio' | 'ptt' | 'document' | 'sticker',
    opts: { caption?: string; replyTo?: MessageDTO; fileName?: string; gif?: boolean; prepared?: PreparedUpload } = {},
  ): Promise<MessageDTO | undefined> {
    const sock = this.requireSock()
    const me = this.snapshot.me
    const msgId = genMsgId()
    const ts = Math.floor(Date.now() / 1000)
    const localUrl = URL.createObjectURL(file)

    let prepared: PreparedUpload
    if (opts.prepared) prepared = opts.prepared
    else if (kind === 'image') prepared = await prepareImage(file)
    else if (kind === 'sticker') prepared = await prepareSticker(file)
    else if (kind === 'video') prepared = await prepareVideo(file, { gif: opts.gif })
    else if (kind === 'audio') prepared = await prepareAudio(file, { ptt: false })
    else if (kind === 'ptt') prepared = await prepareAudio(file, { ptt: true })
    else {
      const f = opts.fileName ? new File([file], opts.fileName, { type: file.type || 'application/octet-stream' }) : file
      prepared = await prepareDocument(f as File)
    }

    const caption = opts.caption || undefined
    const mediaKindOut: any = kind
    const content: MessageContent = {
      type: mediaKindOut,
      text: caption || '',
      media: {
        kind: mediaKindOut,
        mimetype: prepared.mimetype,
        fileName: prepared.fileName,
        caption,
        width: prepared.width,
        height: prepared.height,
        seconds: prepared.seconds,
        fileSize: prepared.buffer.length,
        thumb: prepared.jpegThumbnail ? `data:image/jpeg;base64,${prepared.jpegThumbnail}` : undefined,
        isGif: kind === 'video' && opts.gif ? true : undefined,
        isAnimated: prepared.kind === 'sticker' ? !!prepared.isAnimated : undefined,
        isPtt: kind === 'ptt' ? true : undefined,
        viewOnce: undefined,
      },
    }
    content.text = caption || previewText(content) || ''
    if (opts.replyTo) content.quoted = this.quotedInfoFromMessage(opts.replyTo)

    const text = kind === 'image' || kind === 'video' || kind === 'document' ? caption || previewText(content) : previewText(content)
    const dto: MessageDTO = {
      id: `${chatJid}:${msgId}`,
      chatJid,
      msgId,
      fromMe: true,
      fromJid: me?.jid || '',
      ts,
      content,
      text,
      status: 1,
      pending: true,
      mediaUrl: localUrl,
    }

    const buildPayload = (): any => {
      const common: any = {}
      if (prepared.jpegThumbnail) common.jpegThumbnail = prepared.jpegThumbnail
      if (prepared.width) common.width = prepared.width
      if (prepared.height) common.height = prepared.height
      switch (kind) {
        case 'image':
          return { image: prepared.buffer, caption, mimetype: prepared.mimetype, ...common }
        case 'video':
          return { video: prepared.buffer, caption, mimetype: prepared.mimetype, gifPlayback: !!opts.gif, seconds: prepared.seconds, ...common }
        case 'sticker':
          return { sticker: prepared.buffer, mimetype: 'image/webp', ...common, isAnimated: !!prepared.isAnimated }
        case 'audio':
        case 'ptt':
          return {
            audio: prepared.buffer,
            mimetype: prepared.mimetype,
            seconds: prepared.seconds,
            ptt: kind === 'ptt',
            ...(kind === 'ptt' ? { waveform: prepared.waveform } : {}),
          }
        case 'document':
          return { document: prepared.buffer, mimetype: prepared.mimetype, fileName: prepared.fileName || 'file', caption }
        default:
          return { document: prepared.buffer, mimetype: prepared.mimetype, fileName: prepared.fileName || 'file' }
      }
    }

    const payload = buildPayload()
    // Preserve the local blob URL across finalize (so the bubble never flickers)
    const result = await this.sendWithOptimistic(
      chatJid,
      dto,
      (quoted) => sock.sendMessage(chatJid, payload, { messageId: msgId, timestamp: new Date(ts * 1000), quoted }),
      opts.replyTo,
    )
    return result
  }

  async sendLocation(chatJid: string, loc: { lat: number; lng: number; name?: string; address?: string }): Promise<MessageDTO | undefined> {
    const sock = this.requireSock()
    const me = this.snapshot.me
    const msgId = genMsgId()
    const ts = Math.floor(Date.now() / 1000)
    const content: MessageContent = { type: 'location', location: { ...loc }, text: loc.name || loc.address || '' }
    const dto: MessageDTO = {
      id: `${chatJid}:${msgId}`,
      chatJid,
      msgId,
      fromMe: true,
      fromJid: me?.jid || '',
      ts,
      content,
      text: loc.name || loc.address || 'Location',
      status: 1,
      pending: true,
    }
    return this.sendWithOptimistic(
      chatJid,
      dto,
      (quoted) =>
        sock.sendMessage(
          chatJid,
          { location: { degreesLatitude: loc.lat, degreesLongitude: loc.lng, name: loc.name, address: loc.address } },
          { messageId: msgId, timestamp: new Date(ts * 1000), quoted },
        ),
    )
  }

  async sendContacts(chatJid: string, contacts: Array<{ name: string; phone: string }>): Promise<MessageDTO | undefined> {
    const sock = this.requireSock()
    const me = this.snapshot.me
    const msgId = genMsgId()
    const ts = Math.floor(Date.now() / 1000)
    const cards = contacts.map((c) => ({ displayName: c.name, vcard: vcardFor(c.name, c.phone), phone: digitsOnly(c.phone) }))
    const content: MessageContent = { type: contacts.length > 1 ? 'contacts' : 'contact', contacts: cards, text: cards.map((c) => c.displayName).join(', ') }
    const dto: MessageDTO = {
      id: `${chatJid}:${msgId}`,
      chatJid,
      msgId,
      fromMe: true,
      fromJid: me?.jid || '',
      ts,
      content,
      text: content.text || '',
      status: 1,
      pending: true,
    }
    return this.sendWithOptimistic(
      chatJid,
      dto,
      (quoted) =>
        sock.sendMessage(
          chatJid,
          { contacts: { displayName: contacts.length > 1 ? `${contacts.length} contacts` : contacts[0].name, contacts: cards.map((c) => ({ displayName: c.displayName, vcard: c.vcard })) } },
          { messageId: msgId, timestamp: new Date(ts * 1000), quoted },
        ),
    )
  }

  async sendPoll(chatJid: string, poll: { name: string; options: string[]; selectableCount?: number }): Promise<MessageDTO | undefined> {
    const sock = this.requireSock()
    const me = this.snapshot.me
    const msgId = genMsgId()
    const ts = Math.floor(Date.now() / 1000)
    const options = poll.options.filter((o) => o.trim())
    const content: MessageContent = {
      type: 'poll',
      poll: { name: poll.name, options, selectableCount: poll.selectableCount || 1, votes: options.map((o) => ({ name: o, voters: [] })) },
      text: poll.name,
    }
    const dto: MessageDTO = {
      id: `${chatJid}:${msgId}`,
      chatJid,
      msgId,
      fromMe: true,
      fromJid: me?.jid || '',
      ts,
      content,
      text: poll.name,
      status: 1,
      pending: true,
    }
    return this.sendWithOptimistic(
      chatJid,
      dto,
      (quoted) =>
        sock.sendMessage(
          chatJid,
          { poll: { name: poll.name, values: options, selectableCount: poll.selectableCount || 1 } },
          { messageId: msgId, timestamp: new Date(ts * 1000), quoted },
        ),
    )
  }

  async votePoll(message: MessageDTO, optionNames: string[]): Promise<void> {
    const B = this.B!
    const sock = this.requireSock()
    const raw = message.raw
    const me = this.snapshot.me
    if (!raw?.message || !me) throw new Error('投票消息数据缺失')
    const normalized = B.normalizeMessageContent(raw.message) || raw.message
    const secret: Uint8Array | undefined =
      normalized.messageContextInfo?.messageSecret || raw.message.messageContextInfo?.messageSecret || undefined
    if (!secret || secret.length !== 32) throw new Error('无法获取投票密钥')
    // Poll options are matched by sha256(optionName) bytes
    const selectedOptions = optionNames.map((name) => B.sha256(Buffer.from(name)))
    const voteBytes: Uint8Array = B.proto.Message.PollVoteMessage.encode(
      B.proto.Message.PollVoteMessage.create({ selectedOptions }),
    ).finish()
    const iv = new Uint8Array(12)
    crypto.getRandomValues(iv)
    const pollCreator = raw.key?.fromMe ? me.jid : jidNormalize(raw.key?.participant || raw.key?.remoteJid || '')
    const addonSender = me.jid
    const encPayload: Uint8Array = B.messageSecretCrypto.encryptAddon(
      voteBytes,
      secret,
      iv,
      raw.key.id,
      { originalSender: pollCreator, addonSender },
      'Poll Vote',
    )
    const pollUpdate = {
      pollCreationMessageKey: {
        remoteJid: raw.key.remoteJid,
        fromMe: !!raw.key.fromMe,
        id: raw.key.id,
        participant: raw.key.participant,
      },
      vote: { encPayload, encIv: iv },
      senderTimestampMs: Date.now(),
    }
    const content: any = {
      pollUpdateMessage: pollUpdate,
      messageContextInfo: { messageSecret: secret },
    }
    await sock.sendMessage(message.chatJid, content)
    // Optimistically apply own vote (server echo also arrives via messages.update, idempotent by author)
    const updates: any[] = [...(message.content.poll?.updates || [])]
    try {
      const fakeKey = { remoteJid: message.chatJid, fromMe: true, id: genMsgId(), participant: raw.key.participant }
      const filtered = updates.filter((p) => B.getKeyAuthor(p.pollUpdateMessageKey, me.jid) !== me.jid)
      filtered.push({ pollUpdateMessageKey: fakeKey, vote: { selectedOptions: optionNames.map((n) => (B.sha256(Buffer.from(n)) as any).toString()) }, senderTimestampMs: Date.now() })
      const votes = B.getAggregateVotesInPollMessage({ message: raw.message, pollUpdates: filtered }, me.jid)
      await this.db.updateMessage(message.chatJid, message.msgId, {
        content: { ...message.content, poll: { ...message.content.poll!, updates: filtered, votes } },
      })
      void updates
    } catch (err) {
      console.warn('[client] optimistic poll vote failed', err)
    }
  }

  async react(chatJid: string, msgId: string, emoji: string): Promise<void> {
    const sock = this.requireSock()
    const target = await this.db.findMessage(chatJid, msgId)
    if (!target) return
    const key = this.keyForMessage(target)
    await sock.sendMessage(chatJid, { react: { text: emoji, key } })
    const me = this.snapshot.me?.jid || 'me'
    await this.applyReaction(target.chatJid, target.msgId, me, emoji, Math.floor(Date.now() / 1000))
  }

  async editMessage(chatJid: string, msgId: string, newText: string): Promise<void> {
    const sock = this.requireSock()
    const target = await this.db.findMessage(chatJid, msgId)
    if (!target) return
    const key = this.keyForMessage(target)
    await sock.sendMessage(chatJid, { text: newText, edit: key })
    const newContent: MessageContent = { ...target.content, type: 'text', text: newText, media: undefined, poll: undefined, isEdited: true }
    await this.db.updateMessage(target.chatJid, target.msgId, {
      content: newContent,
      text: newText,
      editedAt: Math.floor(Date.now() / 1000),
    })
  }

  async deleteMessage(chatJid: string, msgId: string, scope: 'everyone' | 'me' = 'everyone'): Promise<void> {
    const sock = this.requireSock()
    const target = await this.db.findMessage(chatJid, msgId)
    if (!target) return
    const key = this.keyForMessage(target)
    if (scope === 'everyone') {
      await sock.sendMessage(chatJid, { delete: key })
      await this.applyRevoke(target.chatJid, target.msgId)
    } else {
      await this.db.deleteMessagesLocal(target.chatJid, [target.msgId])
      try {
        await sock.chatModify({ deleteForMe: { deleteMedia: true, key, timestamp: target.ts } }, chatJid)
      } catch {
        // best effort
      }
    }
  }

  async forwardMessages(message: MessageDTO, targetJids: string[]): Promise<void> {
    const sock = this.requireSock()
    const B = this.B!
    const raw = message.raw
    if (!raw?.message) throw new Error('该消息不支持转发')
    for (const target of targetJids) {
      const msgId = genMsgId()
      try {
        const sent = await sock.sendMessage(target, { forward: raw, force: true }, { messageId: msgId })
        // ingest returned message; emitOwnEvents will also deliver it (idempotent)
        if (sent) await this.handleIncomingWA(sent, 'append')
      } catch (err) {
        console.warn('[client] forward failed', err)
        throw err
      }
    }
  }

  async starMessage(chatJid: string, msgId: string, star: boolean): Promise<void> {
    const target = await this.db.findMessage(chatJid, msgId)
    if (!target) return
    await this.db.updateMessage(target.chatJid, target.msgId, { starred: star })
    try {
      const key = this.keyForMessage(target)
      await this.sock?.chatModify({ star: { messages: [{ id: key.id, fromMe: key.fromMe }], star } }, chatJid)
    } catch {
      // local only is fine
    }
  }

  // ------------------------------------------------------------------ pinned message (pin in chat)
  private async setPinnedMessage(chatJid: string, info: any) {
    try {
      await this.db.updateChat(chatJid, { pinnedMessage: info })
    } catch (err) {
      console.warn('[client] failed to persist pinned message', err)
    }
  }

  private async clearPinnedMessage(chatJid: string, onlyMsgId?: string) {
    const chat = this.db.getChat(chatJid)
    if (!chat?.pinnedMessage) return
    if (onlyMsgId && chat.pinnedMessage.msgId !== onlyMsgId) return
    try {
      await this.db.updateChat(chatJid, { pinnedMessage: null })
    } catch {
      // ignore
    }
  }

  private async applyIncomingPin(chatJid: string, pin: ReturnType<typeof extractPinMessage> & object, sender?: string) {
    if (!pin) return
    if (pin.type === 2) {
      await this.clearPinnedMessage(chatJid, pin.targetId)
      return
    }
    const expiresAt = pin.duration ? pin.ts * 1000 + pin.duration * 1000 : undefined
    await this.setPinnedMessage(chatJid, {
      msgId: pin.targetId,
      fromMe: !!pin.targetKey?.fromMe,
      participant: pin.targetKey?.participant || undefined,
      by: sender || undefined,
      at: pin.ts,
      expiresAt,
    })
  }

  /** Pin or unpin a message in a chat (WhatsApp pin-in-chat). Default pin duration: 7 days. */
  async pinMessage(
    chatJid: string,
    message: MessageDTO | null,
    pin: boolean,
    opts: { msgId?: string; fromMe?: boolean; participant?: string } = {},
  ): Promise<void> {
    const sock = this.requireSock()
    const key = message
      ? this.keyForMessage(message)
      : { remoteJid: chatJid, fromMe: !!opts.fromMe, id: opts.msgId, participant: opts.participant }
    if (!key.id) throw new Error('找不到要置顶的消息')
    const now = Math.floor(Date.now() / 1000)
    const duration = 7 * 24 * 3600
    const msgId = genMsgId()
    try {
      await sock.sendMessage(
        chatJid,
        { pin: key, type: pin ? 1 : 2, time: pin ? duration : 0 },
        { messageId: msgId, timestamp: new Date(now * 1000) },
      )
    } catch (err: any) {
      const raw = String(err?.message || err)
      if (/forbidden/i.test(raw)) {
        throw new Error('没有权限修改置顶消息（可能需要群管理员权限，或群聊已被限制）')
      }
      throw err
    }
    if (pin) {
      await this.setPinnedMessage(chatJid, {
        msgId: key.id,
        fromMe: !!key.fromMe,
        participant: key.participant || undefined,
        by: this.snapshot.me?.jid,
        at: now,
        expiresAt: (now + duration) * 1000,
      })
    } else {
      await this.clearPinnedMessage(chatJid, key.id)
    }
  }

  // ------------------------------------------------------------------ media
  async downloadRaw(raw: any): Promise<Uint8Array> {
    const B = this.B!
    const sock = this.requireSock()
    const ctx = { reuploadRequest: sock.updateMediaMessage, logger: this.logger as any }
    // The socket-bound downloader uses the media_conn host WhatsApp assigned to
    // this connection (avoids CDN redirects and matches WhatsApp Web).
    const download =
      typeof sock.downloadMediaMessage === 'function'
        ? (r: any) => sock.downloadMediaMessage(r, 'buffer', {}, ctx)
        : (r: any) => B.downloadMediaMessage(r, 'buffer', {}, ctx)
    const buf = await download(raw)
    return buf as Uint8Array
  }

  async loadMedia(message: MessageDTO): Promise<string | undefined> {
    if (message.mediaUrl) return message.mediaUrl
    try {
      const url = await ensureMediaUrl({ msg: message, download: (raw) => this.downloadRaw(raw), idb: this.db.idb, accountId: this.accountId })
      await this.db.updateMessage(message.chatJid, message.msgId, { mediaUrl: url, mediaError: undefined, mediaLoading: false })
      return url
    } catch (err: any) {
      console.warn('[client] media download failed', err)
      await this.db.updateMessage(message.chatJid, message.msgId, { mediaError: String(err?.message || err), mediaLoading: false })
      return undefined
    }
  }

  // ------------------------------------------------------------------ profile
  async updateMyName(name: string): Promise<void> {
    const sock = this.requireSock()
    const B = this.B
    const clean = String(name ?? '').trim()
    if (!clean) throw new Error('昵称不能为空')
    const keyReady = async (): Promise<boolean> => {
      const creds = this.auth?.state.creds
      const keyId = creds?.myAppStateKeyId
      if (!keyId || !this.auth) return false
      try {
        const { [keyId]: key } = await this.auth.state.keys.get('app-state-sync-key', [keyId])
        return !!key
      } catch {
        return false
      }
    }
    const requestKey = async () => {
      try {
        const keyId = this.auth?.state.creds?.myAppStateKeyId
        const meJid = this.snapshot.me?.jid || this.auth?.state.creds?.me?.id
        if (!keyId || !meJid || !sock.relayMessage || !B) return
        await sock.relayMessage(
          meJid,
          {
            protocolMessage: {
              type: B.proto.Message.ProtocolMessage.Type.APP_STATE_SYNC_KEY_REQUEST,
              appStateSyncKeyRequest: { keyIds: [{ keyId: Buffer.from(keyId, 'base64') }] },
            },
          },
          { additionalAttributes: { category: 'peer' } },
        )
      } catch (err) {
        console.warn('[client] app-state key request failed', err)
      }
    }
    const runUpdate = async () => {
      if (!(await keyReady())) {
        const e: any = new Error('APP_STATE_KEY_MISSING')
        e.isAppStateKeyMissing = true
        throw e
      }
      await sock.updateProfileName(clean)
    }
    // APP/primary-device sessions imported from the 6-segment format do not
    // carry the phone's app-state sync key. WhatsApp (and the native SDK) accept
    // the push name through a presence stanza without app-state sync, so use
    // that fallback instead of failing when the key is unavailable.
    const updateNameViaPresence = async () => {
      try {
        const creds = this.auth?.state.creds
        if (creds?.me) creds.me.name = clean
        await this.auth?.saveCreds().catch(() => {})
        if (typeof sock.sendPresenceUpdate === 'function') {
          await sock.sendPresenceUpdate('available')
        } else if (typeof sock.sendNode === 'function') {
          await sock.sendNode({ tag: 'presence', attrs: { type: 'available', name: clean } })
        } else {
          throw new Error('更新昵称失败')
        }
        this.diag(`name-update presence ${clean}`)
      } catch (err) {
        console.warn('[client] presence name update failed', err)
        throw err
      }
    }

    const hasAppStateKeyId = !!this.auth?.state?.creds?.myAppStateKeyId
    if (!hasAppStateKeyId) {
      await updateNameViaPresence()
    } else {
      try {
        await runUpdate()
      } catch (err: any) {
        const raw = String(err?.message || '')
        const missing = err?.isAppStateKeyMissing || err?.data?.isMissingKey || /app.?state key|not present/i.test(raw)
        if (!missing) throw err
        // Push name updates go through app-state sync (critical_block). If the key
        // is not ready yet, resync that collection, ask the phone for the key and
        // wait briefly, then retry once.
        try {
          await Promise.resolve(sock.resyncAppState?.(['critical_block'], false))
        } catch (e) {
          console.warn('[client] resync critical_block failed', e)
        }
        await requestKey()
        const deadline = Date.now() + 3000
        while (Date.now() < deadline && !(await keyReady())) {
          await new Promise((r) => setTimeout(r, 250))
        }
        try {
          await runUpdate()
        } catch (err2: any) {
          const raw2 = String(err2?.message || '')
          if (err2?.isAppStateKeyMissing || err2?.data?.isMissingKey || /app.?state key|not present/i.test(raw2)) {
            await updateNameViaPresence()
          } else {
            throw err2
          }
        }
      }
    }
    const me = this.snapshot.me || this.meFromSocket()
    if (me) {
      const updated = { ...me, name: clean }
      this.setSnapshot({ me: updated })
      await this.db.setMeta('me', updated)
      if (this.auth?.state.creds?.me) {
        this.auth.state.creds.me.name = clean
        void this.auth.saveCreds().catch(() => {})
      }
    }
  }

  private async sendLegacyStatusIq(sock: any, status: string) {
    await sock.query({
      tag: 'iq',
      attrs: { to: 's.whatsapp.net', type: 'set', xmlns: 'status' },
      content: [{ tag: 'status', attrs: {}, content: status }],
    })
  }

  async updateMyStatus(status: string): Promise<void> {
    const sock = this.requireSock()
    const clean = String(status ?? '')
    try {
      await sock.updateProfileStatus(clean)
    } catch (err: any) {
      const raw = String(err?.message || err || '')
      const parseFailure =
        err?.name === 'SyntaxError' ||
        err instanceof SyntaxError ||
        /Unexpected token|not valid JSON|Unexpected end of JSON|unexpected response structure/i.test(raw)
      this.diag(`status-update-error type=${err?.name || 'Error'} msg=${raw.slice(0, 160)}`)
      if (!parseFailure) throw err
      // App-registered/primary sessions can receive WMex responses encoded as
      // Argo binary (result format="argo"); Baileys tries JSON.parse on the raw
      // bytes and throws even though WhatsApp may have accepted the new status.
      // Mirror the native SDK by sending the legacy status IQ and verifying the
      // result before reporting success.
      let applied = false
      try {
        await this.sendLegacyStatusIq(sock, clean)
        applied = true
      } catch (err2: any) {
        this.diag(`status-legacy-failed ${String(err2?.message || err2).slice(0, 160)}`)
      }
      if (!applied) {
        try {
          const meJid = this.snapshot.me?.jid || this.auth?.state?.creds?.me?.id || ''
          if (meJid) {
            const res = await sock.fetchStatus(meJid)
            const current = res?.[0]?.status?.status ?? ''
            if ((current || '') === clean) applied = true
          }
        } catch {
          // ignore verification errors
        }
      }
      if (!applied) {
        throw new Error(/Unexpected token|not valid JSON/i.test(raw) ? '更新个性签名失败，请稍后重试' : raw)
      }
    }
    const me = this.snapshot.me
    if (me) {
      const updated = { ...me, status: clean }
      this.setSnapshot({ me: updated })
      await this.db.setMeta('me', updated)
    }
  }

  private async prepareAvatarBlob(blob: Blob): Promise<Buffer> {
    // Crop to square and resize 640x640 jpeg locally; jimp (used by Baileys) expects an image it can read
    try {
      const bmp = await createImageBitmap(blob)
      const side = Math.min(bmp.width, bmp.height)
      const sx = (bmp.width - side) / 2
      const sy = (bmp.height - side) / 2
      const size = Math.min(640, side)
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('no canvas')
      ctx.drawImage(bmp, sx, sy, side, side, 0, 0, size, size)
      bmp.close?.()
      const out = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.85))
      if (!out) throw new Error('canvas encode failed')
      const ab = await out.arrayBuffer()
      return Buffer.from(new Uint8Array(ab))
    } catch {
      const ab = await blob.arrayBuffer()
      return Buffer.from(new Uint8Array(ab))
    }
  }

  async updateMyAvatar(blob: Blob): Promise<void> {
    const sock = this.requireSock()
    const me = this.snapshot.me
    if (!me) return
    const buffer = await this.prepareAvatarBlob(blob)
    await sock.updateProfilePicture(me.jid, buffer)
    await new Promise((r) => setTimeout(r, 800))
    await this.refreshOwnAvatar(true)
  }

  async removeMyAvatar(): Promise<void> {
    const sock = this.requireSock()
    const me = this.snapshot.me
    if (!me) return
    await sock.removeProfilePicture(me.jid)
    this.setSnapshot({ me: { ...me, avatar: null } })
    await this.db.setMeta('me', { ...me, avatar: null })
  }

  async fetchContactInfo(jid: string): Promise<{ contact?: ContactDTO; status?: string }> {
    const sock = this.sock
    const contact = this.db.getContact(jid)
    const result: { contact?: ContactDTO; status?: string } = { contact }
    if (!sock) return result
    try {
      const st = await sock.fetchStatus(jid)
      const about = st?.[0]?.status?.status
      if (about !== undefined && about !== null) {
        result.status = about
        await this.db.upsertContact({ jid, status: about })
      }
    } catch {
      // ignore
    }
    await this.refreshAvatar(jid, true)
    result.contact = this.db.getContact(jid)
    return result
  }

  async checkNumber(phone: string): Promise<{ jid: string; exists: boolean } | null> {
    const sock = this.requireSock()
    const digits = digitsOnly(phone)
    if (!digits) return null
    const res = await sock.onWhatsApp(digits)
    const first = Array.isArray(res) ? res[0] : undefined
    if (!first) return null
    return { jid: jidNormalize(first.jid || first.lid || `${digits}@s.whatsapp.net`), exists: !!first.exists }
  }

  // ------------------------------------------------------------------ contacts: batch add
  /**
   * Save a single direct-chat peer (e.g. a stranger from an incoming message)
   * as a contact. Updates the local address book and chat list immediately;
   * when app-state sync is available it also writes the contact to WhatsApp.
   */
  async addContact(jid: string, preferredName?: string): Promise<{ jid: string; name: string; added: boolean; existed: boolean; synced: boolean }> {
    const norm = jidNormalize(jid)
    if (!norm) throw new Error('无效的联系人号码')
    const existing = this.db.getContact(norm) || this.db.findContactByLidOrPhone(norm)
    const digits = String(
      existing?.phone || (norm.endsWith('@s.whatsapp.net') ? jidUser(norm) : ''),
    ).replace(/\D/g, '')
    const pnJid = digits ? `${digits}@s.whatsapp.net` : norm.endsWith('@s.whatsapp.net') ? norm : ''
    if (!pnJid) throw new Error('无法识别该联系人的手机号')
    const lid = existing?.lid || (norm.endsWith('@lid') ? norm : undefined)
    if (existing?.name && String(existing.name).trim()) {
      await this.ensureContactInChatList(pnJid, digits, String(existing.name).trim())
      return { jid: pnJid, name: String(existing.name).trim(), added: false, existed: true, synced: false }
    }
    const rawPreferred = String(preferredName || '').trim()
    const notify = existing?.notify && existing.notify !== '~' ? String(existing.notify).trim() : ''
    const savedName =
      (rawPreferred && rawPreferred !== '~' && rawPreferred !== formatPhone(digits) ? rawPreferred : '') ||
      notify ||
      formatPhone(digits)

    // Save locally first so the UI updates immediately; app-state sync is a
    // best-effort server write and can take a while when no sync key is cached.
    await this.db.upsertContact({
      jid: pnJid,
      phone: digits || undefined,
      ...(lid ? { lid } : existing?.lid ? { lid: existing.lid } : {}),
      name: savedName,
      ...(existing?.notify ? { notify: existing.notify } : {}),
    })
    await this.ensureContactInChatList(pnJid, digits, savedName)

    let synced = false
    const sock = this.sock
    if (sock) {
      const payload: any = {
        fullName: savedName,
        firstName: savedName,
        saveOnPrimaryAddressbook: true,
        ...(lid ? { lidJid: lid } : {}),
      }
      try {
        if (await this.appStateKeyReady()) {
          await sock.addOrEditContact(pnJid, payload)
          synced = true
          this.diag(`contact-add-sync jid=${pnJid}`)
        } else {
          // Request/sync app state in the background without blocking the click.
          void this.ensureAppStateKey(sock, ['critical_unblock_low'])
            .then((ready) => (ready ? sock.addOrEditContact(pnJid, payload) : undefined))
            .catch((err) => console.warn('[client] addOrEditContact background sync failed', err))
        }
      } catch (err) {
        // Local address book still works when app-state sync isn't available.
        console.warn('[client] addOrEditContact failed, saved locally', err)
      }
    }
    this.diag(`contact-add jid=${pnJid} name=${savedName} synced=${synced}`)
    // Actively adding a new stranger counts as 圈粉 +1 and must be reported to the backend.
    void this.db.recordGrowth('outbound').catch(() => {})
    this.reportOutboundFan(pnJid, savedName)
    return { jid: pnJid, name: savedName, added: true, existed: false, synced }
  }

  private async appStateKeyReady(): Promise<boolean> {
    const creds = this.auth?.state.creds
    const keyId = creds?.myAppStateKeyId || this.appStateKeyIdHint
    if (!keyId || !this.auth) return false
    try {
      const { [keyId]: key } = await this.auth.state.keys.get('app-state-sync-key', [keyId])
      if (!key) return false
      // Baileys writes app-state patches with creds.myAppStateKeyId; adopt the key
      // the phone shared for an imported session.
      if (!creds?.myAppStateKeyId && creds) {
        creds.myAppStateKeyId = keyId
        await this.auth.saveCreds().catch(() => {})
      }
      return true
    } catch {
      return false
    }
  }

  /**
   * Imported sessions have no app-state sync key. Server patches name the key id
   * they are encrypted with; ask the account's other devices (the phone) to share
   * it — the reply is handled by Baileys (APP_STATE_SYNC_KEY_SHARE), which then
   * re-syncs the blocked collections.
   */
  private onAppStateKeyMissing(ids: string[]) {
    const sock = this.sock
    if (!sock || !ids?.length) return
    this.appStateKeyIdHint = ids[ids.length - 1]
    const now = Date.now()
    if (now - this.appStateKeyRequestAt < 15000) return
    this.appStateKeyRequestAt = now
    try {
      const meJid = this.snapshot.me?.jid || this.auth?.state?.creds?.me?.id
      if (!meJid || !sock.relayMessage || !this.B) return
      void Promise.resolve(
        sock.relayMessage(
          meJid,
          {
            protocolMessage: {
              type: this.B.proto.Message.ProtocolMessage.Type.APP_STATE_SYNC_KEY_REQUEST,
              appStateSyncKeyRequest: { keyIds: ids.slice(0, 5).map((id) => ({ keyId: Buffer.from(id, 'base64') })) },
            },
          },
          { additionalAttributes: { category: 'peer' } },
        ),
      ).catch((err: any) => console.warn('[client] app-state key request failed', err?.message || err))
      this.diag(`app-state-key-request ${ids.length}`)
    } catch {
      // ignore
    }
  }

  /** Make sure the app-state sync key is available (resync + request from phone, wait briefly). */
  private async ensureAppStateKey(sock: any, collections: string[]): Promise<boolean> {
    if (await this.appStateKeyReady()) return true
    try {
      // Reading the collection reveals the key id in use (onAppStateKeyMissing)
      // and resynchronizes the state after a key arrives.
      await Promise.resolve(sock.resyncAppState?.(collections, false))
    } catch (err) {
      console.warn('[client] resync app state failed', err)
    }
    if (!(await this.appStateKeyReady())) this.onAppStateKeyMissing([this.appStateKeyIdHint || this.auth?.state?.creds?.myAppStateKeyId].filter(Boolean) as string[])
    const deadline = Date.now() + 6000
    while (Date.now() < deadline && !(await this.appStateKeyReady())) {
      await new Promise((r) => setTimeout(r, 200))
    }
    return this.appStateKeyReady()
  }

  /**
   * Save a remark (contact name) for a peer and push it to the phone's address
   * book through app-state sync, so the name shows on the primary device and
   * other linked devices as well. The local database is updated regardless.
   */
  async setContactRemark(jid: string, name: string): Promise<{ synced: boolean; error?: string }> {
    const sock = this.requireSock()
    const clean = String(name ?? '').trim()
    if (!clean) throw new Error('备注不能为空')
    const norm = jidNormalize(jid)
    const contact = this.db.resolveContact(norm)
    const phone = contact?.phone ? String(contact.phone).replace(/\D/g, '') : jidToPhone(norm)
    const lid = contact?.lid || (norm.endsWith('@lid') ? norm : contact?.jid?.endsWith('@lid') ? contact.jid : undefined)
    const pnJid = phone ? `${phone}@s.whatsapp.net` : ''

    const saveLocal = () =>
      this.db.upsertContact({
        jid: pnJid || contact?.jid || norm,
        ...(lid ? { lid } : {}),
        ...(phone ? { phone } : {}),
        ...(contact?.notify ? { notify: contact.notify } : {}),
        name: clean,
      })

    if (!pnJid) {
      // LID-only peer: no phone-number mapping yet, so nothing can be pushed. The
      // remark stays local until the mapping arrives.
      await saveLocal()
      return { synced: false, error: '尚未获取到对方手机号，备注已保存在本机' }
    }
    const payload: any = {
      fullName: clean,
      firstName: clean,
      saveOnPrimaryAddressbook: true,
      ...(lid ? { lidJid: lid } : {}),
    }
    const edit = () => sock.addOrEditContact(pnJid, payload)
    let synced = true
    let error: string | undefined
    try {
      await edit()
    } catch (err: any) {
      const msg = String(err?.message || err)
      try {
        const missingKey = /app.?state key|not present/i.test(msg)
        if (missingKey) {
          // Imported sessions start without the app-state key: try to obtain it
          // from the phone before giving up.
          if (await this.ensureAppStateKey(sock, ['critical_unblock_low'])) await edit()
          else throw new Error(NO_APP_STATE_KEY_MSG)
        } else if (/not synchronized/i.test(msg)) {
          await Promise.resolve(sock.resyncAppState?.(['critical_unblock_low'], false))
          await edit()
        } else {
          throw err
        }
      } catch (err2: any) {
        const raw = String(err2?.message || err2)
        synced = false
        error = raw === NO_APP_STATE_KEY_MSG ? `${raw}（备注已保存在本机）` : /app.?state key|not present/i.test(raw) ? '应用状态同步密钥尚未就绪' : raw
        this.diag(`contact-remark-sync-failed ${error.slice(0, 160)}`)
      }
    }
    await saveLocal()
    return { synced, error }
  }

  /** Batch WhatsApp-registration check via USync; falls back to individual queries for unusual id formats. */
  private async checkNumbersOnWhatsApp(sock: any, digitsList: string[]): Promise<Map<string, { jid: string; exists: boolean }>> {
    const out = new Map<string, { jid: string; exists: boolean }>()
    const single = async (d: string) => {
      try {
        const r = await this.checkNumber(d)
        out.set(d, r ? { jid: r.jid, exists: r.exists } : { jid: `${d}@s.whatsapp.net`, exists: false })
      } catch {
        out.set(d, { jid: `${d}@s.whatsapp.net`, exists: false })
      }
    }
    const CHUNK = 25
    for (let i = 0; i < digitsList.length; i += CHUNK) {
      const chunk = digitsList.slice(i, i + CHUNK)
      let matched = 0
      try {
        const res = await sock.onWhatsApp(...chunk)
        for (const item of Array.isArray(res) ? res : []) {
          const jid = jidNormalize(item?.jid || '')
          const user = jidUser(jid)
          if (user && chunk.includes(user)) {
            out.set(user, { jid, exists: !!item.exists })
            matched++
          }
        }
      } catch (err) {
        console.warn('[client] batch onWhatsApp failed, falling back to individual checks', err)
        for (const d of chunk) if (!out.has(d)) await single(d)
        continue
      }
      // Server returned ids that don't line up with the phone numbers (e.g. LID ids) —
      // verify the unmatched ones individually so we don't misclassify numbers.
      if (matched === 0) {
        for (const d of chunk) if (!out.has(d)) await single(d)
      } else {
        for (const d of chunk) if (!out.has(d)) out.set(d, { jid: `${d}@s.whatsapp.net`, exists: false })
      }
    }
    return out
  }

  /**
   * Make sure a successfully added/saved contact also has a DM chat row so it
   * shows up in the conversation list right away (newly created chats are
   * placed at the top of the list even before any message is exchanged).
   */
  private async ensureContactInChatList(pnJid: string, digits: string, name: string): Promise<void> {
    try {
      const chat = this.db.getChat(pnJid)
      const now = Math.floor(Date.now() / 1000)
      if (!chat) {
        await this.db.upsertChat(pnJid, {
          type: 'dm',
          name: name || formatPhone(digits),
          phone: digits,
          lastMsgAt: now,
        })
      } else {
        const patch: Partial<ChatDTO> = {}
        if (!chat.lastMsgAt) patch.lastMsgAt = now
        if (name && (!chat.name || chat.name === formatPhone(chat.phone))) patch.name = name
        if (digits && !chat.phone) patch.phone = digits
        if (Object.keys(patch).length) await this.db.updateChat(pnJid, patch)
      }
    } catch (err) {
      console.warn('[client] ensure contact chat failed', pnJid, err)
    }
  }

  /**
   * Batch-add phone numbers as saved contacts on this WhatsApp account:
   * checks registration, writes the contact via app-state sync (shows up on the
   * primary phone and other devices) and updates the local contact database.
   */
  async addContactsBatch(
    phones: string[],
    onProgress?: (done: number, total: number, info: ContactAddProgress) => void,
  ): Promise<ContactBatchSummary> {
    const sock = this.requireSock()
    const cleaned = phones.map((p) => digitsOnly(p))
    const valid = [...new Set(cleaned.filter((d) => d.length >= 6 && d.length <= 15))]
    let checks = new Map<string, { jid: string; exists: boolean }>()
    try {
      checks = await this.checkNumbersOnWhatsApp(sock, valid)
    } catch (err) {
      console.warn('[client] batch number check failed', err)
    }
    const summary: ContactBatchSummary = { added: 0, existed: 0, missing: 0, invalid: 0, failed: 0, results: [] }
    let keyEnsured = await this.appStateKeyReady()
    const total = cleaned.length
    for (let i = 0; i < cleaned.length; i++) {
      const digits = cleaned[i]
      let status: ContactAddProgress['status'] = 'failed'
      let error: string | undefined
      if (digits.length < 6 || digits.length > 15) {
        status = 'invalid'
      } else {
        try {
          let chk = checks.get(digits)
          if (!chk) {
            try {
              const r = await this.checkNumber(digits)
              chk = r ? { jid: r.jid, exists: r.exists } : { jid: `${digits}@s.whatsapp.net`, exists: false }
            } catch {
              chk = { jid: `${digits}@s.whatsapp.net`, exists: false }
            }
          }
          if (!chk.exists) {
            status = 'missing'
          } else {
            const resJid = jidNormalize(chk.jid || '')
            const lid = resJid.endsWith('@lid') ? resJid : undefined
            const pnJid = `${digits}@s.whatsapp.net`
            const existing = this.db.findContactByLidOrPhone(lid || pnJid) || this.db.getContact(pnJid)
            if (existing?.name) {
              // Already saved in the address book — just make sure the local mapping/phone is filled in.
              await this.db.upsertContact({ jid: pnJid, phone: digits, ...(lid ? { lid } : existing.lid ? { lid: existing.lid } : {}) })
              await this.ensureContactInChatList(pnJid, digits, existing.name || existing.notify || formatPhone(digits))
              status = 'existed'
            } else {
              if (!keyEnsured) keyEnsured = await this.ensureAppStateKey(sock, ['critical_unblock_low'])
              const savedName = (existing?.notify || '').trim() || formatPhone(digits)
              const payload: any = {
                fullName: savedName,
                firstName: savedName,
                saveOnPrimaryAddressbook: true,
                ...(lid ? { lidJid: lid } : {}),
              }
              const addOne = async () => {
                await sock.addOrEditContact(pnJid, payload)
              }
              try {
                await addOne()
              } catch (err: any) {
                const msg = String(err?.message || err)
                if (/app.?state key|not present/i.test(msg) && (await this.ensureAppStateKey(sock, ['critical_unblock_low']))) {
                  keyEnsured = await this.appStateKeyReady()
                  await addOne()
                } else if (/not synchronized/i.test(msg)) {
                  try {
                    await Promise.resolve(sock.resyncAppState?.(['critical_unblock_low'], false))
                  } catch {
                    // ignore
                  }
                  await addOne()
                } else if (/app.?state key|not present/i.test(msg)) {
                  throw new Error('应用状态同步密钥尚未就绪，请稍后重试')
                } else {
                  throw err
                }
              }
              await this.db.upsertContact({
                jid: pnJid,
                phone: digits,
                ...(lid ? { lid } : existing?.lid ? { lid: existing.lid } : {}),
                name: savedName,
                ...(existing?.notify ? { notify: existing.notify } : {}),
              })
              await this.ensureContactInChatList(pnJid, digits, savedName)
              await this.db.recordGrowth('outbound').catch(() => {})
              this.reportOutboundFan(pnJid, savedName)
              status = 'added'
            }
          }
        } catch (err: any) {
          error = String(err?.message || err)
          console.warn('[client] add contact failed', digits, err)
          status = 'failed'
        }
      }
      if (status === 'added') summary.added++
      else if (status === 'existed') summary.existed++
      else if (status === 'missing') summary.missing++
      else if (status === 'invalid') summary.invalid++
      else summary.failed++
      const info: ContactAddProgress = { phone: digits, status, ...(error ? { error } : {}) }
      summary.results.push(info)
      try {
        onProgress?.(i + 1, total, info)
      } catch {
        // ignore
      }
    }
    return summary
  }

  async blockContact(jid: string, block: boolean): Promise<void> {
    const sock = this.requireSock()
    await sock.updateBlockStatus(jid, block ? 'block' : 'unblock')
    if (block) this.blocked.add(jid)
    else this.blocked.delete(jid)
    await this.db.setMeta('blocklist', [...this.blocked])
    await this.db.updateChat(jid, { blocked: block })
    this.events.emit('blocklist', [...this.blocked])
  }

  // ------------------------------------------------------------------ groups
  async refreshGroup(jid: string): Promise<GroupDTO | null> {
    const sock = this.requireSock()
    try {
      const meta = await sock.groupMetadata(jid)
      const g = await this.db.upsertGroup(meta)
      if (g) {
        if (g.joinApproval) await this.fetchGroupJoinRequests(jid).catch(() => {})
        else if (g.joinRequests?.length) await this.db.patchGroup(jid, { joinRequests: [] }).catch(() => {})
      }
      return this.db.getGroup(jid) || g
    } catch (err: any) {
      const code = err?.output?.statusCode
      const raw = String(err?.message || '')
      if (code === 403 || /forbidden/i.test(raw)) {
        // groupMetadata returns 403 "forbidden" when the group is banned /
        // restricted, or when we are no longer a participant. Mark the group
        // so the chat header & composer clearly show it and lock input.
        try {
          const existing = this.db.getGroup(jid)
          if (existing) {
            if (!existing.sendForbidden) await this.db.patchGroup(jid, { sendForbidden: true })
          } else {
            await this.db.upsertGroup({
              id: jid,
              subject: this.db.getChat(jid)?.name || '群组',
              announce: false,
              restrict: false,
              participants: [],
            })
            await this.db.patchGroup(jid, { sendForbidden: true })
          }
        } catch {
          // ignore local patch errors
        }
        const friendly = new Error('此群聊已被封禁或限制发言，或你已不在群组中') as any
        friendly.output = err?.output
        throw friendly
      }
      throw err
    }
  }

  async createGroup(subject: string, participants: string[]): Promise<GroupDTO | null> {
    const sock = this.requireSock()
    const meta = await sock.groupCreate(subject, participants)
    const g = await this.db.upsertGroup(meta)
    if (meta?.id) await this.ensureChatForOutgoing(jidNormalize(meta.id))
    return g
  }

  /** Normalize pending membership-approval requests returned by WhatsApp. */
  private normalizeJoinRequests(rawList: any[]): GroupJoinRequestDTO[] {
    const out: GroupJoinRequestDTO[] = []
    const seen = new Set<string>()
    for (const raw of rawList || []) {
      const r = raw?.attrs || raw || {}
      const rawJid = r.jid || r.id || r.phone_number || r.phoneNumber || r.pn || r.lid
      if (!rawJid) continue
      const jid = jidNormalize(String(rawJid))
      if (!jid || seen.has(jid)) continue
      seen.add(jid)
      const rawPhone = r.phone_number || r.phoneNumber || r.pn || (jid.endsWith('@s.whatsapp.net') ? jidUser(jid) : '')
      const phone = String(rawPhone || '').replace(/\D/g, '') || undefined
      const lid = r.lid ? jidNormalize(String(r.lid)) : jid.endsWith('@lid') ? jid : undefined
      const contact =
        this.db.findContactByLidOrPhone(jid) ||
        (lid ? this.db.findContactByLidOrPhone(lid) : undefined) ||
        (phone ? this.db.getContact(`${phone}@s.whatsapp.net`) : undefined)
      const rawTs = toNumber(r.t || r.timestamp || r.requested_at || 0)
      const requestedAt = rawTs ? (rawTs < 1e12 ? rawTs * 1000 : rawTs) : undefined
      out.push({
        jid,
        lid,
        phone,
        name: r.name || r.notify || contact?.name || undefined,
        notify: r.notify || contact?.notify || undefined,
        method: r.request_method || r.method || r.join_method || undefined,
        requestedAt,
      })
    }
    return out
  }

  /** Fetch pending "approve to join" requests for a group with joinApproval enabled. */
  async fetchGroupJoinRequests(jid: string): Promise<GroupJoinRequestDTO[]> {
    const g = this.db.getGroup(jid)
    if (!g) return []
    if (!g.joinApproval) {
      if (g.joinRequests?.length) await this.db.patchGroup(jid, { joinRequests: [] }).catch(() => {})
      return []
    }
    try {
      const sock = this.requireSock()
      const fn = (sock as any).groupRequestParticipantsList
      if (typeof fn !== 'function') return g.joinRequests || []
      const raw = await fn.call(sock, jid)
      const list = this.normalizeJoinRequests(Array.isArray(raw) ? raw : [])
      await this.db.patchGroup(jid, { joinRequests: list })
      return list
    } catch (err: any) {
      console.warn('[client] fetch group join requests failed', jid, err?.message || err)
      return this.db.getGroup(jid)?.joinRequests || []
    }
  }

  /** Approve or reject pending join requests (admin only). */
  async updateGroupJoinRequests(jid: string, participants: string[], action: 'approve' | 'reject'): Promise<void> {
    if (!participants.length) return
    const sock = this.requireSock()
    const res: any = await (sock as any).groupRequestParticipantsUpdate(jid, participants, action)
    const failed = (Array.isArray(res) ? res : []).filter(
      (r: any) => r && r.status !== undefined && String(r.status) !== '200' && String(r.status) !== '0',
    )
    if (failed.length) console.warn('[client] join request action failed', action, failed)
    await this.fetchGroupJoinRequests(jid).catch(() => {})
    await this.refreshGroup(jid).catch(() => {})
    if (failed.length) {
      throw new Error(failed.length === participants.length ? '审批操作失败（可能需要管理员权限）' : '部分加入请求处理失败')
    }
  }

  async updateGroupParticipants(jid: string, participants: string[], action: 'add' | 'remove' | 'promote' | 'demote'): Promise<any> {
    const sock = this.requireSock()
    const res = await sock.groupParticipantsUpdate(jid, participants, action)
    await this.refreshGroup(jid).catch(() => {})
    return res
  }

  /** Change the group profile picture (admin or allowed by group info-edit settings). */
  async updateGroupAvatar(jid: string, blob: Blob): Promise<void> {
    const sock = this.requireSock()
    const buffer = await this.prepareAvatarBlob(blob)
    await sock.updateProfilePicture(jid, buffer)
    await new Promise((r) => setTimeout(r, 700))
    try {
      await this.refreshAvatar(jid, true)
    } catch {
      // ignore
    }
    await this.refreshGroup(jid).catch(() => {})
  }

  /** Remove the group profile picture. */
  async removeGroupAvatar(jid: string): Promise<void> {
    const sock = this.requireSock()
    await sock.removeProfilePicture(jid)
    await new Promise((r) => setTimeout(r, 400))
    await this.db.updateChat(jid, { avatar: null, avatarFetchedAt: Date.now() }).catch(() => {})
    try {
      await this.refreshAvatar(jid, true)
    } catch {
      // ignore
    }
  }

  async updateGroupSettings(
    jid: string,
    patch: { subject?: string; description?: string; announce?: boolean; locked?: boolean; approval?: boolean; ephemeral?: number | null; memberAddMode?: boolean },
  ): Promise<void> {
    const sock = this.requireSock()
    if (patch.subject !== undefined) await sock.groupUpdateSubject(jid, patch.subject)
    if (patch.description !== undefined) await sock.groupUpdateDescription(jid, patch.description)
    if (patch.announce !== undefined) await sock.groupSettingUpdate(jid, patch.announce ? 'announcement' : 'not_announcement')
    if (patch.locked !== undefined) await sock.groupSettingUpdate(jid, patch.locked ? 'locked' : 'unlocked')
    if (patch.approval !== undefined) await sock.groupJoinApprovalMode(jid, patch.approval ? 'on' : 'off')
    if (patch.ephemeral !== undefined) await sock.groupToggleEphemeral(jid, patch.ephemeral || 0)
    if (patch.memberAddMode !== undefined) await sock.groupMemberAddMode(jid, patch.memberAddMode ? 'all_member_add' : 'admin_add')
    await this.refreshGroup(jid).catch(() => {})
  }

  async leaveGroup(jid: string): Promise<void> {
    const sock = this.requireSock()
    await sock.groupLeave(jid)
    const g = this.db.getGroup(jid)
    const meId = this.snapshot.me?.jid
    if (g && meId) {
      await this.db.patchGroup(jid, { participants: g.participants.filter((p) => p.jid !== meId) })
    }
  }

  async getGroupInviteCode(jid: string, refresh = false): Promise<string | undefined> {
    const sock = this.requireSock()
    const g = this.db.getGroup(jid)
    if (!refresh && g?.inviteCode) return g.inviteCode
    const code = refresh ? await sock.groupRevokeInvite(jid) : await sock.groupInviteCode(jid)
    if (code) await this.db.patchGroup(jid, { inviteCode: code })
    return code
  }

  async revokeGroupInvite(jid: string): Promise<string | undefined> {
    const sock = this.requireSock()
    const code = await sock.groupRevokeInvite(jid)
    if (code) await this.db.patchGroup(jid, { inviteCode: code })
    return code
  }

  async joinGroup(codeOrLink: string): Promise<string | undefined> {
    const sock = this.requireSock()
    const code = codeOrLink.trim().replace(/^https?:\/\/chat\.whatsapp\.com\//i, '').split('?')[0]
    if (!code) throw new Error('无效的群组邀请链接')
    const res = await sock.groupAcceptInvite(code)
    const jid = jidNormalize(res || '')
    if (jid) {
      await this.refreshGroup(jid).catch(() => {})
      await this.ensureChatForOutgoing(jid)
    }
    return jid || undefined
  }

  async getGroupInviteInfo(codeOrLink: string): Promise<GroupDTO | null> {
    const sock = this.requireSock()
    const code = codeOrLink.trim().replace(/^https?:\/\/chat\.whatsapp\.com\//i, '').split('?')[0]
    const meta = await sock.groupGetInviteInfo(code)
    return meta ? { jid: jidNormalize(meta.id), subject: meta.subject || '', description: meta.desc, owner: meta.owner, announce: !!meta.announce, restrict: !!meta.restrict, joinApproval: !!meta.joinApprovalMode, memberAddMode: !!meta.memberAddMode, ephemeral: meta.ephemeralDuration, participants: [], createdAt: meta.creation } : null
  }

  // ------------------------------------------------------------------ status / stories
  private async statusJidList(): Promise<string[]> {
    const list = new Set<string>()
    const me = this.snapshot.me
    if (me?.jid) list.add(me.jid)
    for (const c of this.db.allContacts()) {
      if (c.jid.endsWith('@s.whatsapp.net')) list.add(c.jid)
    }
    for (const chat of this.db.allChats()) {
      if (chat.type === 'dm' && chat.jid.endsWith('@s.whatsapp.net')) list.add(chat.jid)
    }
    return [...list]
  }

  async postTextStatus(text: string, opts: { backgroundColor?: string; font?: number } = {}): Promise<MessageDTO | undefined> {
    const sock = this.requireSock()
    const list = await this.statusJidList()
    const msgId = genMsgId()
    const ts = Math.floor(Date.now() / 1000)
    const backgroundColor = opts.backgroundColor || '#25D366'
    const font = opts.font ?? 1
    const optimistic: MessageDTO = {
      id: `status@broadcast:${msgId}`,
      chatJid: 'status@broadcast',
      msgId,
      fromMe: true,
      fromJid: this.snapshot.me?.jid || '',
      participant: this.snapshot.me?.jid,
      ts,
      content: { type: 'text', text },
      text,
      status: 1,
      pending: true,
      raw: { key: { remoteJid: 'status@broadcast', fromMe: true, id: msgId, participant: this.snapshot.me?.jid }, message: { extendedTextMessage: { text, backgroundArgb: 0xff25d366 } }, messageTimestamp: ts },
    }
    const sent = await sock.sendMessage('status@broadcast', { text }, { messageId: msgId, timestamp: new Date(ts * 1000), backgroundColor, font, statusJidList: list })
    if (sent) await this.handleIncomingWA(sent, 'append')
    else await this.db.putMessage(optimistic, { updateChat: false })
    return (await this.db.findMessage('status@broadcast', msgId)) || undefined
  }

  async postMediaStatus(
    file: Blob,
    kind: 'image' | 'video',
    opts: { caption?: string } = {},
  ): Promise<void> {
    const sock = this.requireSock()
    const list = await this.statusJidList()
    const prepared = kind === 'image' ? await prepareImage(file) : await prepareVideo(file)
    const payload: any =
      kind === 'image'
        ? { image: prepared.buffer, caption: opts.caption, mimetype: prepared.mimetype, width: prepared.width, height: prepared.height, jpegThumbnail: prepared.jpegThumbnail }
        : { video: prepared.buffer, caption: opts.caption, mimetype: prepared.mimetype, width: prepared.width, height: prepared.height, seconds: prepared.seconds, jpegThumbnail: prepared.jpegThumbnail }
    const sent = await sock.sendMessage('status@broadcast', payload, { statusJidList: list })
    if (sent) await this.handleIncomingWA(sent, 'append')
  }

  async viewStatuses(items: StatusItem[]): Promise<void> {
    const sock = this.sock
    const ids: string[] = []
    const keys: any[] = []
    for (const it of items) {
      if (it.viewed) continue
      ids.push(it.msgId)
      if (!it.fromMe && it.message.raw?.key) keys.push(it.message.raw.key)
    }
    if (!ids.length) return
    if (sock && keys.length) {
      try {
        await sock.readMessages(keys)
      } catch (err) {
        console.warn('[client] status read receipts failed', err)
      }
    }
    await this.db.markStatusesViewed(ids)
  }

  async deleteStatus(message: MessageDTO): Promise<void> {
    const sock = this.requireSock()
    const key = this.keyForMessage(message)
    await sock.sendMessage('status@broadcast', { delete: key })
    await this.db.deleteMessagesLocal('status@broadcast', [message.msgId])
  }

  async getStatusGroups() {
    return this.db.getStatusGroups(this.meJids())
  }

  // ------------------------------------------------------------------ history backfill
  async fetchMoreHistory(chatJid: string): Promise<boolean> {
    const sock = this.requireSock()
    const msgs = await this.db.loadMessages(chatJid)
    const oldest = msgs.find((m) => m.raw?.key && m.content.type !== 'system')
    if (!oldest?.raw?.key) return false
    const key = { ...oldest.raw.key, remoteJid: oldest.raw.key.remoteJid || chatJid }
    await sock.fetchMessageHistory(50, key, oldest.ts)
    return true
  }
}

// ---------------------------------------------------------------------------
// helpers outside class
// ---------------------------------------------------------------------------

function sanitizeRaw(msg: any, ts: number): any {
  try {
    return { ...msg, messageTimestamp: ts }
  } catch {
    return msg
  }
}

function groupDTOToMetadata(g: GroupDTO): any {
  const participants = g.participants.map((p) => ({
    id: p.lid || p.jid,
    phoneNumber: p.phone ? `${p.phone}@s.whatsapp.net` : p.jid.endsWith('@s.whatsapp.net') ? p.jid : undefined,
    lid: p.lid,
    name: p.name,
    notify: p.notify,
    admin: p.admin || null,
    isAdmin: p.admin === 'admin' || p.admin === 'superadmin',
    isSuperAdmin: p.admin === 'superadmin',
  }))
  return {
    id: g.jid,
    subject: g.subject,
    desc: g.description,
    owner: g.owner,
    participants,
    size: participants.length,
    announce: g.announce,
    restrict: g.restrict,
    joinApprovalMode: g.joinApproval,
    memberAddMode: g.memberAddMode,
    ephemeralDuration: g.ephemeral,
    creation: g.createdAt,
    linkedParent: g.linkedParent,
    isCommunity: g.isCommunity,
  }
}

// ---------------------------------------------------------------------------
// Active-account client proxy
// UI components call `wa.*` and operate on the account currently opened in
// chat view. AccountManager sets the active client when switching accounts.
// ---------------------------------------------------------------------------

let activeClient: WaClient | null = null

export function setActiveClient(client: WaClient | null) {
  activeClient = client
}

export function getActiveClient(): WaClient | null {
  return activeClient
}

export const wa: WaClient = new Proxy({} as WaClient, {
  get(_target, prop) {
    const t = activeClient
    if (!t) {
      if (prop === 'getSnapshot') return () => ({ status: 'idle' }) as ConnectionSnapshot
      if (prop === 'getPresence') return () => undefined
      if (prop === 'isBlocked') return () => false
      return () => undefined
    }
    const v = (t as any)[prop]
    return typeof v === 'function' ? v.bind(t) : v
  },
}) as WaClient
