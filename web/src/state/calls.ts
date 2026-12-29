// Voice and video calls across every signed-in account: one call at a time.
//
// The call engine (protocol/calls.ts) reports what happens on each account's
// socket. This service keeps the single live call bound to the browser's
// microphone, camera, speaker and screen, and mirrors its state into the store
// the call UI renders from. Baileys' own `call` events keep writing the call
// log entries into the chats.

import { create } from 'zustand'
import { accounts } from '../protocol/accounts'
import { preloadVoip, type Call, type IncomingOfferInfo } from '../protocol/calls'
import { CallMedia, CallMediaError } from '../protocol/callMedia'
import { useUi } from './store'
import { startRingtone, stopRingtone } from './notify'

export type CallPhase = 'incoming' | 'outgoing' | 'connecting' | 'active' | 'ended'

/** Why a phone-identity account cannot call until the setting is turned on. */
const PHONE_IDENTITY_NOTICE =
  '协议号（手机身份登录）通话默认关闭：实测存在封号风险。如需使用，请在设置中开启「允许协议号通话」'

/** False when the browser cannot use a microphone here; on plain HTTP it cannot. */
function mediaAllowed(): boolean {
  if (callsSupported()) return true
  useUi.getState().toast(window.isSecureContext ? '此浏览器不支持通话所需的音频设备接口' : '通话需要 HTTPS：浏览器只在安全连接下允许使用麦克风和摄像头', 'error')
  return false
}

/** False when the account is a phone-identity session and the user has not opted in. */
function phoneIdentityAllowed(client: { usesPhoneIdentity(): boolean } | null): boolean {
  if (!client?.usesPhoneIdentity()) return true
  if (useUi.getState().phoneIdentityCalls) return true
  useUi.getState().toast(PHONE_IDENTITY_NOTICE, 'error')
  return false
}

export interface CallSession {
  /** The engine's call id; for a ringing call, the offer's. */
  id: string
  accountId: string
  direction: 'incoming' | 'outgoing'
  /** Whether the peer asked for video. */
  isVideo: boolean
  phase: CallPhase
  /** The engine's status underneath the phase. */
  status: string
  /** Who to show: the caller's phone number jid when WhatsApp shared it. */
  peerJid: string
  peerDevice: string
  startedAt: number
  connectedAt: number | null
  muted: boolean
  cameraOn: boolean
  /** The peer is sending video. */
  remoteVideo: boolean
  minimized: boolean
  error: string | null
  endReason: string | null
}

interface CallStore {
  session: CallSession | null
  /** The peer asked to turn a voice call into a video call. */
  videoUpgradeRequest: boolean
  /** True while devices and the call engine are being prepared for an outgoing call. */
  preparing: boolean
  /** Our camera while it is on, for a local preview. */
  localStream: MediaStream | null
  startCall: (accountId: string, peerJid: string, video: boolean) => Promise<void>
  acceptIncoming: (video: boolean) => Promise<void>
  declineIncoming: () => Promise<void>
  hangup: () => Promise<void>
  toggleMute: () => Promise<void>
  toggleCamera: () => Promise<void>
  toggleMinimized: () => void
  acceptVideoUpgrade: () => Promise<void>
  dismissVideoUpgrade: () => void
  dismissEnded: () => void
}

/** WhatsApp rings for about a minute before reporting a missed call. */
const RING_TIMEOUT_MS = 60_000
/** How long "通话结束" stays up before the overlay closes itself. */
const ENDED_LINGER_MS = 1600

const endReasonText = (reason: any): string => {
  if (!reason) return '通话已结束'
  if (reason.by === 'peer') return reason.reason === 'timeout' ? '对方未接听' : '对方已挂断'
  if (reason.by === 'media') return '媒体连接中断'
  if (reason.by === 'connection') return '网络连接中断'
  return '通话已结束'
}

export const useCall = create<CallStore>((set, get) => {
  const patch = (p: Partial<CallSession>) =>
    set((s) => (s.session ? { session: { ...s.session, ...p } } : {}))
  const fail = (err: any, prefix: string) => useUi.getState().toast(`${prefix}：${err?.message || err}`, 'error')
  return {
    session: null,
    videoUpgradeRequest: false,
    preparing: false,
    localStream: null,

    startCall: async (accountId, peerJid, video) => {
      const cur = get().session
      if (get().preparing) return
      if (cur && cur.phase !== 'ended') {
        useUi.getState().toast('已有通话正在进行', 'info')
        return
      }
      try {
        await service.start(accountId, peerJid, video, (preparing) => set({ preparing }))
      } catch (err: any) {
        fail(err, '无法发起通话')
      }
    },

    acceptIncoming: async (video) => {
      const cur = get().session
      if (!cur || cur.phase !== 'incoming') return
      if (!mediaAllowed()) return
      if (!phoneIdentityAllowed(accounts.getClient(cur.accountId))) return
      // Claimed before the first await, so a second click cannot start a second accept.
      patch({ phase: 'connecting', status: 'connecting' })
      try {
        await service.accept(cur, video)
      } catch (err: any) {
        fail(err, '无法接听')
        service.close()
      }
    },

    declineIncoming: async () => {
      const cur = get().session
      if (!cur || cur.phase !== 'incoming') return
      service.close()
      try {
        await service.decline(cur)
      } catch (err: any) {
        fail(err, '挂断失败')
      }
    },

    hangup: async () => {
      const cur = get().session
      if (!cur || cur.phase === 'ended') return
      if (cur.phase === 'incoming') {
        await get().declineIncoming()
        return
      }
      try {
        await service.hangup()
      } catch (err: any) {
        fail(err, '挂断失败')
      }
    },

    toggleMute: async () => {
      const cur = get().session
      if (!cur || cur.phase === 'ended') return
      const muted = !cur.muted
      patch({ muted })
      try {
        await service.setMuted(muted)
      } catch (err: any) {
        patch({ muted: !muted })
        fail(err, '静音切换失败')
      }
    },

    toggleCamera: async () => {
      const cur = get().session
      if (!cur || cur.phase === 'ended') return
      const on = !cur.cameraOn
      try {
        await service.setCamera(on)
        patch({ cameraOn: on })
      } catch (err: any) {
        fail(err, on ? '无法打开摄像头' : '摄像头切换失败')
      }
    },

    toggleMinimized: () => patch({ minimized: !get().session?.minimized }),

    acceptVideoUpgrade: async () => {
      set({ videoUpgradeRequest: false })
      const cur = get().session
      if (!cur || cur.phase === 'ended') return
      try {
        await service.setCamera(true)
        patch({ cameraOn: true, isVideo: true })
      } catch (err: any) {
        fail(err, '无法开启视频')
      }
    },

    dismissVideoUpgrade: () => set({ videoUpgradeRequest: false }),
    dismissEnded: () => {
      const cur = get().session
      if (cur && cur.phase === 'ended') set({ session: null })
    },
  }
})

/** Draws the peer's video frames; the call UI registers its canvas here. */
export function setCallRenderer(render: ((frame: VideoFrame) => void) | null) {
  callRenderer = render
}
let callRenderer: ((frame: VideoFrame) => void) | null = null

class CallService {
  private call: Call | null = null
  private media: CallMedia | null = null
  private offVoip: (() => void) | null = null
  private offCall: (() => void) | null = null
  private ringTimer: any = null
  private endTimer: any = null
  private warmStarted = false

  /** Subscribes to the engine's events once per page. */
  init() {
    if (this.offVoip) return
    this.offVoip = accounts.onVoip(({ accountId, event }) => this.onVoip(accountId, event))
    this.warmEngine()
  }

  private patch(p: Partial<CallSession>) {
    useCall.setState((s) => (s.session ? { session: { ...s.session, ...p } } : {}))
  }

  /** Fetches the engine while the page is idle, so a first call does not wait on it. */
  private warmEngine() {
    if (this.warmStarted) return
    this.warmStarted = true
    const warm = () => {
      const client = accounts
        .listViews()
        .map((v) => accounts.getClient(v.id))
        .find((c) => c && c.getSnapshot().status === 'connected')
      if (!client) {
        // No account is up yet; try again when one is.
        setTimeout(warm, 10_000)
        return
      }
      void client.loadCallEngine().catch(() => {})
    }
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => warm(), { timeout: 8000 })
    else setTimeout(warm, 5000)
  }

  private onVoip(accountId: string, event: any) {
    const s = useCall.getState().session
    switch (event.type) {
      case 'incoming':
        this.onIncoming(accountId, event.offer as IncomingOfferInfo)
        return
      case 'missed':
      case 'endedElsewhere':
        if (s && s.id === event.callId && s.phase === 'incoming') {
          this.close()
          if (event.type === 'endedElsewhere' && event.outcome === 'accepted') {
            useUi.getState().toast('已在其他设备接听', 'info')
          }
        }
        return
      case 'state':
        if (s && s.id === event.callId) this.applyStatus(event.status)
        return
      case 'ended':
        if (s && s.id === event.callId) this.onEnded(event.reason)
        return
      case 'error':
        if (s && s.phase !== 'ended') this.patch({ error: String(event.message || '通话出错') })
    }
  }

  private onIncoming(accountId: string, offer: IncomingOfferInfo) {
    const s = useCall.getState().session
    if (s && s.phase !== 'ended') {
      // One call at a time: the new one is declined, as the phone apps do.
      void accounts
        .getClient(accountId)
        ?.declineCall(offer.callId)
        .catch(() => {})
      useUi.getState().toast('正在通话中，已自动拒绝新的来电', 'info')
      return
    }
    if (this.endTimer) clearTimeout(this.endTimer)
    this.endTimer = null
    const session: CallSession = {
      id: offer.callId,
      accountId,
      direction: 'incoming',
      isVideo: offer.isVideo,
      phase: 'incoming',
      status: 'ringing',
      peerJid: offer.callerPn || offer.caller || offer.from,
      peerDevice: offer.from,
      startedAt: offer.receivedAt || Date.now(),
      connectedAt: null,
      muted: false,
      cameraOn: false,
      remoteVideo: false,
      minimized: false,
      error: null,
      endReason: null,
    }
    useCall.setState({ session, videoUpgradeRequest: false })
    if (useUi.getState().soundEnabled) startRingtone('incoming')
    this.ringTimer = setTimeout(() => {
      const cur = useCall.getState().session
      if (cur && cur.id === offer.callId && cur.phase === 'incoming') this.close()
    }, RING_TIMEOUT_MS)
  }

  async start(accountId: string, peerJid: string, video: boolean, setPreparing: (v: boolean) => void) {
    const client = accounts.getClient(accountId)
    if (!client) throw new Error('账号未连接')
    if (client.getSnapshot().status !== 'connected') throw new Error('账号尚未连接 WhatsApp')
    if (!mediaAllowed()) return
    if (!phoneIdentityAllowed(client)) return
    setPreparing(true)
    try {
      const voip = await preloadVoip()
      // Devices first: no point ringing someone we could not speak to.
      const media = await CallMedia.open({ video, renderFrame: (frame) => callRenderer?.(frame) }, voip)
      this.media = media
      useCall.setState({ localStream: media.localStream })
      let placed: { callId: string }
      try {
        placed = await client.placeCall(peerJid, video)
      } catch (err) {
        media.stop()
        this.media = null
        throw err
      }
      const call = client.getSocketCalls()?.getCall(placed.callId)
      if (!call) {
        media.stop()
        this.media = null
        throw new Error('通话未能建立')
      }
      this.bind(call)
      media.attach(call)
      const session: CallSession = {
        id: call.id,
        accountId,
        direction: 'outgoing',
        isVideo: video,
        phase: 'outgoing',
        status: call.status,
        peerJid,
        peerDevice: peerJid,
        startedAt: Date.now(),
        connectedAt: null,
        muted: false,
        cameraOn: video,
        remoteVideo: false,
        minimized: false,
        error: null,
        endReason: null,
      }
      useCall.setState({ session, videoUpgradeRequest: false })
      if (useUi.getState().soundEnabled) startRingtone('outgoing')
      this.ringTimer = setTimeout(() => {
        const cur = useCall.getState().session
        if (cur && cur.id === call.id && (cur.phase === 'outgoing' || cur.phase === 'connecting')) void this.hangup()
      }, RING_TIMEOUT_MS)
    } finally {
      setPreparing(false)
    }
  }

  async accept(cur: CallSession, video: boolean) {
    stopRingtone()
    if (this.ringTimer) clearTimeout(this.ringTimer)
    const client = accounts.getClient(cur.accountId)
    if (!client) throw new Error('账号未连接')
    const voip = await preloadVoip()
    const media = await CallMedia.open({ video, renderFrame: (frame) => callRenderer?.(frame) }, voip)
    this.media = media
    useCall.setState({ localStream: media.localStream })
    let accepted: { callId: string }
    try {
      accepted = await client.acceptCall(cur.id, video)
    } catch (err) {
      media.stop()
      this.media = null
      throw err
    }
    const call = client.getSocketCalls()?.getCall(accepted.callId)
    if (!call) {
      media.stop()
      this.media = null
      throw new Error('通话已结束')
    }
    this.bind(call)
    media.attach(call)
    this.patch({ id: call.id, phase: 'connecting', status: call.status, cameraOn: video, isVideo: cur.isVideo })
  }

  private bind(call: Call) {
    this.unbind()
    this.call = call
    const onUpgrade = () => useCall.setState({ videoUpgradeRequest: true })
    const onPeerVideo = (state: string) => this.patch({ remoteVideo: state === 'enabled' })
    const onError = (err: any) => this.patch({ error: String(err?.message || err) })
    call.on('videoUpgradeRequest', onUpgrade)
    call.on('peerVideo', onPeerVideo)
    call.on('error', onError)
    this.offCall = () => {
      call.off('videoUpgradeRequest', onUpgrade)
      call.off('peerVideo', onPeerVideo)
      call.off('error', onError)
    }
  }

  private unbind() {
    this.offCall?.()
    this.offCall = null
    this.call = null
  }

  private applyStatus(status: string) {
    const cur = useCall.getState().session
    if (!cur) return
    if (status === 'active') {
      if (this.ringTimer) clearTimeout(this.ringTimer)
      stopRingtone()
      this.patch({ phase: 'active', status, connectedAt: cur.connectedAt ?? Date.now(), error: null })
      return
    }
    if (status === 'ringing') {
      this.patch({ status, phase: cur.direction === 'outgoing' ? 'outgoing' : cur.phase })
      return
    }
    if (status === 'connecting' || status === 'waiting') {
      this.patch({ status, phase: 'connecting' })
      return
    }
    this.patch({ status })
  }

  private onEnded(reason: any) {
    if (this.ringTimer) clearTimeout(this.ringTimer)
    stopRingtone()
    this.media?.stop()
    this.media = null
    this.unbind()
    this.patch({ phase: 'ended', status: 'ended', endReason: endReasonText(reason), cameraOn: false, remoteVideo: false })
    useCall.setState({ localStream: null })
    if (this.endTimer) clearTimeout(this.endTimer)
    this.endTimer = setTimeout(() => useCall.getState().dismissEnded(), ENDED_LINGER_MS)
  }

  /** Clears a ringing call from the screen without touching the network. */
  close() {
    if (this.ringTimer) clearTimeout(this.ringTimer)
    stopRingtone()
    this.media?.stop()
    this.media = null
    this.unbind()
    if (this.endTimer) clearTimeout(this.endTimer)
    useCall.setState({ session: null, videoUpgradeRequest: false, localStream: null })
  }

  async decline(cur: CallSession) {
    const client = accounts.getClient(cur.accountId)
    if (!client) throw new Error('账号未连接')
    await client.declineCall(cur.id)
  }

  async hangup() {
    if (this.call) await this.call.hangup()
    else if (useCall.getState().session) await this.decline(useCall.getState().session!)
  }

  async setMuted(muted: boolean) {
    await this.media?.setMuted(muted)
  }

  async setCamera(on: boolean) {
    const media = this.media
    if (!media) throw new Error('通话已结束')
    try {
      await media.setVideoEnabled(on)
    } catch (err) {
      if (on && err instanceof CallMediaError && err.kind === 'camera') {
        useUi.getState().toast(err.message, 'error')
        return
      }
      throw err
    }
    useCall.setState({ localStream: media.localStream })
  }
}

const service = new CallService()

/** Starts listening for calls on every account. Call once after the account list is up. */
export function initCalls() {
  service.init()
}

export function callsSupported(): boolean {
  return typeof AudioWorkletNode !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
}
