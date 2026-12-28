import React, { useEffect, useRef, useState } from 'react'
import { X, ChevronLeft, ChevronRight, Download, Reply, Loader2, Play, Pause, Volume2, VolumeX, Maximize } from 'lucide-react'
import { useUi } from '../../state/store'
import { db, contactDisplayName } from '../../protocol/db'
import { wa } from '../../protocol/client'
import { formatPhone, jidUser, jidPlaceholderLabel } from '../../protocol/normalize'
import { formatClock } from '../chat/bubbleUtils'
import { Avatar, formatFullTime } from '../common'

/** WhatsApp-style video player used in the media viewer (custom controls, no native UI). */
function VideoPlayer({ src, poster, isGif }: { src: string; poster?: string; isGif?: boolean }) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(!!isGif)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    setPlaying(false)
    setCurrent(0)
    setDuration(0)
    setReady(false)
    const v = videoRef.current
    if (!v) return
    v.muted = !!isGif
    try {
      const p = v.play()
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch {
      // autoplay blocked — user can press play
    }
  }, [src, isGif])

  const togglePlay = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      const p = v.play()
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } else {
      v.pause()
    }
  }

  const toggleMute = () => {
    const v = videoRef.current
    if (!v) return
    v.muted = !v.muted
    setMuted(v.muted)
  }

  const toggleFullscreen = () => {
    const el = wrapRef.current
    if (!el) return
    try {
      if (document.fullscreenElement) void document.exitFullscreen?.()
      else void el.requestFullscreen?.()
    } catch {
      // ignore
    }
  }

  const seek = (value: number) => {
    const v = videoRef.current
    if (!v) return
    const t = Math.max(0, Math.min(duration || 0, value))
    try {
      v.currentTime = t
      setCurrent(t)
    } catch {
      // ignore
    }
  }

  const pct = duration > 0 ? Math.min(100, (current / duration) * 100) : 0

  return (
    <div
      ref={wrapRef}
      className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden rounded-2xl bg-[#161b1f] shadow-2xl"
      style={{ width: 'min(860px, 92vw)' }}
    >
      <video
        ref={videoRef}
        src={src}
        poster={poster}
        playsInline
        loop={!!isGif}
        muted={!!isGif}
        preload="metadata"
        className="max-h-[78vh] w-full cursor-pointer bg-black object-contain"
        onClick={togglePlay}
        onDoubleClick={toggleFullscreen}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget
          setDuration(Number.isFinite(v.duration) ? v.duration : 0)
          setReady(true)
        }}
        onLoadedData={(e) => {
          setReady(true)
          const v = e.currentTarget
          setDuration(Number.isFinite(v.duration) ? v.duration : 0)
        }}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime || 0)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />

      {!ready && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Loader2 size={34} className="animate-spin text-white/85" />
        </div>
      )}

      {ready && !playing && (
        <button
          type="button"
          onClick={togglePlay}
          title="播放"
          aria-label="播放视频"
          className="absolute inset-0 m-auto flex h-16 w-16 items-center justify-center rounded-full bg-black/45 text-white shadow-lg backdrop-blur-[2px] transition hover:bg-black/60"
        >
          <Play size={30} fill="currentColor" className="ml-1" />
        </button>
      )}

      {/* Bottom gradient with WhatsApp-like controls */}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-3.5 pb-3 pt-12 text-white sm:px-4">
        <div className="relative mb-2.5 h-4">
          <div className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-white/30">
            <div className="h-full rounded-full bg-white" style={{ width: `${pct}%` }} />
          </div>
          <input
            type="range"
            min={0}
            max={duration || 1}
            step={0.01}
            value={Math.min(current, duration || 1)}
            onChange={(e) => seek(Number(e.target.value))}
            aria-label="播放进度"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={togglePlay}
            title={playing ? '暂停' : '播放'}
            aria-label={playing ? '暂停' : '播放'}
            className="flex h-8 w-8 items-center justify-center rounded-full transition hover:bg-white/15"
          >
            {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
          </button>
          <span className="min-w-[72px] text-[12.5px] tabular-nums text-white/95">
            {formatClock(Math.floor(current))}
            <span className="text-white/55"> / {formatClock(Math.floor(duration))}</span>
          </span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={toggleMute}
            title={muted ? '取消静音' : '静音'}
            aria-label={muted ? '取消静音' : '静音'}
            className="flex h-8 w-8 items-center justify-center rounded-full transition hover:bg-white/15"
          >
            {muted ? <VolumeX size={19} /> : <Volume2 size={19} />}
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            title="全屏"
            aria-label="全屏"
            className="flex h-8 w-8 items-center justify-center rounded-full transition hover:bg-white/15"
          >
            <Maximize size={18} />
          </button>
        </div>
      </div>
    </div>
  )
}

export function MediaViewer() {
  const mv = useUi((s) => s.mediaViewer)
  const close = useUi((s) => s.closeMediaViewer)
  const setIndex = useUi((s) => s.setMediaViewerIndex)
  const replyToMessage = useUi((s) => s.replyToMessage)
  const loadMedia = useUi((s) => s.loadMedia)
  const [loading, setLoading] = useState(false)

  const msg = mv ? mv.messages[mv.index] : null
  const media = msg?.content.media
  const msgId = msg?.msgId

  useEffect(() => {
    if (!mv) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      if (e.key === 'ArrowLeft') setIndex(mv.index - 1)
      if (e.key === 'ArrowRight') setIndex(mv.index + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mv, close, setIndex])

  useEffect(() => {
    if (!msg || !media) return
    if (msg.mediaUrl || msg.mediaLoading || msg.mediaError) return
    setLoading(true)
    void loadMedia(msg).finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgId])

  if (!mv || !msg || !media) return null

  const url = msg.mediaUrl
  const chat = db.getChat(msg.chatJid)
  const senderContact = msg.fromMe ? undefined : db.getContact(msg.participant || msg.fromJid)
  const sender = msg.fromMe
    ? '你'
    : senderContact?.name ||
      senderContact?.username ||
      senderContact?.verifiedName ||
      msg.senderName ||
      contactDisplayName(senderContact) ||
      (chat ? chat.name : '') ||
      jidPlaceholderLabel(msg.fromJid)
  const caption = media.caption || (msg.content.type === 'text' ? msg.text : '') || ''

  const download = async () => {
    if (!url) return
    const a = document.createElement('a')
    a.href = url
    const ext = media.mimetype?.split('/')[1]?.split(';')[0] || (msg.content.type === 'video' ? 'mp4' : 'jpg')
    a.download = media.fileName || `${msg.content.type}-${msg.msgId}.${ext.replace('jpeg', 'jpg')}`
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  return (
    <div className="fixed inset-0 z-[90] flex flex-col bg-black/95 text-white">
      {/* Top bar */}
      <div className="flex shrink-0 items-center gap-3 px-4 py-3">
        <Avatar jid={msg.fromJid} name={sender} size={38} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-medium">{sender}</div>
          <div className="text-[11.5px] text-white/60">{formatFullTime(msg.ts)}</div>
        </div>
        <button type="button" className="rounded-full p-2 hover:bg-white/10" title="回复" onClick={() => { replyToMessage(msg); close() }}>
          <Reply size={20} />
        </button>
        <button type="button" className="rounded-full p-2 hover:bg-white/10 disabled:opacity-40" title="下载" onClick={() => void download()} disabled={!url}>
          <Download size={20} />
        </button>
        <button type="button" className="rounded-full p-2 hover:bg-white/10" title="关闭" onClick={close}>
          <X size={22} />
        </button>
      </div>

      {/* Content */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-4" onClick={(e) => { if (e.target === e.currentTarget) close() }}>
        {mv.messages.length > 1 && (
          <button type="button" className="absolute left-3 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/50 hover:bg-black/70" onClick={() => setIndex(mv.index - 1)} title="上一个">
            <ChevronLeft size={24} />
          </button>
        )}
        {!url ? (
          <div className="flex flex-col items-center gap-3 text-white/70">
            {msg.mediaError ? (
              <>
                <div className="text-sm">{msg.mediaError}</div>
                <button type="button" onClick={() => void wa.loadMedia(msg)} className="rounded-full bg-white/15 px-4 py-1.5 text-sm hover:bg-white/25">
                  重试下载
                </button>
              </>
            ) : (
              <>
                <Loader2 size={30} className="animate-spin" />
                <div className="text-sm">正在下载…</div>
              </>
            )}
          </div>
        ) : msg.content.type === 'video' ? (
          <VideoPlayer src={url} poster={media.thumb} isGif={!!media.isGif} />
        ) : (
          <img src={url} alt={caption} className="max-h-full max-w-full object-contain" draggable={false} />
        )}
        {mv.messages.length > 1 && (
          <button type="button" className="absolute right-3 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/50 hover:bg-black/70" onClick={() => setIndex(mv.index + 1)} title="下一个">
            <ChevronRight size={24} />
          </button>
        )}
      </div>

      {/* Caption */}
      {(caption || media.fileName || mv.messages.length > 1) && (
        <div className="shrink-0 px-6 py-4 text-center">
          {caption && <div className="mx-auto max-w-2xl whitespace-pre-wrap break-words text-[14px] leading-relaxed">{caption}</div>}
          <div className="mt-1 text-[11px] text-white/50">
            {msg.content.type === 'sticker' ? '贴纸' : msg.content.type === 'video' ? '视频' : '图片'}
            {media.width && media.height ? ` · ${media.width}×${media.height}` : ''}
            {mv.messages.length > 1 ? ` · ${mv.index + 1} / ${mv.messages.length}` : ''}
          </div>
        </div>
      )}
    </div>
  )
}
