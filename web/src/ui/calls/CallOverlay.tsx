import React, { useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import {
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Video,
  VideoOff,
  Maximize2,
  Minimize2,
} from 'lucide-react'
import { useCall, setCallRenderer } from '../../state/calls'
import { useUi } from '../../state/store'
import { accounts } from '../../protocol/accounts'
import { contactDisplayName } from '../../protocol/db'
import { formatPhone, jidUser, jidPlaceholderLabel } from '../../protocol/normalize'
import { cn, formatClock, Avatar, Spinner } from '../common'
import { accountTitle } from '../AccountManager'

/** Who is on the other end, looked up the way the chat list names people. */
function useCallPeer(accountId: string, jid: string) {
  // Account/contact updates re-render the name and avatar live.
  useUi((s) => s.accounts)
  return useMemo(() => {
    const client = accounts.getClient(accountId)
    const rec = accounts.getRecord(accountId)
    const chat = jid ? client?.db?.getChat?.(jid) : undefined
    const contact = jid ? client?.db?.getContact?.(jid) : undefined
    const rawName = String(chat?.name || (contact ? contactDisplayName(contact) : '') || '').trim()
    const phone = chat?.phone || contact?.phone || (jid && !jid.endsWith('@lid') ? jidUser(jid) : '')
    const name =
      rawName && rawName !== '~' ? rawName : phone ? formatPhone(phone) : jid ? jidPlaceholderLabel(jid) : '未知号码'
    return {
      name,
      phone: phone ? formatPhone(phone) : '',
      avatarUrl: chat?.avatar || contact?.avatar || undefined,
      accountLabel: rec ? accountTitle(rec) : '',
    }
  }, [accountId, jid])
}

/** Draws the peer's video; the engine's decoder hands frames to whichever one is mounted. */
function RemoteVideoCanvas({ className }: { className?: string }) {
  const remoteVideo = useCall((s) => s.session?.remoteVideo ?? false)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    setCallRenderer((frame) => {
      if (canvas.width !== frame.codedWidth || canvas.height !== frame.codedHeight) {
        canvas.width = frame.codedWidth
        canvas.height = frame.codedHeight
      }
      ctx.drawImage(frame, 0, 0, canvas.width, canvas.height)
    })
    return () => setCallRenderer(null)
  }, [])
  return (
    <canvas
      ref={canvasRef}
      className={cn('h-full w-full object-contain', !remoteVideo && 'invisible', className)}
    />
  )
}

function LocalPreview({ className }: { className?: string }) {
  const stream = useCall((s) => s.localStream)
  const ref = useRef<HTMLVideoElement | null>(null)
  useEffect(() => {
    const video = ref.current
    if (!video) return
    if (video.srcObject !== stream) video.srcObject = stream
    video.play().catch(() => {})
  }, [stream])
  if (!stream) return null
  return (
    <video
      ref={ref}
      autoPlay
      muted
      playsInline
      className={cn('-scale-x-100 rounded-xl bg-black object-cover', className)}
    />
  )
}

function CallTimer({ since }: { since: number | null }) {
  const [, tick] = React.useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [])
  return <span className="tabular-nums">{formatClock(since ? (Date.now() - since) / 1000 : 0)}</span>
}

const statusText = (s: {
  phase: string
  status: string
  direction: string
  isVideo: boolean
  remoteVideo: boolean
}): string => {
  switch (s.phase) {
    case 'incoming':
      return s.isVideo ? '视频来电' : '语音来电'
    case 'outgoing':
      return s.status === 'ringing' ? '正在响铃…' : '正在呼叫…'
    case 'connecting':
      return s.status === 'waiting' ? '等待对方允许加入…' : '正在连接…'
    case 'active':
      return s.isVideo || s.remoteVideo ? '视频通话' : '语音通话'
    default:
      return ''
  }
}

function RoundButton({
  label,
  onClick,
  className,
  children,
  big,
}: {
  label: string
  onClick: () => void
  className?: string
  children: React.ReactNode
  big?: boolean
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full shadow-md transition hover:brightness-110 active:scale-95',
        big ? 'h-14 w-14' : 'h-12 w-12',
        className,
      )}
    >
      {children}
    </button>
  )
}

/** The call card for a voice call: ringing, connecting, in progress or just ended. */
function CallCard() {
  const s = useCall((st) => st.session)!
  const toggleMute = useCall((st) => st.toggleMute)
  const toggleCamera = useCall((st) => st.toggleCamera)
  const hangup = useCall((st) => st.hangup)
  const acceptIncoming = useCall((st) => st.acceptIncoming)
  const declineIncoming = useCall((st) => st.declineIncoming)
  const toggleMinimized = useCall((st) => st.toggleMinimized)
  const phoneIdentityCalls = useUi((st) => st.phoneIdentityCalls)
  const peer = useCallPeer(s.accountId, s.peerJid)
  const live = s.phase === 'active'
  const ended = s.phase === 'ended'
  const gated =
    s.phase === 'incoming' &&
    !phoneIdentityCalls &&
    !!accounts.getClient(s.accountId)?.usesPhoneIdentity()

  return (
    <div
      role="dialog"
      aria-label={statusText(s)}
      className="fixed left-1/2 top-5 z-[80] w-[min(440px,calc(100vw-28px))] -translate-x-1/2"
    >
      <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-modal)] p-4 text-[var(--text-primary)] shadow-2xl ring-1 ring-black/30">
        <div className="flex items-center gap-4">
          <div className="relative shrink-0">
            <Avatar jid={s.peerJid || s.accountId} name={peer.name} url={peer.avatarUrl} size={64} />
            {!ended && (
              <span className="absolute inset-0 -z-10 animate-ping rounded-full bg-[var(--accent-2)]/30" />
            )}
            <span className="absolute -bottom-0.5 -right-0.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--bg-modal)] bg-[var(--accent-2)] text-white">
              {s.isVideo ? <Video size={12} /> : <Phone size={12} />}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[17px] font-semibold leading-tight">{peer.name}</div>
            {peer.phone && peer.phone !== peer.name && (
              <div className="mt-0.5 truncate text-[12.5px] text-[var(--text-secondary)]">{peer.phone}</div>
            )}
            <div className="mt-1 flex items-center gap-1.5 text-[12.5px] text-[var(--accent-2)]">
              {!ended && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />}
              <span className="truncate">
                {ended ? s.endReason : statusText(s)}
                {live && (
                  <>
                    {' · '}
                    <CallTimer since={s.connectedAt} />
                  </>
                )}
              </span>
              {peer.accountLabel && (
                <span className="truncate text-[var(--text-muted)]">· {peer.accountLabel}</span>
              )}
            </div>
            {s.error && <div className="mt-1 truncate text-[12px] text-[var(--danger)]">{s.error}</div>}
            {gated && (
              <div className="mt-1 text-[12px] text-[var(--text-secondary)]">该账号为协议号，通话默认关闭（实测有封号风险），可在设置中开启</div>
            )}
          </div>
        </div>

        {s.phase === 'incoming' ? (
          <div className="mt-4 flex items-center justify-center gap-10">
            <RoundButton label="拒绝" onClick={() => void declineIncoming()} className="bg-red-500 text-white" big>
              <PhoneOff size={24} />
            </RoundButton>
            {s.isVideo && (
              <RoundButton
                label="以视频接听"
                onClick={() => void acceptIncoming(true)}
                className="bg-[var(--accent-2)] text-white"
                big
              >
                <Video size={24} />
              </RoundButton>
            )}
            <RoundButton
              label={s.isVideo ? '以语音接听' : '接听'}
              onClick={() => void acceptIncoming(false)}
              className="bg-[var(--accent-2)] text-white"
              big
            >
              <Phone size={24} />
            </RoundButton>
          </div>
        ) : (
          <div className="mt-4 flex items-center justify-center gap-6">
            {live && (
              <>
                <RoundButton
                  label={s.muted ? '取消静音' : '静音'}
                  onClick={() => void toggleMute()}
                  className={s.muted ? 'bg-[var(--text-primary)] text-[var(--bg-modal)]' : 'bg-[var(--bg-input)] text-[var(--text-primary)]'}
                >
                  {s.muted ? <MicOff size={20} /> : <Mic size={20} />}
                </RoundButton>
                <RoundButton
                  label={s.cameraOn ? '关闭摄像头' : '开启视频'}
                  onClick={() => void toggleCamera()}
                  className={s.cameraOn ? 'bg-[var(--text-primary)] text-[var(--bg-modal)]' : 'bg-[var(--bg-input)] text-[var(--text-primary)]'}
                >
                  {s.cameraOn ? <Video size={20} /> : <VideoOff size={20} />}
                </RoundButton>
              </>
            )}
            {s.phase !== 'ended' && (
              <RoundButton label="最小化" onClick={toggleMinimized} className="bg-[var(--bg-input)] text-[var(--text-primary)]">
                <Minimize2 size={18} />
              </RoundButton>
            )}
            <RoundButton label="挂断" onClick={() => void hangup()} className="bg-red-500 text-white" big>
              <PhoneOff size={24} />
            </RoundButton>
          </div>
        )}
      </div>
    </div>
  )
}

/** Full-screen video call: the peer fills the screen, our camera sits in a corner. */
function VideoStage() {
  const s = useCall((st) => st.session)!
  const toggleMute = useCall((st) => st.toggleMute)
  const toggleCamera = useCall((st) => st.toggleCamera)
  const hangup = useCall((st) => st.hangup)
  const toggleMinimized = useCall((st) => st.toggleMinimized)
  const peer = useCallPeer(s.accountId, s.peerJid)
  const live = s.phase === 'active'
  return (
    <div role="dialog" aria-label="视频通话" className="fixed inset-0 z-[78] flex flex-col bg-black/95 text-white">
      <div className="absolute inset-0 flex items-center justify-center">
        <RemoteVideoCanvas />
        {!s.remoteVideo && live && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
            <Avatar jid={s.peerJid || s.accountId} name={peer.name} url={peer.avatarUrl} size={120} />
            <div className="text-[18px] font-semibold">{peer.name}</div>
            <div className="text-[var(--text-secondary)]">{s.cameraOn ? '等待对方开启视频…' : '对方未开启视频'}</div>
          </div>
        )}
      </div>
      <LocalPreview className="absolute bottom-24 right-5 h-36 w-52 md:bottom-24 md:h-44 md:w-64" />
      <div className="relative flex items-center gap-3 bg-gradient-to-b from-black/70 to-transparent px-5 pb-6 pt-4">
        <Avatar jid={s.peerJid || s.accountId} name={peer.name} url={peer.avatarUrl} size={40} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold">{peer.name}</div>
          <div className="truncate text-[12.5px] text-white/70">
            {live ? (
              <>
                {statusText(s)} · <CallTimer since={s.connectedAt} />
              </>
            ) : (
              statusText(s)
            )}
            {peer.accountLabel ? ` · ${peer.accountLabel}` : ''}
          </div>
        </div>
        <RoundButton label="最小化" onClick={toggleMinimized} className="bg-white/15 text-white">
          <Minimize2 size={18} />
        </RoundButton>
      </div>
      <div className="relative mt-auto flex items-center justify-center gap-5 bg-gradient-to-t from-black/80 to-transparent px-5 pb-8 pt-10">
        <RoundButton
          label={s.muted ? '取消静音' : '静音'}
          onClick={() => void toggleMute()}
          className={s.muted ? 'bg-white text-black' : 'bg-white/20 text-white'}
        >
          {s.muted ? <MicOff size={20} /> : <Mic size={20} />}
        </RoundButton>
        <RoundButton
          label={s.cameraOn ? '关闭摄像头' : '开启摄像头'}
          onClick={() => void toggleCamera()}
          className={s.cameraOn ? 'bg-white/20 text-white' : 'bg-white text-black'}
        >
          {s.cameraOn ? <Video size={20} /> : <VideoOff size={20} />}
        </RoundButton>
        <RoundButton label="挂断" onClick={() => void hangup()} className="bg-red-500 text-white" big>
          <PhoneOff size={24} />
        </RoundButton>
      </div>
    </div>
  )
}

/** A compact strip while the call goes on behind the chats. */
function MinimizedCall() {
  const s = useCall((st) => st.session)!
  const toggleMinimized = useCall((st) => st.toggleMinimized)
  const hangup = useCall((st) => st.hangup)
  const peer = useCallPeer(s.accountId, s.peerJid)
  const video = s.remoteVideo
  return (
    <div
      role="dialog"
      aria-label="通话进行中"
      className="fixed left-1/2 top-3 z-[80] flex -translate-x-1/2 items-center gap-3 rounded-full border border-[var(--border-strong)] bg-[var(--bg-modal)] py-1.5 pl-1.5 pr-2 text-[var(--text-primary)] shadow-2xl"
    >
      <div className="relative h-9 w-14 shrink-0 overflow-hidden rounded-full bg-black">
        {video ? (
          <RemoteVideoCanvas />
        ) : (
          <Avatar jid={s.peerJid || s.accountId} name={peer.name} url={peer.avatarUrl} size={36} />
        )}
      </div>
      <div className="min-w-0">
        <div className="max-w-[160px] truncate text-[13px] font-medium">{peer.name}</div>
        <div className="flex items-center gap-1 text-[11px] text-[var(--accent-2)]">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
          {s.phase === 'active' ? <CallTimer since={s.connectedAt} /> : statusText(s)}
        </div>
      </div>
      <RoundButton label="展开" onClick={toggleMinimized} className="h-8 w-8 bg-[var(--bg-input)] text-[var(--text-primary)]">
        <Maximize2 size={15} />
      </RoundButton>
      <RoundButton label="挂断" onClick={() => void hangup()} className="h-8 w-8 bg-red-500 text-white">
        <PhoneOff size={15} />
      </RoundButton>
    </div>
  )
}

/** Voice and video calls: one at a time, across every signed-in account. */
export function CallOverlay() {
  const session = useCall((s) => s.session)
  const preparing = useCall((s) => s.preparing)
  const videoUpgradeRequest = useCall((s) => s.videoUpgradeRequest)
  const acceptVideoUpgrade = useCall((s) => s.acceptVideoUpgrade)
  const dismissVideoUpgrade = useCall((s) => s.dismissVideoUpgrade)

  if (preparing && !session) {
    return createPortal(
      <div className="fixed left-1/2 top-5 z-[80] -translate-x-1/2 rounded-full bg-[var(--bg-modal)] px-4 py-2 text-[13px] text-[var(--text-primary)] shadow-xl">
        <span className="mr-2 inline-block align-middle">
          <Spinner size={14} />
        </span>
        正在准备通话…
      </div>,
      document.body,
    )
  }
  if (!session) return null

  const video = session.phase !== 'ended' && session.phase !== 'incoming' && (session.cameraOn || session.remoteVideo)

  // Onto the document, so a transformed ancestor cannot clip the full-screen stage.
  return createPortal(
    <>
      {session.minimized ? (
        <MinimizedCall />
      ) : video ? (
        <VideoStage />
      ) : (
        <CallCard />
      )}
      {videoUpgradeRequest && (
        <div className="fixed left-1/2 top-[112px] z-[81] -translate-x-1/2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-modal)] px-4 py-3 text-[var(--text-primary)] shadow-xl">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 text-[13.5px]">
              <Video size={16} className="text-[var(--accent-2)]" />
              对方请求开启视频
            </div>
            <button
              type="button"
              onClick={() => void acceptVideoUpgrade()}
              className="rounded-full bg-[var(--accent-2)] px-3 py-1 text-[12.5px] font-medium text-white hover:brightness-110"
            >
              开启视频
            </button>
            <button
              type="button"
              onClick={dismissVideoUpgrade}
              className="rounded-full bg-[var(--bg-input)] px-3 py-1 text-[12.5px] hover:brightness-110"
            >
              继续
            </button>
          </div>
        </div>
      )}
    </>,
    document.body,
  )
}
