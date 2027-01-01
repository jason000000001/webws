// Backend integration for MD.Message.Client:
// - system login / logout / auth token storage
// - inbound (来访) and outbound (主动圈粉) fan event reporting
// - contact custom profile read/save

import smCrypto from 'sm-crypto'

const API_BASE_KEY = 'webws:apiBase'
const TOKEN_KEY = 'webws:authToken'
const REFRESH_KEY = 'webws:authRefresh'
const USER_KEY = 'webws:authUser'
const REMEMBER_ACCOUNT_KEY = 'webws:auth:lastAccount'
const AUTH_DIRECT_KEY = 'webws:authDirect'
const SESSION_KEY = 'webws:authSession'

export const DEFAULT_SM2_PUBLIC_KEY =
  '04296E046812EDE8F2D4BBEE8D34F53641C2B10D5EE1576E5B21AFB4F4F4108B65E5D2303320D006B63501308532E6C0D1435262C655A754E4AB98BAE9EE49CA99'

export class ApiError extends Error {
  status: number
  body: any
  constructor(status: number, message: string, body?: any) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

function safeStorageGet(key: string): string {
  try {
    return localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}

function safeStorageSet(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

export function normalizeApiBase(raw: string): string {
  let v = String(raw || '').trim()
  if (!v) return ''
  if (!/^https?:\/\//i.test(v) && !v.startsWith('/')) v = `http://${v}`
  if (v === '/') return ''
  return v.replace(/\/+$/, '')
}

export function getApiBase(): string {
  const saved = safeStorageGet(API_BASE_KEY)
  if (saved) return normalizeApiBase(saved)
  const env = String((import.meta as any).env?.VITE_API_BASE || '').trim()
  return normalizeApiBase(env)
}

export function setApiBase(base: string) {
  safeStorageSet(API_BASE_KEY, normalizeApiBase(base))
}

export function apiUrl(path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`
  const base = getApiBase()
  if (!base) return p
  if (base.startsWith('/')) return `${base}${p}`
  return `${base}${p}`
}

/** 主后端认证服务地址，后端代理不可达时由浏览器直接回退调用。 */
export function getMainAuthBase(): string {
  const env = String((import.meta as any).env?.VITE_MAIN_AUTH_BASE || '').trim()
  return normalizeApiBase(env || 'http://47.83.136.120:32000')
}

function isBackendUnreachable(err: any): boolean {
  return err instanceof ApiError && (err.status === 0 || err.status === 500 || err.status === 502 || err.status === 503 || err.status === 504)
}

async function mainAuthRequest<T = any>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const method = options.method || 'GET'
  const headers: Record<string, string> = { ...(options.headers || {}) }
  const token = getAuthToken()
  if (options.auth !== false && token) headers.Authorization = `Bearer ${token}`
  const sessionId = getAuthSessionId()
  if (options.auth !== false && sessionId) headers['X-WebWS-Session'] = sessionId
  let bodyInit: any = options.body
  if (bodyInit !== undefined && bodyInit !== null && typeof bodyInit !== 'string') {
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json'
    bodyInit = JSON.stringify(bodyInit)
  }
  let res: Response
  try {
    res = await fetch(`${getMainAuthBase()}${path}`, { method, headers, body: bodyInit })
  } catch (err: any) {
    throw new ApiError(0, `无法连接主后端：${err?.message || err}`, null)
  }
  const text = await res.text().catch(() => '')
  let data: any = null
  if (text) {
    try { data = JSON.parse(text) } catch { data = text }
  }
  if (!res.ok) {
    if (res.status === 401 && options.auth !== false && !options.suppressAuthEvent) {
      const msg = errorMessageFrom(data, res.status)
      const kicked = !!(data && typeof data === 'object' && (data as any).kicked)
      emitAuthExpired(msg, kicked)
    }
    throw new ApiError(res.status, errorMessageFrom(data, res.status), data)
  }
  return data as T
}

export function getAuthToken(): string {
  return safeStorageGet(TOKEN_KEY)
}

export function getRefreshToken(): string {
  return safeStorageGet(REFRESH_KEY)
}

export function setAuthTokens(accessToken?: string | null, refreshToken?: string | null) {
  if (accessToken !== undefined && accessToken !== null) safeStorageSet(TOKEN_KEY, accessToken)
  if (refreshToken !== undefined && refreshToken !== null) safeStorageSet(REFRESH_KEY, refreshToken)
}

export function clearAuthStorage() {
  safeStorageSet(TOKEN_KEY, '')
  safeStorageSet(REFRESH_KEY, '')
  safeStorageSet(USER_KEY, '')
  safeStorageSet(AUTH_DIRECT_KEY, '')
  safeStorageSet(SESSION_KEY, '')
}

export function getAuthSessionId(): string {
  return safeStorageGet(SESSION_KEY)
}

export function setAuthSessionId(sessionId: string) {
  safeStorageSet(SESSION_KEY, sessionId)
}

function isDirectAuth(): boolean {
  return safeStorageGet(AUTH_DIRECT_KEY) === '1'
}

export function getLastLoginAccount(): string {
  return safeStorageGet(REMEMBER_ACCOUNT_KEY)
}

export function setLastLoginAccount(account: string) {
  safeStorageSet(REMEMBER_ACCOUNT_KEY, account)
}

export function getCachedAuthUser(): BackendUser | null {
  try {
    const raw = safeStorageGet(USER_KEY)
    return raw ? (JSON.parse(raw) as BackendUser) : null
  } catch {
    return null
  }
}

function cacheAuthUser(user: BackendUser | null) {
  safeStorageSet(USER_KEY, user ? JSON.stringify(user) : '')
}

function emitAuthExpired(message?: string, kicked?: boolean) {
  try {
    window.dispatchEvent(new CustomEvent('webws:auth-expired', { detail: { message, kicked: !!kicked } }))
  } catch {
    // ignore
  }
}

function pick(obj: any, name: string): any {
  if (!obj || typeof obj !== 'object') return undefined
  if (Object.prototype.hasOwnProperty.call(obj, name)) return obj[name]
  const lower = name.toLowerCase()
  for (const k of Object.keys(obj)) {
    if (k.toLowerCase() === lower) return obj[k]
  }
  return undefined
}

function errorMessageFrom(body: any, status: number): string {
  const msg =
    pick(body, 'message') ||
    pick(body, 'msg') ||
    pick(body, 'error') ||
    pick(body, 'errorMessage') ||
    (typeof body === 'string' ? body : '')
  return String(msg || `请求失败（HTTP ${status}）`)
}

interface ApiRequestOptions {
  method?: string
  body?: any
  headers?: Record<string, string>
  auth?: boolean
  allow404?: boolean
  suppressAuthEvent?: boolean
}

export async function apiRequest<T = any>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const method = options.method || 'GET'
  const headers: Record<string, string> = { ...(options.headers || {}) }
  const token = getAuthToken()
  if (options.auth !== false && token) headers.Authorization = `Bearer ${token}`
  const sessionId = getAuthSessionId()
  if (options.auth !== false && sessionId) headers['X-WebWS-Session'] = sessionId
  let bodyInit: any = options.body
  if (bodyInit !== undefined && bodyInit !== null && !(bodyInit instanceof FormData) && typeof bodyInit !== 'string') {
    if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json'
    bodyInit = JSON.stringify(bodyInit)
  } else if (method !== 'GET' && method !== 'HEAD' && bodyInit !== undefined && !headers['Content-Type'] && !headers['content-type']) {
    headers['Content-Type'] = 'application/json'
  }
  let res: Response
  try {
    res = await fetch(apiUrl(path), { method, headers, body: bodyInit })
  } catch (err: any) {
    throw new ApiError(0, `无法连接服务器：${err?.message || err}`, null)
  }
  const text = await res.text().catch(() => '')
  let data: any = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  if (res.status === 404 && options.allow404) return null as T
  if (!res.ok) {
    if (res.status === 401 && options.auth !== false) {
      const msg = errorMessageFrom(data, res.status)
      const kicked = !!(data && typeof data === 'object' && (data as any).kicked)
      if (!options.suppressAuthEvent) emitAuthExpired(msg, kicked)
    }
    throw new ApiError(res.status, errorMessageFrom(data, res.status), data)
  }
  return data as T
}

export interface BackendUser {
  userId?: string
  userName?: string
  account?: string
  tenantId?: string
  raw?: any
}

function normalizeUserInfo(raw: any, loginAccount?: string): BackendUser {
  const root = pick(raw, 'result') ?? pick(raw, 'data') ?? raw
  const src = root && typeof root === 'object' ? root : {}
  const userId = String(pick(src, 'userId') ?? pick(src, 'id') ?? '')
  const userName = String(
    pick(src, 'userName') ?? pick(src, 'name') ?? pick(src, 'account') ?? pick(src, 'nickName') ?? loginAccount ?? '',
  )
  const tenantId = String(pick(src, 'tenantId') ?? '')
  return { userId, userName, account: loginAccount, tenantId, raw }
}

export async function fetchPublicKey(): Promise<string> {
  try {
    const data: any = await apiRequest('/api/auth/publicKey', { auth: false, suppressAuthEvent: true })
    const body = pick(data, 'data') ?? pick(data, 'result') ?? data
    const key = String(pick(body, 'publicKey') ?? pick(data, 'publicKey') ?? '').trim()
    if (key) return key
  } catch {
    // fall back to configured default key
  }
  return DEFAULT_SM2_PUBLIC_KEY
}

function encryptPassword(plain: string, publicKey: string): string {
  if (!plain) return ''
  if (!publicKey) return plain
  try {
    const encrypt = (smCrypto as any)?.sm2?.doEncrypt
    if (typeof encrypt === 'function') {
      // C1C3C2 order (same as the main backend CryptogramUtil).
      return encrypt(plain, publicKey, 1)
    }
  } catch (err) {
    console.warn('[auth] SM2 encryption failed, sending plaintext password', err)
  }
  return plain
}

function findTokenInBody(body: any): { accessToken?: string; refreshToken?: string } {
  const root = pick(body, 'result') ?? pick(body, 'data') ?? body
  const accessToken = pick(body, 'accessToken') ?? pick(root, 'accessToken') ?? pick(body, 'token') ?? pick(root, 'token')
  const refreshToken = pick(body, 'refreshToken') ?? pick(root, 'refreshToken')
  return {
    accessToken: accessToken ? String(accessToken) : undefined,
    refreshToken: refreshToken ? String(refreshToken) : undefined,
  }
}

export async function fetchAuthUser(accountHint?: string, suppressAuthEvent = false): Promise<BackendUser | null> {
  const token = getAuthToken()
  if (!token) return null
  let raw: any
  if (isDirectAuth()) {
    try {
      raw = await mainAuthRequest('/api/externalSysAuth/userInfo', { suppressAuthEvent })
    } catch (err) {
      if (!isBackendUnreachable(err)) throw err
      raw = await apiRequest('/api/auth/userInfo', { suppressAuthEvent })
    }
  } else {
    try {
      raw = await apiRequest('/api/auth/userInfo', { suppressAuthEvent })
    } catch (err) {
      if (!isBackendUnreachable(err)) throw err
      raw = await mainAuthRequest('/api/externalSysAuth/userInfo', { suppressAuthEvent })
    }
  }
  const user = normalizeUserInfo(raw, accountHint || getCachedAuthUser()?.account)
  cacheAuthUser(user)
  return user
}

/** Login with account + SM2-encrypted password and store the returned access token. */
export async function loginWithAccount(account: string, password: string): Promise<{ user: BackendUser | null }> {
  const acc = String(account || '').trim()
  const pwd = String(password || '')
  if (!acc) throw new Error('请输入账号')
  if (!pwd) throw new Error('请输入密码')
  const publicKey = await fetchPublicKey()
  const encPwd = encryptPassword(pwd, publicKey)
  let res: Response | null = null
  const requestBody = JSON.stringify({ account: acc, password: encPwd, loginMode: 1 })
  const parseLogin = (resp: Response, respBody: any) => {
    if (!resp.ok) throw new ApiError(resp.status, errorMessageFrom(respBody, resp.status), respBody)
    const code = pick(respBody, 'code')
    if (code !== undefined && code !== null && code !== 0 && code !== 200) {
      throw new ApiError(resp.status, errorMessageFrom(respBody, resp.status), respBody)
    }
    const bodyTokens = findTokenInBody(respBody)
    const accessToken =
      resp.headers.get('access-token') || resp.headers.get('Access-Token') || bodyTokens.accessToken || ''
    const refreshToken =
      resp.headers.get('x-access-token') || resp.headers.get('X-Access-Token') || bodyTokens.refreshToken || ''
    const sessionId = resp.headers.get('x-webws-session') || resp.headers.get('X-WebWS-Session') || ''
    if (!accessToken) throw new ApiError(resp.status, '登录成功，但服务器未返回访问令牌（access-token）', respBody)
    return { accessToken, refreshToken, sessionId, body: respBody }
  }
  const doLogin = async (url: string) => {
    try {
      res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: requestBody })
    } catch (err: any) {
      throw new ApiError(0, `无法连接服务器：${err?.message || err}`, null)
    }
    const text = await res.text().catch(() => '')
    let body: any = null
    if (text) {
      try {
        body = JSON.parse(text)
      } catch {
        body = text
      }
    }
    return parseLogin(res, body)
  }
  let login: { accessToken: string; refreshToken: string; sessionId: string; body: any }
  let usedDirect = false
  try {
    login = await doLogin(apiUrl('/api/auth/login'))
  } catch (err) {
    if (!isBackendUnreachable(err)) throw err
    try {
      login = await doLogin(`${getMainAuthBase()}/api/externalSysAuth/login`)
      usedDirect = true
    } catch (err2: any) {
      if (err2 instanceof ApiError && (err2.status === 0 || err2.message.includes('Failed to fetch'))) {
        throw new ApiError(502, '主后端登录服务暂不可达，请稍后重试', null)
      }
      throw err2
    }
  }
  const { accessToken, refreshToken, body } = login
  setAuthTokens(accessToken, refreshToken)
  const sessionId = login.sessionId || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `s_${Date.now()}_${Math.random().toString(36).slice(2)}`)
  setAuthSessionId(sessionId)
  safeStorageSet(AUTH_DIRECT_KEY, usedDirect ? '1' : '')
  setLastLoginAccount(acc)
  let user: BackendUser | null = normalizeUserInfo(body, acc)
  // Fetch detailed profile (best effort; token is already valid for backend APIs).
  try {
    const info = usedDirect
      ? normalizeUserInfo(await mainAuthRequest('/api/externalSysAuth/userInfo'), acc)
      : await fetchAuthUser(acc)
    if (info && (info.userId || info.userName)) user = info
    cacheAuthUser(user)
  } catch (err) {
    console.warn('[auth] userInfo fetch failed after login', err)
    cacheAuthUser(user)
  }
  return { user }
}

export async function logoutBackend(): Promise<void> {
  const token = getAuthToken()
  try {
    if (token) {
      try {
        await apiRequest('/api/auth/logout', { method: 'POST', suppressAuthEvent: true })
      } catch (err) {
        if (!isBackendUnreachable(err)) throw err
        await mainAuthRequest('/api/externalSysAuth/logout', { method: 'POST', suppressAuthEvent: true })
      }
    }
  } catch (err) {
    console.warn('[auth] backend logout failed', err)
  } finally {
    clearAuthStorage()
  }
}

/** Verify a stored token; returns user on success, null when the token is missing/invalid. */
export async function verifyStoredSession(): Promise<{ user: BackendUser | null; offline?: boolean }> {
  const token = getAuthToken()
  if (!token) return { user: null }
  try {
    const user = await fetchAuthUser(undefined, true)
    return { user: user || normalizeUserInfo(null, getCachedAuthUser()?.account) }
  } catch (err: any) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      const kicked = !!(err.body && typeof err.body === 'object' && (err.body as any).kicked)
      const msg = kicked ? err.message : undefined
      clearAuthStorage()
      if (kicked) emitAuthExpired(msg, true)
      return { user: null }
    }
    // Network / upstream temporarily unavailable: keep token and show login with retry option.
    return { user: getCachedAuthUser(), offline: true }
  }
}

// ------------------------------------------------------------------ growth / fan events
export function accountUidFromMe(me: any): string {
  if (!me) return ''
  const phone = String(me.phone || '').replace(/\D/g, '')
  if (phone) return phone
  const jid = String(me.jid || me.id || '')
  const user = jid.split('@')[0].split(':')[0].replace(/\D/g, '')
  return user
}

export function contactIdFromJid(jid?: string | null, phone?: string | null): string {
  const digits = String(phone || '').replace(/\D/g, '')
  if (digits) return digits
  const j = String(jid || '')
  const user = j.split('@')[0].split(':')[0]
  if (/^\d+$/.test(user)) return user
  return j
}

export async function reportPassiveFan(input: { uid: string; contactId: string; pushname?: string }): Promise<void> {
  if (!getAuthToken()) return
  if (!input.uid || !input.contactId) return
  await apiRequest('/api/fans/passive', {
    method: 'POST',
    body: {
      BotID: input.uid,
      ContactId: input.contactId,
      Pushname: input.pushname || '',
      Source: '被动',
      Timestamp: Date.now(),
    },
    suppressAuthEvent: true,
  })
}

export async function reportActiveFan(input: { uid: string; contactId: string; message?: string }): Promise<void> {
  if (!getAuthToken()) return
  if (!input.uid || !input.contactId) return
  await apiRequest('/api/fans/active', {
    method: 'POST',
    body: {
      Uid: input.uid,
      ContactId: input.contactId,
      Message: input.message || '',
    },
    suppressAuthEvent: true,
  })
}

// ------------------------------------------------------------------ contact custom profile
export interface ContactRemarkProfile {
  NickName: string
  Age: number | null
  Gender: string
  Region: string
  Note: string
  Extra: Record<string, string>
}

export interface ContactProfile {
  Uid: string
  ContactId: string
  NickName: string
  Remark: ContactRemarkProfile
  Groups: string[]
}

export function normalizeContactProfile(raw: any): ContactProfile {
  const src = pick(raw, 'result') ?? pick(raw, 'data') ?? raw
  const o = src && typeof src === 'object' ? src : {}
  const r = pick(o, 'remark') || {}
  const rawExtra = pick(r, 'extra')
  const extra: Record<string, string> = {}
  if (rawExtra && typeof rawExtra === 'object' && !Array.isArray(rawExtra)) {
    for (const [k, v] of Object.entries(rawExtra)) {
      if (k) extra[String(k)] = v === null || v === undefined ? '' : String(v)
    }
  }
  const rawGroups = pick(o, 'groups')
  const ageRaw = pick(r, 'age')
  const ageNum = ageRaw === null || ageRaw === undefined || ageRaw === '' ? null : Number(ageRaw)
  return {
    Uid: String(pick(o, 'uid') ?? ''),
    ContactId: String(pick(o, 'contactId') ?? ''),
    NickName: String(pick(o, 'nickName') ?? ''),
    Remark: {
      NickName: String(pick(r, 'nickName') ?? ''),
      Age: ageNum !== null && Number.isFinite(ageNum) ? Math.round(ageNum) : null,
      Gender: String(pick(r, 'gender') ?? ''),
      Region: String(pick(r, 'region') ?? ''),
      Note: String(pick(r, 'note') ?? ''),
      Extra: extra,
    },
    Groups: Array.isArray(rawGroups) ? rawGroups.map((g: any) => String(g)).filter(Boolean) : [],
  }
}

export async function fetchContactProfile(uid: string, contactId: string): Promise<ContactProfile | null> {
  if (!getAuthToken() || !uid || !contactId) return null
  const raw = await apiRequest(
    `/api/fans/${encodeURIComponent(uid)}/${encodeURIComponent(contactId)}`,
    { method: 'GET', allow404: true, suppressAuthEvent: true },
  )
  if (!raw) return null
  return normalizeContactProfile(raw)
}

export async function saveContactProfile(uid: string, contactId: string, profile: ContactProfile): Promise<ContactProfile> {
  const body = {
    Uid: uid,
    ContactId: contactId,
    NickName: profile.NickName || '',
    Remark: {
      NickName: profile.Remark?.NickName || '',
      Age: profile.Remark?.Age ?? null,
      Gender: profile.Remark?.Gender || '',
      Region: profile.Remark?.Region || '',
      Note: profile.Remark?.Note || '',
      Extra: profile.Remark?.Extra || {},
    },
    Groups: Array.isArray(profile.Groups) ? profile.Groups : [],
  }
  const raw = await apiRequest(
    `/api/fans/${encodeURIComponent(uid)}/${encodeURIComponent(contactId)}`,
    { method: 'PUT', body, suppressAuthEvent: true },
  )
  const normalized = normalizeContactProfile(raw)
  return normalized.ContactId ? normalized : normalizeContactProfile(body)
}

// ------------------------------------------------------------------ account device storage
export interface BackendDeviceRecord {
  DeviceKey: string
  Phone: string
  Jid: string
  Lid: string
  Name: string
  Remark: string
  Avatar: string
  AddedAt: number
  LastConnectedAt: number
  LoggedOut: boolean
  Auth: Record<string, string>
  Me: any
  Chats: any[]
  Contacts: any[]
  Groups: any[]
  Messages: any[]
}

function normalizeBackendDevice(raw: any): BackendDeviceRecord {
  const rawAuth = pick(raw, 'auth')
  const auth: Record<string, string> = {}
  if (rawAuth && typeof rawAuth === 'object' && !Array.isArray(rawAuth)) {
    for (const [k, v] of Object.entries(rawAuth)) {
      if (!k) continue
      if (typeof v === 'string') auth[k] = v
      else if (v !== null && v !== undefined) auth[k] = JSON.stringify(v)
    }
  }
  return {
    DeviceKey: String(pick(raw, 'deviceKey') ?? pick(raw, 'device_key') ?? ''),
    Phone: String(pick(raw, 'phone') ?? ''),
    Jid: String(pick(raw, 'jid') ?? ''),
    Lid: String(pick(raw, 'lid') ?? ''),
    Name: String(pick(raw, 'name') ?? ''),
    Remark: String(pick(raw, 'remark') ?? ''),
    Avatar: String(pick(raw, 'avatar') ?? ''),
    AddedAt: Number(pick(raw, 'addedAt') ?? 0) || 0,
    LastConnectedAt: Number(pick(raw, 'lastConnectedAt') ?? 0) || 0,
    LoggedOut: !!pick(raw, 'loggedOut'),
    Auth: auth,
    Me: pick(raw, 'me') ?? null,
    Chats: Array.isArray(pick(raw, 'chats')) ? pick(raw, 'chats') : [],
    Contacts: Array.isArray(pick(raw, 'contacts')) ? pick(raw, 'contacts') : [],
    Groups: Array.isArray(pick(raw, 'groups')) ? pick(raw, 'groups') : [],
    Messages: Array.isArray(pick(raw, 'messages')) ? pick(raw, 'messages') : [],
  }
}

/**
 * Read WhatsApp device login records stored on the backend for the current
 * system USERID. The message backups dominate the payload, so they are left
 * out unless asked for (needed only when importing a device).
 */
export async function fetchBackendDevices(opts: { includeMessages?: boolean } = {}): Promise<BackendDeviceRecord[]> {
  if (!getAuthToken()) return []
  try {
    const raw: any = await apiRequest(opts.includeMessages === false ? '/api/devices?includeMessages=false' : '/api/devices', { suppressAuthEvent: true })
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : Array.isArray(raw?.result) ? raw.result : []
    return list.map(normalizeBackendDevice).filter((d: BackendDeviceRecord) => d.DeviceKey)
  } catch (err) {
    console.warn('[device] load backend devices failed', err)
    return []
  }
}

/** Upsert one WhatsApp device login record on the backend, indexed by system USERID. */
export async function saveBackendDevice(record: BackendDeviceRecord): Promise<void> {
  if (!getAuthToken() || !record.DeviceKey) return
  await apiRequest(`/api/devices/${encodeURIComponent(record.DeviceKey)}`, {
    method: 'PUT',
    body: {
      DeviceKey: record.DeviceKey,
      Phone: record.Phone || '',
      Jid: record.Jid || '',
      Lid: record.Lid || '',
      Name: record.Name || '',
      Remark: record.Remark || '',
      Avatar: record.Avatar || '',
      AddedAt: record.AddedAt || 0,
      LastConnectedAt: record.LastConnectedAt || 0,
      LoggedOut: !!record.LoggedOut,
      Auth: record.Auth || {},
      Me: record.Me ?? null,
      Chats: Array.isArray(record.Chats) ? record.Chats : [],
      Contacts: Array.isArray(record.Contacts) ? record.Contacts : [],
      Groups: Array.isArray(record.Groups) ? record.Groups : [],
      Messages: Array.isArray(record.Messages) ? record.Messages : [],
    },
    suppressAuthEvent: true,
  })
}

/** Remove one WhatsApp device login record from the backend. */
export async function deleteBackendDevice(deviceKey: string): Promise<void> {
  if (!getAuthToken() || !deviceKey) return
  await apiRequest(`/api/devices/${encodeURIComponent(deviceKey)}`, {
    method: 'DELETE',
    suppressAuthEvent: true,
  })
}
