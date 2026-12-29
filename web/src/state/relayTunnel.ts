// UDP relay gateway tunnel for sessions logged in with a mobile identity
// (imported APP sessions). Their media relays only speak plain UDP, which
// browsers cannot send, so datagrams are carried over a WebSocket to the
// backend's /ws/udp-relay, which forwards them verbatim. The media itself is
// end-to-end encrypted (SRTP); the gateway only ever sees ciphertext.
//
// The dialer follows the same contract as baileys-voip's own dialers: resolve
// once the tunnel is open, deliver packets through `events.onPacket`, and call
// `events.onClose` exactly once.

import { getApiBase, getAuthSessionId, getAuthToken } from './backend'
import type { RelayChannel, RelayDialer, RelayEndpoint } from 'baileys-voip'

/** Past this unsent backlog every packet is dropped, as in baileys-voip's UDP dialer. */
const SHED_ALL_BYTES = 120_000
const OPEN_TIMEOUT_MS = 10_000
const PING_INTERVAL_MS = 15_000

export interface RelayTunnelStatus {
  tunnels: number
  opened: number
  lastError: string | null
  lastTarget: string | null
}

const status: RelayTunnelStatus = { tunnels: 0, opened: 0, lastError: null, lastTarget: null }

export function getRelayTunnelStatus(): Readonly<RelayTunnelStatus> {
  return status
}

/** Builds the gateway URL the same way the SSO presence socket derives its backend URL. */
export function buildRelayUrl(): string {
  const base = getApiBase()
  let origin = location.origin
  let pathPrefix = ''
  if (/^https?:\/\//i.test(base)) {
    const parsed = new URL(base.replace(/\/+$/, ''))
    origin = `${parsed.protocol}//${parsed.host}`
    pathPrefix = parsed.pathname.replace(/\/+$/, '')
  } else if (base) {
    pathPrefix = base.replace(/\/+$/, '')
  }
  const wsOrigin = origin.startsWith('https:') ? origin.replace(/^https:/, 'wss:') : origin.replace(/^http:/, 'ws:')
  const token = getAuthToken()
  const session = getAuthSessionId()
  return `${wsOrigin}${pathPrefix}/ws/udp-relay?token=${encodeURIComponent(token)}&session=${encodeURIComponent(session)}`
}

function describeClose(ev: CloseEvent | null, opened: boolean): string {
  if (ev && ev.code !== 1006 && ev.reason) return ev.reason
  switch (ev?.code) {
    case 4403:
      return '中转网关拒绝了目标地址'
    case 4408:
      return '中转隧道空闲超时'
    case 4409:
      return '中转流量超过限制'
    case 4450:
      return '媒体中继不可达'
    case 4429:
      return '中转隧道数量超限'
    case 1006:
      return opened ? '中转网关连接中断' : '无法连接中转网关（登录状态可能已失效）'
    default:
      return `中转隧道已关闭${ev?.code ? `（${ev.code}）` : ''}`
  }
}

/**
 * The UDP relay dialer. One WebSocket per relay endpoint: a text frame opens
 * the target, then every binary frame is one datagram.
 */
export function createGatewayRelayDialer(urlBuilder: () => string = buildRelayUrl): RelayDialer {
  return (endpoint: RelayEndpoint, events) =>
    new Promise<RelayChannel>((resolve, reject) => {
      const target = `${endpoint.ip}:${endpoint.port}`
      status.lastTarget = target
      let settled = false
      let opened = false
      let ws: WebSocket
      try {
        ws = new WebSocket(urlBuilder())
      } catch (err: any) {
        status.lastError = String(err?.message || err)
        return reject(new Error(`无法创建中转隧道：${status.lastError}`))
      }
      ws.binaryType = 'arraybuffer'
      const finish = (reason?: string) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearInterval(pingTimer)
        status.tunnels = Math.max(0, status.tunnels - 1)
        try {
          ws.close()
        } catch {
          // ignore
        }
        if (!opened) {
          status.lastError = reason ?? null
          reject(new Error(reason ?? '中转隧道在建立前关闭'))
        }
        events.onClose(reason)
      }
      const timer = setTimeout(() => finish('连接中转网关超时'), OPEN_TIMEOUT_MS)
      let pingTimer: any = null

      ws.onopen = () => {
        if (settled) return
        ws.send(JSON.stringify({ t: 'open', ip: endpoint.ip, port: endpoint.port }))
      }
      ws.onmessage = (ev: MessageEvent) => {
        if (settled) return
        if (typeof ev.data === 'string') {
          let msg: any
          try {
            msg = JSON.parse(ev.data)
          } catch {
            return
          }
          if (msg?.t === 'open' && msg.ok) {
            if (opened) return
            opened = true
            clearTimeout(timer)
            status.tunnels++
            status.opened++
            status.lastError = null
            pingTimer = setInterval(() => {
              try {
                if (ws.readyState === WebSocket.OPEN) ws.send('{"t":"ping"}')
              } catch {
                // ignore
              }
            }, PING_INTERVAL_MS)
            resolve({
              send(packet: Uint8Array) {
                if (settled || ws.readyState !== WebSocket.OPEN) return
                // A TCP tunnel cannot unsend a queued packet, so shed instead of queueing.
                if (ws.bufferedAmount > SHED_ALL_BYTES) return
                try {
                  // A view over a plain ArrayBuffer (not SharedArrayBuffer), which is what send() accepts.
                  const bytes: Uint8Array<ArrayBuffer> =
                    packet.buffer instanceof ArrayBuffer
                      ? new Uint8Array(packet.buffer, packet.byteOffset, packet.byteLength)
                      : packet.slice()
                  ws.send(bytes)
                } catch {
                  finish('中转隧道发送失败')
                }
              },
              close: () => finish(),
              bufferedAmount: () => (settled ? 0 : ws.bufferedAmount),
            })
          } else if (msg?.t === 'error' && !opened) {
            finish(`中转网关拒绝：${msg.message || msg.code || 'denied'}`)
          }
          return
        }
        events.onPacket(new Uint8Array(ev.data as ArrayBuffer))
      }
      ws.onclose = (ev: CloseEvent) => finish(describeClose(ev, opened))
    })
}
