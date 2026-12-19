// System account single-sign-on presence socket. The backend keeps only the
// newest login session for a system USERID; when another browser logs into the
// same account this socket is closed with code 4001 and the UI returns to the
// login page immediately.

import { clearAuthStorage, getApiBase, getAuthSessionId, getAuthToken } from './backend'

let socket: WebSocket | null = null
let reconnectTimer: any = null
let pingTimer: any = null
let pongTimer: any = null
let stopped = true

function buildWsUrl(): string {
  const token = getAuthToken()
  const sessionId = getAuthSessionId()
  if (!token) return ''
  const base = getApiBase()
  let wsOrigin = location.origin.startsWith('https:') ? `wss://${location.host}` : `ws://${location.host}`
  let pathPrefix = ''
  if (base) {
    if (/^https?:\/\//i.test(base)) {
      const normalized = base.replace(/\/+$/, '')
      const parsed = new URL(normalized)
      wsOrigin = parsed.protocol === 'https:' ? `wss://${parsed.host}` : `ws://${parsed.host}`
      pathPrefix = parsed.pathname.replace(/\/+$/, '')
    } else {
      pathPrefix = base.replace(/\/+$/, '')
    }
  }
  return `${wsOrigin}${pathPrefix}/ws/session?token=${encodeURIComponent(token)}&session=${encodeURIComponent(sessionId)}`
}

function clearTimers() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (pingTimer) {
    clearInterval(pingTimer)
    pingTimer = null
  }
  if (pongTimer) {
    clearTimeout(pongTimer)
    pongTimer = null
  }
}

function scheduleReconnect() {
  clearTimers()
  if (stopped || !getAuthToken()) return
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connect()
  }, 2000)
}

function connect() {
  if (stopped || !getAuthToken()) return
  const url = buildWsUrl()
  if (!url) return
  try {
    socket = new WebSocket(url)
  } catch {
    scheduleReconnect()
    return
  }
  const ws = socket
  ws.onopen = () => {
    if (stopped || socket !== ws) return
    pingTimer = setInterval(() => {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send('ping')
          if (pongTimer) clearTimeout(pongTimer)
          pongTimer = setTimeout(() => {
            pongTimer = null
            try {
              ws.close()
            } catch {
              // ignore
            }
          }, 6000)
        }
      } catch {
        // ignore
      }
    }, 15000)
  }
  ws.onmessage = () => {
    if (pongTimer) {
      clearTimeout(pongTimer)
      pongTimer = null
    }
  }
  ws.onerror = () => {
    // onclose handles reconnect
  }
  ws.onclose = (ev) => {
    if (socket === ws) socket = null
    clearTimers()
    if (stopped) return
    if (ev.code === 4001 || ev.code === 4003) {
      clearAuthStorage()
      try {
        window.dispatchEvent(
          new CustomEvent('webws:auth-expired', {
            detail: { message: '账号已在其他浏览器登录，请重新登录', kicked: true },
          }),
        )
      } catch {
        // ignore
      }
      return
    }
    if (!getAuthToken()) return
    scheduleReconnect()
  }
}

export function startSessionSocket() {
  stopped = false
  clearTimers()
  try {
    socket?.close()
  } catch {
    // ignore
  }
  socket = null
  connect()
}

export function stopSessionSocket() {
  stopped = true
  clearTimers()
  try {
    socket?.close()
  } catch {
    // ignore
  }
  socket = null
}
