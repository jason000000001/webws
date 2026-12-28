// Voice and video calls for one WhatsApp account.
//
// The protocol and media work (signaling, end-to-end SRTP, RTP/RTCP, the MLow
// and Opus codecs, H.264 packetization) runs in baileys-voip's WebAssembly
// engine, whatsapp-rust's calling stack. This file bridges that engine to the
// account's Baileys socket and keeps the engine lazy: its 4 MB WASM module is
// only fetched the first time a call stanza or an outgoing call needs it.
//
// The media relay is reached two ways. Sessions logged in as WhatsApp Web get a
// relay that speaks DTLS/SCTP and a pre-negotiated data channel, which the
// browser's RTCPeerConnection can dial directly (the same trick WhatsApp Web
// uses). Sessions logged in with a mobile identity (imported APP sessions) get
// a relay that only speaks plain UDP; browsers cannot send that, so those
// packets are tunnelled through our UDP relay gateway instead. The relay kind
// is visible in the ICE username it comes with, so the dialer picks by shape.

import type {
  Call,
  CallManager,
  IncomingCall,
  RelayChannel,
  RelayDialer,
  RelayEndpoint,
  RelayEvents,
} from 'baileys-voip'

export type VoipModule = typeof import('baileys-voip')

export type { Call, IncomingCall }

let voipModule: VoipModule | null = null
let voipLoading: Promise<VoipModule> | null = null

/** Starts loading baileys-voip's JavaScript (small; the WASM engine loads on first call). */
export function preloadVoip(): Promise<VoipModule> {
  if (voipModule) return Promise.resolve(voipModule)
  if (!voipLoading) {
    voipLoading = import('baileys-voip').then(
      (mod) => {
        voipModule = mod
        return mod
      },
      (err) => {
        voipLoading = null
        throw err
      },
    )
  }
  return voipLoading
}

export function getVoip(): VoipModule | null {
  return voipModule
}

// ---------------------------------------------------------------- relay dialer

/** An ICE username this long is the mobile relay token, not a web relay's `auth_token`. */
const MOBILE_RELAY_TOKEN_MIN_LENGTH = 128

export interface RelayTunnel {
  /** Opens a datagram tunnel to `ip:port` and resolves once it is connected. */
  dial(endpoint: RelayEndpoint): Promise<RelayChannel>
  describe(): string
}

let relayTunnel: RelayTunnel | null = null

/** Installs the UDP relay gateway tunnel used for mobile-identity sessions. */
export function setRelayTunnel(tunnel: RelayTunnel | null) {
  relayTunnel = tunnel
}

export function hasRelayTunnel(): boolean {
  return !!relayTunnel
}

/**
 * Picks the transport for a media relay: WhatsApp Web relays go through the
 * browser's RTCPeerConnection, mobile-style relays through our UDP tunnel.
 */
export function createRelayDialer(voip: VoipModule): RelayDialer {
  const browser = voip.createBrowserDatachannelDialer({ timeoutMs: 10_000 })
  return (endpoint: RelayEndpoint, events: RelayEvents) => {
    const mobile = endpoint.iceUfrag.length >= MOBILE_RELAY_TOKEN_MIN_LENGTH
    if (!mobile) return browser(endpoint, events)
    const tunnel = relayTunnel
    if (!tunnel) {
      return Promise.reject(
        new Error('该账号以手机端身份登录，通话需要经过 UDP 中转网关，但网关未配置（ERR_VOIP_NO_TUNNEL）'),
      )
    }
    return tunnel.dial(endpoint).then((channel) => relayChannelAdapter(channel, events))
  }
}

/** Adapts a plain datagram tunnel to the engine's `RelayEvents` + `RelayChannel` contract. */
function relayChannelAdapter(channel: RelayChannel, events: RelayEvents): RelayChannel {
  let closed = false
  return {
    send(packet) {
      if (!closed) channel.send(packet)
    },
    close() {
      if (closed) return
      closed = true
      try {
        channel.close()
      } finally {
        events.onClose('tunnel closed')
      }
    },
    bufferedAmount: () => channel.bufferedAmount?.() ?? 0,
  }
}

// ---------------------------------------------------------------- per-socket bridge

export interface IncomingOfferInfo {
  accountId: string
  offer: IncomingCall
  callId: string
  from: string
  caller: string
  callerPn?: string
  name?: string
  isVideo: boolean
  isGroup: boolean
  groupJid?: string
  receivedAt: number
}

/**
 * Calls on one Baileys socket. Created the first time a call stanza arrives or
 * an outgoing call is placed; destroyed with the socket.
 */
export class SocketCalls {
  readonly manager: CallManager
  private calls = new Map<string, Call>()
  private offers = new Map<string, IncomingCall>()
  private destroyed = false

  constructor(
    public readonly accountId: string,
    sock: any,
    voip: VoipModule,
    private onEvent: (event: SocketCallEvent) => void,
    private log: (line: string) => void,
  ) {
    this.manager = voip.createCallManager(sock, { dialRelay: createRelayDialer(voip) })
    this.manager.on('error', (err: any) => {
      this.log(`call-manager-error ${String(err?.message || err).slice(0, 200)}`)
      this.onEvent({ type: 'error', message: String(err?.message || err) })
    })
    this.manager.on('incoming', (offer: IncomingCall) => {
      const info: IncomingOfferInfo = {
        accountId,
        offer,
        callId: offer.id,
        from: offer.from,
        caller: offer.caller,
        callerPn: offer.callerPn,
        name: offer.name,
        isVideo: offer.isVideo,
        isGroup: offer.isGroup,
        groupJid: offer.groupJid,
        receivedAt: Date.now(),
      }
      this.offers.set(offer.id, offer)
      this.onEvent({ type: 'incoming', offer: info })
    })
    this.manager.on('missed', (callId: string, reason: string) => {
      this.offers.delete(callId)
      this.onEvent({ type: 'missed', callId, reason })
    })
    this.manager.on('endedElsewhere', (callId: string, outcome: string) => {
      this.offers.delete(callId)
      this.onEvent({ type: 'endedElsewhere', callId, outcome })
    })
  }

  getOffer(callId: string): IncomingCall | undefined {
    return this.offers.get(callId)
  }

  getCall(callId: string): Call | undefined {
    return this.manager.get(callId)
  }

  /** Places a 1:1 call. Resolves with the call in `offering`. */
  async place(peerJid: string, video: boolean): Promise<Call> {
    const call = await this.manager.place(peerJid, { video })
    this.track(call)
    return call
  }

  /** Answers a ringing call; with `video` a video call is answered with video. */
  async accept(callId: string, video: boolean): Promise<Call> {
    const offer = this.offers.get(callId)
    if (!offer) throw new Error('来电已结束')
    const call = await offer.accept({ video })
    this.offers.delete(callId)
    this.track(call)
    return call
  }

  /** Declines a ringing call on every device. */
  async reject(callId: string, from: string, creator: string): Promise<void> {
    const offer = this.offers.get(callId)
    this.offers.delete(callId)
    await this.manager.reject(callId, from, creator)
  }

  /** Hangs up every call and stops listening to the socket. */
  async destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.offers.clear()
    this.calls.clear()
    await this.manager.destroy().catch(() => {})
  }

  private track(call: Call) {
    this.calls.set(call.id, call)
    call.on('debug', (event: any) => {
      const extra = event?.code !== undefined ? ` code=${event.code}` : event?.reason ? ` reason=${event.reason}` : ''
      this.log(`call-engine ${call.id} ${event?.type || 'event'}${extra}`)
    })
    call.on('error', (err: any) => {
      this.log(`call-error ${call.id} ${String(err?.message || err).slice(0, 200)}`)
    })
    call.on('stateChange', (from: any, to: any) => {
      this.onEvent({ type: 'state', callId: call.id, status: to.status, previous: from.status })
    })
    call.on(CallStatusEnded, () => {
      this.calls.delete(call.id)
      this.onEvent({ type: 'ended', callId: call.id, reason: call.state.endReason })
    })
  }
}

const CallStatusEnded = 'ended'

export type SocketCallEvent =
  | { type: 'incoming'; offer: IncomingOfferInfo }
  | { type: 'missed'; callId: string; reason: string }
  | { type: 'endedElsewhere'; callId: string; outcome: string }
  | { type: 'state'; callId: string; status: string; previous: string }
  | { type: 'ended'; callId: string; reason: any }
  | { type: 'error'; message: string }

/**
 * Feeds a `<call>` stanza that arrived before the manager existed. The engine
 * is created synchronously here, inside the stanza's handler, and the stanza is
 * queued on the manager ahead of anything that arrives after it.
 */
export function createSocketCallsWithStanza(
  accountId: string,
  sock: any,
  encodeNode: (node: any) => Uint8Array,
  node: any,
  onEvent: (event: SocketCallEvent) => void,
  log: (line: string) => void,
): { calls: SocketCalls; decision: Promise<'handled' | 'baileys'> } {
  const voip = voipModule!
  const bytes = encodeNode(node)
  const calls = new SocketCalls(accountId, sock, voip, onEvent, log)
  const manager = calls.manager as any
  const decision: Promise<any> = manager.queue.then(
    () => manager.ingest(bytes),
    () => manager.ingest(bytes),
  )
  manager.queue = decision.catch((err: any) => {
    manager.reportError(err)
    return 'baileys'
  })
  return {
    calls,
    decision: decision.then(
      (ack: string) => (ack === 'handled' ? 'handled' : 'baileys'),
      () => 'baileys',
    ),
  }
}
