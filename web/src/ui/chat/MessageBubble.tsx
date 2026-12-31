import React, { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Clock,
  Check,
  CheckCheck,
  Play,
  Pause,
  Download,
  FileText,
  MapPin,
  Mic,
  Music,
  ExternalLink,
  Users,
  Phone,
  PhoneMissed,
  Video,
  Calendar,
  Copy,
  Reply,
  Forward,
  Pencil,
  Trash2,
  Star,
  MoreVertical,
  SmilePlus,
  ChevronRight,
  ShoppingBag,
  Loader2,
  Eye,
  MessageCircle,
  Sticker,
  Pin,
  PinOff,
  Ban,
} from 'lucide-react'
import { useUi } from '../../state/store'
import { db, contactDisplayName } from '../../protocol/db'
import { wa } from '../../protocol/client'
import { isGroupAdmin } from '../../protocol/groupPermissions'
import { addStickerFromBlob } from '../../state/stickers'
import { translateLangLabel } from '../../state/translate'
import { formatBytes } from '../../protocol/media'
import { parseIncoming } from '../../protocol/normalize'
import {
  formatClock,
  formatDayLabel,
  formatFullTime,
  formatMsgTime,
  formatPhone,
  jidNormalize,
  jidPhoneLabel,
  jidPlaceholderLabel,
  jidUser,
  peerPhoneLabel,
} from './bubbleUtils'
import type { ChatDTO, MessageDTO } from '../../protocol/types'
import { Avatar, cn, copyText as copyTextToClipboard, formatMsgTime as fmtMsgTime, nameColor, renderRichText, useInView } from '../common'
import { ContextMenu, type MenuItem } from '../ContextMenu'

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

interface BubbleProps {
  msg: MessageDTO
  chat: ChatDTO
  isGroup: boolean
  /** Whether this message is the chat's active pin (computed by the list so memoized bubbles skip it). */
  pinned?: boolean
  /** Group metadata of the account; changes when a group's participants/names change. */
  groupTick?: unknown
  flash?: boolean
  selectionMode?: boolean
  selected?: boolean
  onToggleSelect?: (msg: MessageDTO) => void
  onStartSelect?: (msg: MessageDTO) => void
}

function mediaTypeLabel(t: string): string {
  switch (t) {
    case 'image':
      return '图片'
    case 'video':
      return '视频'
    case 'audio':
      return '音频'
    case 'ptt':
      return '语音消息'
    case 'sticker':
      return '贴纸'
    case 'document':
      return '文档'
    case 'gif':
      return 'GIF'
    default:
      return '媒体'
  }
}

function previewIcon(t?: string) {
  if (t === 'image') return '📷'
  if (t === 'video') return '🎬'
  if (t === 'audio') return '🎵'
  if (t === 'ptt') return '🎤'
  if (t === 'sticker') return '🧩'
  if (t === 'document') return '📄'
  if (t === 'location') return '📍'
  if (t === 'contact' || t === 'contacts') return '👤'
  return ''
}

function senderLabel(msg: MessageDTO, isGroup: boolean): string {
  if (msg.fromMe) return '你'
  if (!isGroup) return ''
  const jid = msg.participant || msg.fromJid || ''
  const c = db.getContact(jid)
  // Official WhatsApp prefers the address-book / remark name over the
  // sender's own push name, so group bubbles match the chat list label.
  const saved = c?.name || c?.username || c?.verifiedName || ''
  return (
    saved ||
    msg.senderName ||
    (c?.notify && c.notify !== '~' ? c.notify : '') ||
    (c ? peerPhoneLabel(c.phone, c.jid) : '') ||
    jidPlaceholderLabel(jid)
  )
}

function Ticks({ msg }: { msg: MessageDTO }) {
  if (!msg.fromMe) return null
  if (msg.error) {
    return (
      <span title={msg.error} className="inline-flex">
        <AlertCircle size={14} className="text-[var(--danger)]" />
      </span>
    )
  }
  if (msg.pending || !msg.status || msg.status <= 1) {
    return <Clock size={13} className="text-[var(--text-bubble-out-meta)]" />
  }
  if (msg.status === 2) {
    return <Check size={15} className="text-[var(--text-bubble-out-meta)]" />
  }
  if (msg.status === 3) {
    return <CheckCheck size={15} className="text-[var(--text-bubble-out-meta)]" />
  }
  return <CheckCheck size={15} className="text-[var(--blue-tick)]" />
}

/** Status tag shown on revoked/deleted messages while their original content stays visible. */
function RevokedBadge({ fromMe }: { fromMe: boolean }) {
  return (
    <span
      title="对方/你已撤回此消息（原内容保留显示）"
      className={cn(
        'mr-0.5 inline-flex items-center gap-0.5 rounded px-1 py-[1px] text-[10px] font-medium leading-none opacity-90',
        fromMe ? 'bg-black/15' : 'bg-black/10',
      )}
    >
      <Ban size={10} strokeWidth={2.5} /> 此消息已删除
    </span>
  )
}

// ---------------------------------------------------------------------------
// Audio player
// ---------------------------------------------------------------------------

function AudioPlayer({ msg, isPtt }: { msg: MessageDTO; isPtt: boolean }) {
  const media = msg.content.media
  const loadMedia = useUi((s) => s.loadMedia)
  const url = msg.mediaUrl
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [wantPlay, setWantPlay] = useState(false)
  const [progress, setProgress] = useState(0)
  const [duration, setDuration] = useState(media?.seconds || 0)
  const [rate, setRate] = useState(1)

  const bars = useMemo(() => {
    // stable pseudo waveform from message id
    let seed = 0
    for (let i = 0; i < msg.msgId.length; i++) seed = (seed * 31 + msg.msgId.charCodeAt(i)) >>> 0
    const arr: number[] = []
    for (let i = 0; i < 38; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0
      arr.push(25 + (seed % 70))
    }
    return arr
  }, [msg.msgId])

  useEffect(() => {
    if (!url) return
    const a = new Audio(url)
    a.preload = 'metadata'
    audioRef.current = a
    const onLoaded = () => {
      if (Number.isFinite(a.duration) && a.duration > 0) setDuration(a.duration)
    }
    const onTime = () => setProgress(a.currentTime)
    const onEnd = () => {
      setPlaying(false)
      setProgress(0)
    }
    const onPlay = () => setPlaying(true)
    const onPause = () => setPlaying(false)
    a.addEventListener('loadedmetadata', onLoaded)
    a.addEventListener('timeupdate', onTime)
    a.addEventListener('ended', onEnd)
    a.addEventListener('play', onPlay)
    a.addEventListener('pause', onPause)
    return () => {
      a.pause()
      a.removeEventListener('loadedmetadata', onLoaded)
      a.removeEventListener('timeupdate', onTime)
      a.removeEventListener('ended', onEnd)
      a.removeEventListener('play', onPlay)
      a.removeEventListener('pause', onPause)
      audioRef.current = null
    }
  }, [url])

  useEffect(() => {
    if (wantPlay && url && audioRef.current) {
      audioRef.current.playbackRate = rate
      audioRef.current.play().catch(() => {
        setWantPlay(false)
        setPlaying(false)
      })
      setWantPlay(false)
    }
  }, [wantPlay, url, rate])

  const toggle = async () => {
    if (!url) {
      if (msg.mediaError) {
        const u = await loadMedia(msg)
        if (!u) return
      } else if (msg.mediaLoading) {
        setWantPlay(true)
        return
      } else {
        setWantPlay(true)
        await loadMedia(msg)
        return
      }
      setWantPlay(true)
      return
    }
    const a = audioRef.current
    if (!a) return
    if (playing) {
      a.pause()
    } else {
      a.playbackRate = rate
      a.play().catch(() => {})
    }
  }

  const cycleRate = () => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1
    setRate(next)
    if (audioRef.current) audioRef.current.playbackRate = next
  }

  const total = duration || media?.seconds || 0
  const pct = total ? Math.min(100, (progress / total) * 100) : 0

  return (
    <div className={cn('flex items-center gap-3', isPtt ? 'min-w-[230px] max-w-[310px]' : 'min-w-[250px] max-w-[320px]')}>
      <button
        type="button"
        onClick={() => void toggle()}
        className={cn(
          'flex h-10 w-10 shrink-0 items-center justify-center rounded-full',
          msg.fromMe ? 'bg-black/20 text-[var(--text-primary)]' : 'bg-[var(--accent)] text-white',
        )}
        aria-label={playing ? '暂停' : '播放'}
      >
        {msg.mediaLoading && !url ? (
          <Loader2 size={18} className="animate-spin" />
        ) : playing ? (
          <Pause size={18} />
        ) : (
          <Play size={18} className="ml-0.5" />
        )}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          {isPtt ? <Mic size={14} className="shrink-0 text-[var(--text-bubble-meta)]" /> : <Music size={14} className="shrink-0 text-[var(--text-bubble-meta)]" />}
          <div className="relative flex h-7 flex-1 items-center gap-[2px] overflow-hidden">
            {bars.map((h, i) => {
              const barPct = (i / bars.length) * 100
              const filled = barPct <= pct
              return (
                <span
                  key={i}
                  className="w-[3px] shrink-0 rounded-full"
                  style={{
                    height: `${Math.max(15, h)}%`,
                    background: filled ? (msg.fromMe ? '#b9f5d8' : 'var(--accent)') : 'var(--text-bubble-meta)',
                    opacity: filled ? 0.95 : 0.4,
                  }}
                />
              )
            })}
            <input
              type="range"
              min={0}
              max={Math.max(1, total)}
              step={0.1}
              value={Math.min(progress, Math.max(1, total))}
              onChange={(e) => {
                const v = Number(e.target.value)
                setProgress(v)
                if (audioRef.current) audioRef.current.currentTime = v
              }}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              aria-label="播放进度"
            />
          </div>
        </div>
        <div className="mt-0.5 flex items-center justify-between text-[11px] text-[var(--text-bubble-meta)]">
          <span>{formatClock(playing || progress > 0 ? progress : total)}</span>
          <div className="flex items-center gap-2">
            {msg.mediaError && !url && (
              <button type="button" className="text-[var(--danger)] underline" onClick={() => void loadMedia(msg)}>
                下载失败，点击重试
              </button>
            )}
            <button type="button" onClick={cycleRate} className="rounded px-1 font-medium hover:bg-black/10" title="播放速度">
              {rate}x
            </button>
            {url && (
              <a href={url} download={`audio-${msg.msgId}.${media?.mimetype?.includes('ogg') ? 'ogg' : 'webm'}`} className="opacity-80 hover:opacity-100" title="下载" onClick={(e) => e.stopPropagation()}>
                <Download size={13} />
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Media renderer (image / video / sticker / document)
// ---------------------------------------------------------------------------

function ImageView({ msg, onOpen }: { msg: MessageDTO; onOpen: () => void }) {
  const media = msg.content.media!
  const loadMedia = useUi((s) => s.loadMedia)
  const [ref, inView] = useInView<HTMLDivElement>('300px')
  const url = msg.mediaUrl

  useEffect(() => {
    if (!inView || url || msg.mediaLoading || msg.mediaError) return
    if (msg.content.viewOnce && !msg.viewOnceSeen) return
    void loadMedia(msg)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, url, msg.mediaLoading, msg.mediaError, msg.viewOnceSeen])

  const viewOnceHidden = msg.content.viewOnce && !msg.viewOnceSeen

  return (
    <div ref={ref} className="relative overflow-hidden rounded-lg">
      {viewOnceHidden ? (
        <button type="button" onClick={onOpen} className="relative block">
          {media.thumb && <img src={media.thumb} alt="" className="max-h-[320px] max-w-full object-cover blur-[2px]" />}
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/35 px-6 py-8 text-white">
            <span className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-white text-xs font-bold">1</span>
            <span className="text-xs">点击查看</span>
          </div>
        </button>
      ) : url ? (
        <img
          src={url}
          alt={media.caption || '图片'}
          className="max-h-[380px] max-w-full cursor-pointer object-contain"
          style={{ minWidth: 160 }}
          onClick={onOpen}
          draggable={false}
        />
      ) : (
        <button
          type="button"
          className="relative block"
          title={msg.mediaError || undefined}
          onClick={() => (msg.mediaError ? void loadMedia(msg) : onOpen())}
        >
          {media.thumb ? (
            <img src={media.thumb} alt="" className="max-h-[340px] max-w-full object-cover opacity-90 blur-[1px]" style={{ minWidth: 180 }} />
          ) : (
            <div className="flex h-[200px] w-[240px] items-center justify-center bg-black/20">
              <span className="text-3xl opacity-50">🖼️</span>
            </div>
          )}
          <div className="absolute inset-0 flex items-center justify-center bg-black/15">
            {msg.mediaError ? (
              <span className="rounded-lg bg-black/60 px-3 py-1.5 text-xs text-white" title={msg.mediaError || undefined}>
                下载失败，点击重试
              </span>
            ) : (
              <Loader2 size={26} className="animate-spin text-white/85" />
            )}
          </div>
          {msg.content.viewOnce && (
            <span className="absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-[11px] font-bold text-white">1</span>
          )}
        </button>
      )}
    </div>
  )
}

function VideoView({ msg, onOpen }: { msg: MessageDTO; onOpen: () => void }) {
  const media = msg.content.media!
  const loadMedia = useUi((s) => s.loadMedia)
  const [ref, inView] = useInView<HTMLDivElement>('300px')
  const url = msg.mediaUrl
  const isGif = !!media.isGif
  const [dims, setDims] = useState<{ w: number; h: number } | null>(
    media.width && media.height && media.width > 0 && media.height > 0 ? { w: media.width, h: media.height } : null,
  )
  const [duration, setDuration] = useState<number | undefined>(media.seconds)

  useEffect(() => {
    if (media.width && media.height && media.width > 0 && media.height > 0) {
      setDims({ w: media.width, h: media.height })
    }
    if (media.seconds) setDuration(media.seconds)
  }, [media.width, media.height, media.seconds])

  useEffect(() => {
    if (!inView || url || msg.mediaLoading || msg.mediaError) return
    void loadMedia(msg)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, url, msg.mediaLoading, msg.mediaError])

  const captureVideoMeta = (el: HTMLVideoElement) => {
    if (el.videoWidth > 0 && el.videoHeight > 0 && !(media.width && media.height)) {
      setDims((prev) => prev || { w: el.videoWidth, h: el.videoHeight })
    }
    if (Number.isFinite(el.duration) && el.duration > 0 && !media.seconds) {
      setDuration(Math.round(el.duration))
    }
  }

  // Keep the same proportions as a WhatsApp video message: a poster with a
  // centered play control for videos, or inline autoplay for GIFs. A concrete
  // width + aspect-ratio avoids the collapsed tiny native-player box.
  const rawRatio = dims && dims.w > 0 && dims.h > 0 ? dims.w / dims.h : 16 / 9
  const ratio = Math.min(2.4, Math.max(0.6, rawRatio))
  const boxWidth = ratio >= 320 / 380 ? 320 : Math.round(380 * ratio)
  const seconds = duration || media.seconds || 0
  const clickable = () => {
    if (msg.mediaError) void loadMedia(msg)
    else onOpen()
  }

  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      title={msg.mediaError || (isGif ? '点击查看 GIF' : '点击播放视频')}
      onClick={clickable}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          clickable()
        }
      }}
      className="relative block max-w-full cursor-pointer select-none overflow-hidden rounded-[10px] bg-black outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-2)]"
      style={{ width: boxWidth, maxWidth: '100%', aspectRatio: `${boxWidth} / ${Math.max(1, Math.round(boxWidth / ratio))}` }}
    >
      {media.thumb ? (
        <img
          src={media.thumb}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover"
          onLoad={(e) => {
            const el = e.currentTarget
            if (!dims && el.naturalWidth > 0 && el.naturalHeight > 0) setDims({ w: el.naturalWidth, h: el.naturalHeight })
          }}
        />
      ) : null}
      {isGif && url ? (
        <video
          src={url}
          poster={media.thumb}
          autoPlay
          loop
          muted
          playsInline
          className="absolute inset-0 h-full w-full object-cover"
          onLoadedMetadata={(e) => captureVideoMeta(e.currentTarget)}
        />
      ) : !media.thumb && url ? (
        <video
          src={url}
          poster={media.thumb}
          muted
          playsInline
          preload="auto"
          className="absolute inset-0 h-full w-full object-cover"
          onLoadedMetadata={(e) => captureVideoMeta(e.currentTarget)}
        />
      ) : !media.thumb && !url ? (
        <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-[#2a3942] to-[#111b21] text-white/45">
          <Video size={38} />
        </div>
      ) : null}

      {/* GIF: inline autoplay; show a small badge. */}
      {isGif && url && (
        <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-white">
          GIF
        </span>
      )}

      {/* Normal video: centered play button + duration chip. */}
      {!isGif && (
        <>
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-black/10" />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            {msg.mediaError ? (
              <span className="flex items-center gap-1.5 rounded-lg bg-black/65 px-3 py-1.5 text-[12px] text-white">
                <AlertCircle size={13} /> 下载失败，点击重试
              </span>
            ) : !url && msg.mediaLoading ? (
              <Loader2 size={28} className="animate-spin text-white/90" />
            ) : (
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/45 text-white shadow-lg backdrop-blur-[2px] transition group-hover:scale-105">
                <Play size={26} fill="currentColor" className="ml-0.5" />
              </span>
            )}
          </div>
          {seconds > 0 && (
            <span className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-medium tabular-nums leading-tight text-white">
              {formatClock(seconds)}
            </span>
          )}
        </>
      )}
      {isGif && !url && !msg.mediaError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/15">
          {msg.mediaLoading ? <Loader2 size={26} className="animate-spin text-white/90" /> : null}
        </div>
      )}
      {isGif && msg.mediaError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35">
          <span className="flex items-center gap-1.5 rounded-lg bg-black/65 px-3 py-1.5 text-[12px] text-white">
            <AlertCircle size={13} /> 下载失败，点击重试
          </span>
        </div>
      )}
    </div>
  )
}

function StickerView({ msg, onOpen }: { msg: MessageDTO; onOpen: () => void }) {
  const loadMedia = useUi((s) => s.loadMedia)
  const [ref, inView] = useInView<HTMLDivElement>('300px')
  const url = msg.mediaUrl
  useEffect(() => {
    if (!inView || url || msg.mediaLoading || msg.mediaError) return
    void loadMedia(msg)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, url, msg.mediaLoading, msg.mediaError])

  return (
    <div ref={ref} className="relative">
      {url ? (
        <img src={url} alt="贴纸" className="h-[140px] w-[140px] cursor-pointer object-contain drop-shadow" onClick={onOpen} draggable={false} />
      ) : (
        <button
          type="button"
          title={msg.mediaError || undefined}
          onClick={() => (msg.mediaError ? void loadMedia(msg) : undefined)}
          className="flex h-[140px] w-[140px] items-center justify-center rounded-lg bg-black/10"
        >
          {msg.mediaLoading ? <Loader2 size={24} className="animate-spin text-[var(--text-secondary)]" /> : <span className="text-4xl opacity-50">🧩</span>}
        </button>
      )}
    </div>
  )
}

function DocumentView({ msg }: { msg: MessageDTO }) {
  const media = msg.content.media!
  const loadMedia = useUi((s) => s.loadMedia)
  const toast = useUi((s) => s.toast)
  const [busy, setBusy] = useState(false)
  const url = msg.mediaUrl

  const download = async (e: React.MouseEvent) => {
    e.stopPropagation()
    let target = url
    if (!target) {
      setBusy(true)
      target = await loadMedia(msg)
      setBusy(false)
    }
    if (!target) {
      toast('文件下载失败', 'error')
      return
    }
    const a = document.createElement('a')
    a.href = target
    a.download = media.fileName || 'file'
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  const ext = (media.fileName || '').split('.').pop()?.toUpperCase().slice(0, 4) || 'FILE'
  return (
    <div className="flex min-w-[230px] max-w-[320px] items-center gap-3 rounded-lg bg-black/10 p-2">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-black/15 text-[var(--text-bubble-meta)]">
        <FileText size={22} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-medium">{media.fileName || 'document'}</div>
        <div className="text-[11px] text-[var(--text-bubble-meta)]">
          {ext} · {formatBytes(media.fileSize) || '未知大小'}
        </div>
      </div>
      <button
        type="button"
        onClick={(e) => void download(e)}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-bubble-meta)] hover:bg-black/15"
        title="下载"
      >
        {busy ? <Loader2 size={18} className="animate-spin" /> : <Download size={18} />}
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Poll
// ---------------------------------------------------------------------------

function PollView({ msg }: { msg: MessageDTO }) {
  const poll = msg.content.poll!
  const me = useUi((s) => s.me)
  const toast = useUi((s) => s.toast)
  const [selected, setSelected] = useState<string[]>([])
  const [sending, setSending] = useState(false)

  const votes = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const v of poll.votes || []) map.set(v.name, v.voters || [])
    return map
  }, [poll.votes])

  const meIds = new Set([me?.jid, me?.lid].filter(Boolean).map((j) => jidNormalize(j!)))
  const isMine = (jid: string) => meIds.has(jidNormalize(jid)) || jidUser(jid) === jidUser(me?.jid || '')
  const myVotes = poll.options.filter((o) => (votes.get(o) || []).some(isMine))
  const seen = new Set<string>()
  let totalVoters = 0
  for (const v of votes.values()) {
    for (const j of v) {
      const k = jidNormalize(j)
      if (!seen.has(k)) {
        seen.add(k)
        totalVoters++
      }
    }
  }

  const castVote = async (names: string[]) => {
    if (sending || !names.length) return
    setSending(true)
    try {
      await wa.votePoll(msg, names)
      setSelected([])
    } catch (err: any) {
      toast(err?.message || '投票失败', 'error')
    } finally {
      setSending(false)
    }
  }

  const clickOption = (name: string) => {
    if (poll.selectableCount > 1) {
      setSelected((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]))
    } else {
      void castVote([name])
    }
  }

  const maxVoters = Math.max(1, ...poll.options.map((o) => (votes.get(o) || []).length))

  return (
    <div className="min-w-[260px] max-w-[340px]">
      <div className="mb-1 flex items-center gap-2 text-[13px] font-semibold text-[var(--accent-2)]">
        <span className="flex h-5 w-5 items-center justify-center rounded bg-[var(--accent-soft)] text-[11px]">📊</span> 投票
      </div>
      <div className="mb-3 text-[15px] font-medium leading-snug">{poll.name}</div>
      <div className="space-y-2">
        {poll.options.map((opt, i) => {
          const voters = votes.get(opt) || []
          const chosenByMe = myVotes.includes(opt)
          const checked = selected.includes(opt)
          const pct = totalVoters ? Math.round((voters.length / totalVoters) * 100) : 0
          return (
            <button
              key={i}
              type="button"
              onClick={() => clickOption(opt)}
              className={cn(
                'relative flex w-full items-center gap-2 overflow-hidden rounded-lg px-3 py-2 text-left text-[14px] transition-colors',
                'bg-black/10 hover:bg-black/15',
                chosenByMe && 'ring-1 ring-[var(--accent-2)]',
              )}
              disabled={sending}
            >
              {(voters.length > 0 || chosenByMe) && (
                <span
                  className="absolute inset-y-0 left-0 bg-[var(--accent)]/25"
                  style={{ width: `${totalVoters ? Math.max(6, (voters.length / maxVoters) * 100) : 0}%` }}
                />
              )}
              <span
                className={cn(
                  'relative flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                  poll.selectableCount > 1 ? 'rounded-[3px]' : 'rounded-full',
                  chosenByMe || checked ? 'border-[var(--accent-2)] bg-[var(--accent-2)] text-[#111b21]' : 'border-[var(--text-secondary)]',
                )}
              >
                {(chosenByMe || checked) && <Check size={12} strokeWidth={3} />}
              </span>
              <span className="relative flex-1 break-words">{opt}</span>
              <span className="relative shrink-0 text-[12px] text-[var(--text-bubble-meta)]">
                {voters.length > 0 ? `${voters.length} · ${pct}%` : ''}
              </span>
            </button>
          )
        })}
      </div>
      <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-bubble-meta)]">
        <span>
          {totalVoters > 0 ? `${totalVoters} 人已投票` : '尚未有人投票'}
          {poll.selectableCount > 1 ? ` · 可选 ${poll.selectableCount} 项` : ''}
        </span>
        {poll.selectableCount > 1 && selected.length > 0 && (
          <button
            type="button"
            onClick={() => void castVote(selected)}
            disabled={sending}
            className="rounded-full bg-[var(--accent)] px-3 py-1 text-[12px] font-medium text-white disabled:opacity-60"
          >
            {sending ? '提交中…' : '投票'}
          </button>
        )}
      </div>
      {myVotes.length > 0 && (
        <div className="mt-1 text-[11px] text-[var(--accent-2)]">你已投票：{myVotes.join('、')}（点击其他选项可改票）</div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Other content types
// ---------------------------------------------------------------------------

function LocationView({ msg }: { msg: MessageDTO }) {
  const loc = msg.content.location!
  const mapsUrl = `https://www.openstreetmap.org/?mlat=${loc.lat}&mlon=${loc.lng}#map=15/${loc.lat}/${loc.lng}`
  const gmaps = `https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`
  return (
    <div className="min-w-[240px] max-w-[320px] overflow-hidden rounded-lg">
      <a href={gmaps} target="_blank" rel="noopener noreferrer" className="block">
        <div className="relative flex h-[130px] items-center justify-center overflow-hidden bg-gradient-to-br from-[#2d6a4f] via-[#40916c] to-[#1b4332]">
          <div className="absolute inset-0 opacity-25" style={{ backgroundImage: 'radial-gradient(circle at 20% 30%, #fff 1px, transparent 1px), radial-gradient(circle at 70% 60%, #fff 1px, transparent 1px)', backgroundSize: '26px 26px' }} />
          <MapPin size={40} className="relative text-white drop-shadow-lg" />
          {loc.isLive && <span className="absolute left-2 top-2 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] font-medium text-white">实时位置</span>}
        </div>
      </a>
      <div className="bg-black/10 p-2.5">
        {(loc.name || loc.address) && (
          <>
            <div className="text-[14px] font-medium">{loc.name || loc.address}</div>
            {loc.name && loc.address && <div className="text-[12px] text-[var(--text-bubble-meta)]">{loc.address}</div>}
          </>
        )}
        <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-[var(--text-bubble-meta)]">
          <span>
            {loc.lat.toFixed(5)}, {loc.lng.toFixed(5)}
          </span>
          <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[var(--link)]">
            地图 <ExternalLink size={11} />
          </a>
        </div>
        {loc.caption && <div className="mt-1.5 text-[13px]">{loc.caption}</div>}
      </div>
    </div>
  )
}

function ContactView({ msg }: { msg: MessageDTO }) {
  const openChatByJid = useUi((s) => s.openChatByJid)
  const cards = msg.content.contacts || []
  return (
    <div className="space-y-2">
      {cards.map((c, i) => {
        const phone = (c.phone || '').replace(/\D/g, '')
        return (
          <div key={i} className="flex min-w-[230px] max-w-[320px] items-center gap-3 rounded-lg bg-black/10 p-2.5">
            <Avatar name={c.displayName || phone} size={42} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium">{c.displayName || '联系人'}</div>
              <div className="text-[12px] text-[var(--bubble-meta,var(--text-bubble-meta))]">{phone ? formatPhone(phone) : ''}</div>
            </div>
            {phone && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  void openChatByJid(`${phone}@s.whatsapp.net`)
                }}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--accent-2)] hover:bg-black/10"
                title="发消息"
              >
                <MessageCircle size={18} />
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

function EventView({ msg }: { msg: MessageDTO }) {
  const ev = msg.content.event!
  const start = ev.startTime ? formatFullTime(ev.startTime) : ''
  const end = ev.endTime ? formatFullTime(ev.endTime) : ''
  return (
    <div className="min-w-[240px] max-w-[320px] rounded-lg bg-black/10 p-3">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--accent-2)]">
        <Calendar size={15} /> 活动
      </div>
      <div className="mt-1 text-[15px] font-medium">{ev.name}</div>
      {ev.description && <div className="mt-1 text-[13px] text-[var(--text-bubble-meta)]">{ev.description}</div>}
      <div className="mt-2 space-y-1 text-[12px] text-[var(--text-bubble-meta)]">
        {start && <div>开始：{start}</div>}
        {end && <div>结束：{end}</div>}
        {(ev.locationName || ev.address) && <div>地点：{ev.locationName || ev.address}</div>}
      </div>
    </div>
  )
}

function GroupInviteView({ msg }: { msg: MessageDTO }) {
  const inv = msg.content.groupInvite!
  const toast = useUi((s) => s.toast)
  const selectChat = useUi((s) => s.selectChat)
  const me = useUi((s) => s.me)
  const [joining, setJoining] = useState(false)
  const groupJid = inv.jid ? jidNormalize(inv.jid) : ''
  const existing = groupJid ? db.getGroup(groupJid) : undefined
  const isMember = !!existing && existing.participants.some((p) => p.jid === me?.jid)

  const join = async () => {
    if (!inv.code) return
    setJoining(true)
    try {
      const jid = await wa.joinGroup(inv.code)
      toast(`已加入群组：${inv.subject || ''}`, 'success')
      if (jid) await selectChat(jid)
    } catch (err: any) {
      toast(err?.message || '加入群组失败', 'error')
    } finally {
      setJoining(false)
    }
  }

  return (
    <div className="min-w-[250px] max-w-[330px] rounded-lg bg-black/10 p-3">
      <div className="flex items-center gap-3">
        <Avatar jid={groupJid} name={inv.subject} size={44} group />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-medium">{inv.subject || '群组邀请'}</div>
          <div className="text-[12px] text-[var(--text-bubble-meta)]">WhatsApp 群组邀请</div>
        </div>
      </div>
      {inv.text && <div className="mt-2 text-[13px]">{inv.text}</div>}
      {inv.code && !isMember && (
        <button
          type="button"
          onClick={() => void join()}
          disabled={joining}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-3 py-2 text-[13px] font-medium text-white hover:brightness-110 disabled:opacity-60"
        >
          <Users size={15} /> {joining ? '加入中…' : '加入群组'}
        </button>
      )}
      {isMember && <div className="mt-2 text-[12px] text-[var(--accent-2)]">你已是该群组成员</div>}
    </div>
  )
}

function ProductView({ msg }: { msg: MessageDTO }) {
  const p = msg.content.product!
  return (
    <div className="flex min-w-[240px] max-w-[320px] gap-3 rounded-lg bg-black/10 p-2.5">
      {p.image ? <img src={p.image} alt="" className="h-16 w-16 rounded object-cover" /> : <div className="flex h-16 w-16 items-center justify-center rounded bg-black/10"><ShoppingBag size={24} /></div>}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-medium">{p.title || '商品'}</div>
        {p.description && <div className="line-clamp-2 text-[12px] text-[var(--text-bubble-meta)]">{p.description}</div>}
        {p.price && (
          <div className="mt-1 text-[13px] font-semibold text-[var(--accent-2)]">
            {p.currency || ''} {p.price}
          </div>
        )}
      </div>
    </div>
  )
}

function ButtonsView({ msg }: { msg: MessageDTO }) {
  const activeChatJid = useUi((s) => s.activeChatJid)
  const toast = useUi((s) => s.toast)
  const click = async (text: string) => {
    if (!activeChatJid) return
    try {
      await wa.sendText(activeChatJid, text)
    } catch (err: any) {
      toast(err?.message || '发送失败', 'error')
    }
  }
  return (
    <div className="min-w-[240px] max-w-[330px]">
      {msg.content.title && <div className="mb-1 text-[14px] font-semibold">{msg.content.title}</div>}
      {msg.content.text && <div className="whitespace-pre-wrap break-words text-[14px]">{msg.content.text}</div>}
      {msg.content.footer && <div className="mt-1 text-[12px] text-[var(--text-bubble-meta)]">{msg.content.footer}</div>}
      {msg.content.buttons && msg.content.buttons.length > 0 && (
        <div className="mt-2.5 space-y-1.5">
          {msg.content.buttons.map((b, i) => (
            <button
              key={i}
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                void click(b.text)
              }}
              className="flex w-full items-center justify-center rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-[13px] font-medium text-[var(--accent-2)] hover:bg-black/5"
            >
              {b.text}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main bubble
// ---------------------------------------------------------------------------

function MessageBubbleImpl({ msg, chat, isGroup, pinned, groupTick, flash, selectionMode, selected, onToggleSelect, onStartSelect }: BubbleProps) {
  const me = useUi((s) => s.me)
  const replyToMessage = useUi((s) => s.replyToMessage)
  const editMessageStart = useUi((s) => s.editMessageStart)
  const setForwardMessage = useUi((s) => s.setForwardMessage)
  const openMediaViewer = useUi((s) => s.openMediaViewer)
  const jumpToMessage = useUi((s) => s.jumpToMessage)
  const setModal = useUi((s) => s.setModal)
  const toast = useUi((s) => s.toast)
  const selectChat = useUi((s) => s.selectChat)
  const loadMedia = useUi((s) => s.loadMedia)
  const translateEnabled = useUi((s) => s.translateSettings?.showTranslation !== false)

  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  const [reactOpen, setReactOpen] = useState(false)
  const bubbleRef = useRef<HTMLDivElement>(null)

  const content = msg.content
  const isSticker = content.type === 'sticker' && !content.text
  const fromMe = msg.fromMe
  const groupMeta = isGroup ? db.getGroup(chat.jid) : undefined
  // WhatsApp group admins/owner may delete other members' messages for everyone.
  const canDeleteOthers = isGroup && !fromMe && isGroupAdmin(groupMeta, me)
  const sender = senderLabel(msg, isGroup)
  const senderColor = nameColor(msg.participant || msg.fromJid || sender)
  const senderJid = jidNormalize(msg.participant || (isGroup && !fromMe ? msg.fromJid : '') || '')
  const showSenderAvatar = isGroup && !fromMe && !!senderJid
  const senderContact = showSenderAvatar ? db.getContact(senderJid) : undefined
  const [senderAvatarUrl, setSenderAvatarUrl] = useState<string | null | undefined>(senderContact?.avatar)

  useEffect(() => {
    if (!showSenderAvatar || !senderJid) {
      setSenderAvatarUrl(undefined)
      return
    }
    const known = db.getContact(senderJid)?.avatar
    if (known) {
      setSenderAvatarUrl(known)
      return
    }
    let cancelled = false
    void wa
      .ensureAvatar(senderJid)
      .then((url) => {
        if (!cancelled) setSenderAvatarUrl(url ?? null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [senderJid, showSenderAvatar])

  const myReaction = (msg.reactions || []).find((r) => jidNormalize(r.sender) === jidNormalize(me?.jid || '') || jidNormalize(r.sender) === jidNormalize(me?.lid || ''))

  useEffect(() => {
    if (!flash) return
    const el = bubbleRef.current
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [flash])

  const doReact = async (emoji: string) => {
    setReactOpen(false)
    try {
      const target = myReaction?.emoji === emoji ? '' : emoji
      await wa.react(msg.chatJid, msg.msgId, target)
    } catch (err: any) {
      toast(err?.message || '表情回应失败', 'error')
    }
  }

  const doDelete = async () => {
    try {
      if (fromMe || canDeleteOthers) {
        const prompt = fromMe ? '为所有人删除这条消息？' : '作为群管理员，为所有人删除这条消息？'
        if (!confirm(prompt)) return
        await wa.deleteMessage(msg.chatJid, msg.msgId, 'everyone')
      } else {
        if (!confirm('为你自己删除这条消息？')) return
        await wa.deleteMessage(msg.chatJid, msg.msgId, 'me')
      }
    } catch (err: any) {
      toast(err?.message || '删除失败', 'error')
    }
  }

  const copyText = async () => {
    try {
      await copyTextToClipboard(msg.text || content.text || '')
      toast('已复制到剪贴板', 'success')
    } catch {
      toast('复制失败', 'error')
    }
  }

  const downloadMedia = async () => {
    if (!content.media) return
    const url = await loadMedia(msg)
    if (!url) {
      toast('下载失败，请重试', 'error')
      return
    }
    try {
      const mime = content.media.mimetype || ''
      const ext = mime.includes('/') ? mime.split('/')[1].split(';')[0].replace('jpeg', 'jpg') : content.type
      const name = content.media.fileName || `${content.type}-${msg.msgId}.${ext || 'bin'}`
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      a.remove()
      toast('已开始下载', 'success')
    } catch {
      toast('下载失败', 'error')
    }
  }

  const saveSticker = async () => {
    try {
      const url = await loadMedia(msg)
      if (!url) {
        toast('贴纸加载失败', 'error')
        return
      }
      const blob = await fetch(url).then((r) => r.blob())
      await addStickerFromBlob(blob)
      toast('已保存到贴纸', 'success')
    } catch (err: any) {
      toast(err?.message || '保存贴纸失败', 'error')
    }
  }

  const pinnedNow = !!pinned

  const togglePin = async () => {
    try {
      await wa.pinMessage(chat.jid, msg, !pinnedNow)
    } catch (err: any) {
      toast(err?.message || '置顶操作失败', 'error')
    }
  }

  const openViewer = () => {
    if (content.viewOnce && !msg.viewOnceSeen) {
      void db.updateMessage(msg.chatJid, msg.msgId, { viewOnceSeen: true })
    }
    openMediaViewer(msg)
  }

  // Revoked/deleted messages still show their original content; a small status
  // badge in the bubble meta marks the deleted state (see RevokedBadge below).

  const menuItems: MenuItem[] = [
    { label: '回复', icon: <Reply size={16} />, onClick: () => replyToMessage(msg) },
    { label: '转发', icon: <Forward size={16} />, onClick: () => setForwardMessage(msg) },
    {
      label: pinnedNow ? '取消置顶' : '置顶消息',
      icon: pinnedNow ? <PinOff size={16} /> : <Pin size={16} />,
      onClick: () => void togglePin(),
    },
    ...(msg.text ? [{ label: '复制', icon: <Copy size={16} />, onClick: () => void copyText() }] : []),
    ...(fromMe && content.type === 'text' && !msg.revoked
      ? [{ label: '编辑', icon: <Pencil size={16} />, onClick: () => editMessageStart(msg) }]
      : []),
    {
      label: msg.starred ? '取消收藏' : '收藏消息',
      icon: <Star size={16} />,
      onClick: () => void wa.starMessage(msg.chatJid, msg.msgId, !msg.starred),
    },
    ...(onStartSelect ? [{ label: '选择', icon: <CheckCheck size={16} />, onClick: () => onStartSelect(msg) }] : []),
    ...(fromMe && isGroup && content.type !== 'system' && content.type !== 'call'
      ? [
          {
            label: '已读列表',
            icon: <CheckCheck size={16} />,
            onClick: () => setModal({ type: 'readList', chatJid: msg.chatJid, msgId: msg.msgId }),
          },
        ]
      : []),
    ...(content.media
      ? [
          { label: '下载', icon: <Download size={16} />, onClick: () => void downloadMedia() },
          { label: '查看媒体', icon: <Eye size={16} />, onClick: () => openViewer() },
        ]
      : []),
    ...(content.type === 'sticker' ? [{ label: '保存到贴纸', icon: <Sticker size={16} />, onClick: () => void saveSticker() }] : []),
    ...(!msg.revoked && !msg.deleted
      ? [
          { divider: true } as MenuItem,
          {
            label: fromMe ? '删除消息' : canDeleteOthers ? '删除消息（所有人）' : '删除（仅为我）',
            icon: <Trash2 size={16} />,
            danger: true,
            onClick: () => void doDelete(),
          } as MenuItem,
        ]
      : []),
  ]

  const openMenuAt = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    // clamp menu inside viewport by ContextMenu itself
    setMenuAt({ x: Math.min(e.clientX, window.innerWidth - 210), y: Math.min(e.clientY, window.innerHeight - 300) })
  }

  const bubbleBg = fromMe ? 'bg-[var(--bg-bubble-out)]' : 'bg-[var(--bg-bubble-in)]'
  const metaColor = fromMe ? 'text-[var(--text-bubble-out-meta)]' : 'text-[var(--text-bubble-meta)]'

  const renderContent = () => {
    switch (content.type) {
      case 'image':
        return <ImageView msg={msg} onOpen={openViewer} />
      case 'video':
        return <VideoView msg={msg} onOpen={openViewer} />
      case 'sticker':
        return <StickerView msg={msg} onOpen={openViewer} />
      case 'document':
        return <DocumentView msg={msg} />
      case 'audio':
      case 'ptt':
        return <AudioPlayer msg={msg} isPtt={content.type === 'ptt'} />
      case 'location':
      case 'live_location':
        return <LocationView msg={msg} />
      case 'contact':
      case 'contacts':
        return <ContactView msg={msg} />
      case 'poll':
        return <PollView msg={msg} />
      case 'event':
        return <EventView msg={msg} />
      case 'group_invite':
        return <GroupInviteView msg={msg} />
      case 'product':
        return <ProductView msg={msg} />
      case 'buttons':
        return <ButtonsView msg={msg} />
      case 'text':
        return (
          <div className="whitespace-pre-wrap break-words text-[14.2px] leading-[19px]">
            {renderRichText(content.text || msg.text || '')}
          </div>
        )
      default:
        return (
          <div className="text-[13px] italic opacity-75">
            {content.text || `[暂不支持的消息类型${content.rawType ? `: ${content.rawType}` : ''}]`}
          </div>
        )
    }
  }

  const mediaCaption = content.media?.caption || (['image', 'video', 'document'].includes(content.type) ? content.text : '') || ''
  const showCaptionBelow = !!mediaCaption && ['image', 'video', 'document'].includes(content.type)
  const hasVisualMedia = ['image', 'video', 'document'].includes(content.type)

  return (
    <div
      className={cn('group relative flex px-2 py-0.5', fromMe ? 'justify-end' : 'justify-start', flash && 'flash-target rounded-lg', selectionMode && 'cursor-pointer')}
      data-msgid={msg.msgId}
      ref={bubbleRef}
      onClickCapture={
        selectionMode
          ? (e) => {
              e.preventDefault()
              e.stopPropagation()
              onToggleSelect?.(msg)
            }
          : undefined
      }
    >
      {showSenderAvatar && (
        <div className="mr-1.5 flex shrink-0 items-end self-end pb-1">
          <Avatar
            jid={senderContact?.jid || senderJid}
            name={sender || jidPlaceholderLabel(senderJid)}
            url={senderAvatarUrl ?? senderContact?.avatar ?? undefined}
            size={28}
          />
        </div>
      )}
      <div className={cn('relative max-w-[78%] md:max-w-[65%]', isSticker ? '' : 'min-w-[80px]')}>
        {selectionMode && (
          <span
            className={cn(
              'absolute top-1/2 z-20 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full border-2 transition-colors',
              fromMe ? '-left-7' : '-right-7',
              selected ? 'border-[var(--accent-2)] bg-[var(--accent-2)] text-white' : 'border-[var(--border-strong)] bg-[var(--bg-panel)]',
            )}
          >
            {selected && <Check size={13} strokeWidth={3} />}
          </span>
        )}
        {/* Sender name (groups, incoming) */}
        {!fromMe && isGroup && sender && !isSticker && (
          <div className="mb-0.5 pl-1 text-[13px] font-medium" style={{ color: senderColor }}>
            {sender}
          </div>
        )}

        <div
          className={cn(
            'relative px-2 py-1.5 text-[14px] text-[var(--text-primary)] shadow-sm',
            isSticker ? 'bg-transparent p-0 shadow-none' : bubbleBg,
            isSticker ? '' : fromMe ? 'bubble-out' : 'bubble-in',
            hasVisualMedia && 'p-1',
            selected && 'ring-2 ring-[var(--accent-2)] rounded-xl',
          )}
          onContextMenu={openMenuAt}
          onDoubleClick={() => {
            if (!selectionMode) replyToMessage(msg)
          }}
        >
          {/* forwarded label */}
          {content.forwarded && (
            <div className={cn('mb-1 flex items-center gap-1 pl-1 text-[11px] italic opacity-75', hasVisualMedia && 'pt-1 text-white drop-shadow')}>
              <Forward size={12} /> 已转发
            </div>
          )}

          {/* quoted message */}
          {content.quoted && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                if (content.quoted?.msgId) {
                  if (content.quoted.chatJid && content.quoted.chatJid !== msg.chatJid) {
                    void selectChat(content.quoted.chatJid)
                  } else {
                    jumpToMessage(content.quoted.msgId)
                  }
                }
              }}
              className="mb-1 flex w-full items-stretch gap-2 overflow-hidden rounded-md bg-[var(--quote-bg)] p-1.5 text-left"
            >
              <span className="w-[3px] shrink-0 rounded-full bg-[var(--quote-bar)]" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-medium text-[var(--quote-bar)]">
                  {content.quoted.fromMe
                    ? '你'
                    : (() => {
                        if (!content.quoted.sender) return content.quoted.senderName || '消息'
                        const qc = db.getContact(content.quoted.sender)
                        return (
                          qc?.name ||
                          qc?.username ||
                          qc?.verifiedName ||
                          content.quoted.senderName ||
                          contactDisplayName(qc) ||
                          jidPlaceholderLabel(content.quoted.sender) ||
                          '消息'
                        )
                      })()}
                </span>
                <span className="mt-0.5 flex items-center gap-1 truncate text-[12px] text-[var(--text-bubble-meta)]">
                  {previewIcon(content.quoted.preview.type)}
                  <span className="truncate">
                    {content.quoted.preview.text ||
                      (content.quoted.preview.type === 'poll'
                        ? content.quoted.preview.pollName
                        : content.quoted.preview.type === 'contact' || content.quoted.preview.type === 'contacts'
                          ? content.quoted.preview.contactName
                          : content.quoted.preview.type === 'document'
                            ? content.quoted.preview.fileName
                            : mediaTypeLabel(content.quoted.preview.mediaKind || content.quoted.preview.type))}
                  </span>
                </span>
              </span>
            </button>
          )}

          {/* body */}
          {hasVisualMedia ? (
            <div className="overflow-hidden">
              {renderContent()}
              <div className="px-1.5 pb-0.5 pt-1">
                {showCaptionBelow && (
                  <div className="whitespace-pre-wrap break-words text-[14px] leading-[19px] text-[var(--text-primary)]">
                    {renderRichText(mediaCaption)}
                  </div>
                )}
                <div className={cn('mt-0.5 flex items-center justify-end gap-1 text-[11px]', metaColor)}>
                  {msg.revoked && <RevokedBadge fromMe={fromMe} />}
                  {content.isEdited && <span className="mr-0.5 text-[10px] italic opacity-80">已编辑</span>}
                  {pinnedNow && <Pin size={10} className="opacity-80" />}
                  <span>{formatMsgTime(msg.ts)}</span>
                  <Ticks msg={msg} />
                </div>
              </div>
            </div>
          ) : isSticker ? (
            <>
              {renderContent()}
              <div className={cn('mt-0.5 flex items-center justify-end gap-1 pr-1 text-[10px]', metaColor)}>
                {msg.revoked && <RevokedBadge fromMe={fromMe} />}
                <span>{formatMsgTime(msg.ts)}</span>
                <Ticks msg={msg} />
              </div>
            </>
          ) : (
            <>
              {renderContent()}
              {/* link preview */}
              {content.linkPreview && (content.linkPreview.title || content.linkPreview.description) && (
                <a
                  href={content.linkPreview.url || '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1.5 block overflow-hidden rounded-lg bg-[var(--quote-bg)]"
                  onClick={(e) => e.stopPropagation()}
                >
                  {content.linkPreview.thumb && <img src={content.linkPreview.thumb} alt="" className="max-h-[160px] w-full object-cover" />}
                  <div className="p-2">
                    {content.linkPreview.title && <div className="line-clamp-2 text-[13px] font-medium">{content.linkPreview.title}</div>}
                    {content.linkPreview.description && <div className="line-clamp-2 text-[12px] text-[var(--text-bubble-meta)]">{content.linkPreview.description}</div>}
                    {content.linkPreview.url && <div className="mt-0.5 truncate text-[11px] text-[var(--link)]">{content.linkPreview.url}</div>}
                  </div>
                </a>
              )}
              {/* translation shown under the original text (received and own messages) */}
              {translateEnabled &&
                content.type === 'text' &&
                (msg.translating || msg.translatedText || msg.translateError) &&
                (() => {
                  const original = (content.text || msg.text || '').trim()
                  const translated = (msg.translatedText || '').trim()
                  const showText = !!translated && translated !== original
                  if (!msg.translating && !msg.translateError && !showText) return null
                  return (
                    <div className="mt-1 border-t border-black/10 pt-1 text-[13px] leading-[19px]">
                      {msg.translating && !translated ? (
                        <div className="text-[11.5px] italic text-[var(--text-bubble-meta)]">翻译中…</div>
                      ) : showText ? (
                        <>
                          <div className="whitespace-pre-wrap break-words text-[var(--text-primary)]">{renderRichText(translated)}</div>
                          <div className={cn('mt-0.5 text-[10.5px]', metaColor)}>
                            译文 · {translateLangLabel(msg.translatedLang)}
                          </div>
                        </>
                      ) : msg.translateError ? (
                        <div title={msg.translateError} className="text-[11.5px] text-[var(--danger)]">
                          翻译失败，显示原文
                        </div>
                      ) : null}
                    </div>
                  )
                })()}
              <div className={cn('mt-0.5 flex items-center justify-end gap-1 pl-3 text-[11px] leading-none', metaColor)}>
                {msg.revoked && <RevokedBadge fromMe={fromMe} />}
                {content.isEdited && <span className="mr-0.5 text-[10px] italic opacity-80">已编辑</span>}
                <span>{formatMsgTime(msg.ts)}</span>
                <Ticks msg={msg} />
              </div>
            </>
          )}

          {msg.pending && !msg.error && (
            <span className="pointer-events-none absolute -bottom-1 -left-1 h-2 w-2 rounded-full bg-[var(--accent-2)] opacity-60" />
          )}
        </div>

        {/* Reactions */}
        {msg.reactions && msg.reactions.length > 0 && (
          <div className={cn('absolute -bottom-3.5 z-10 flex gap-1', fromMe ? 'right-1' : 'left-1')}>
            {groupReactions(msg).map((r) => {
              const reacted = r.senders.some((s) => jidNormalize(s) === jidNormalize(me?.jid || ''))
              return (
                <button
                  key={r.emoji}
                  type="button"
                  className={cn(
                    'flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[12px] leading-none shadow',
                    reacted ? 'border-[var(--accent-2)] bg-[var(--bg-header)]' : 'border-[var(--border-color)] bg-[var(--bg-header)]',
                  )}
                  title={r.senders.map((s) => (jidNormalize(s) === jidNormalize(me?.jid || '') ? '你' : contactDisplayName(db.getContact(s)) || jidPlaceholderLabel(s))).join('、')}
                  onClick={(e) => {
                    e.stopPropagation()
                    void doReact(r.emoji)
                  }}
                >
                  <span>{r.emoji}</span>
                  {r.senders.length > 1 && <span className="text-[10px] text-[var(--text-secondary)]">{r.senders.length}</span>}
                </button>
              )
            })}
          </div>
        )}

        {/* Hover actions */}
        <div
          className={cn(
            'absolute top-0 z-20 items-center gap-0.5 rounded-full bg-[var(--bg-header)] px-1 py-0.5 shadow transition-opacity',
            selectionMode ? 'hidden' : 'hidden opacity-0 group-hover:flex group-hover:opacity-100',
            fromMe ? 'right-full mr-1.5' : 'left-full ml-1.5',
          )}
        >
          <button
            type="button"
            title="表情回应"
            onMouseEnter={() => setReactOpen(true)}
            onClick={(e) => {
              e.stopPropagation()
              setReactOpen((v) => !v)
            }}
            className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--icon)] hover:bg-[var(--bg-hover)]"
          >
            <SmilePlus size={16} />
          </button>
          <button
            type="button"
            title="回复"
            onClick={(e) => {
              e.stopPropagation()
              replyToMessage(msg)
            }}
            className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--icon)] hover:bg-[var(--bg-hover)]"
          >
            <Reply size={16} />
          </button>
          <button
            type="button"
            title="更多"
            onClick={(e) => {
              e.stopPropagation()
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
              setMenuAt({ x: fromMe ? r.right - 200 : r.left, y: r.bottom + 4 })
            }}
            className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--icon)] hover:bg-[var(--bg-hover)]"
          >
            <MoreVertical size={16} />
          </button>
          {reactOpen && (
            <div
              className="absolute -top-11 left-1/2 flex -translate-x-1/2 gap-1 rounded-full bg-[var(--bg-dropdown)] px-2 py-1.5 shadow-2xl"
              onMouseLeave={() => setReactOpen(false)}
            >
              {QUICK_REACTIONS.map((e) => (
                <button
                  key={e}
                  type="button"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-lg transition-transform hover:scale-125"
                  onClick={(ev) => {
                    ev.stopPropagation()
                    void doReact(e)
                  }}
                >
                  {e}
                </button>
              ))}
            </div>
          )}
        </div>

        {menuAt && <ContextMenu x={menuAt.x} y={menuAt.y} items={menuItems} onClose={() => setMenuAt(null)} />}
      </div>
    </div>
  )
}

function groupReactions(msg: MessageDTO): Array<{ emoji: string; senders: string[] }> {
  const map = new Map<string, string[]>()
  for (const r of msg.reactions || []) {
    if (!r.emoji) continue
    const arr = map.get(r.emoji) || []
    arr.push(r.sender)
    map.set(r.emoji, arr)
  }
  return [...map.entries()].map(([emoji, senders]) => ({ emoji, senders }))
}

// ---------------------------------------------------------------------------
// Centered system / call messages
// ---------------------------------------------------------------------------

function SystemMessageImpl({ msg, isGroup, groupTick }: { msg: MessageDTO; isGroup: boolean; groupTick?: unknown }) {
  // Re-derive stub text from the raw event so older stored messages pick up
  // improved participant-name parsing/localization immediately.
  const derivedText = (() => {
    const raw = msg.raw
    if (!raw?.messageStubType || msg.content.type !== 'system') return ''
    try {
      const group = db.getGroup(msg.chatJid)
      const resolveName = (jid?: string, phone?: string) => {
        const norm = jidNormalize(jid || '')
        const p = group?.participants.find(
          (pt) => (pt.jid && pt.jid === norm) || (pt.lid && pt.lid === norm) || (phone && pt.phone === phone),
        )
        const c = (p?.jid ? db.getContact(p.jid) : undefined) || db.getContact(norm) || (norm ? db.findContactByLidOrPhone(norm) : undefined)
        return String(p?.name || p?.notify || c?.name || c?.notify || c?.username || c?.verifiedName || '').trim()
      }
      const parsed = parseIncoming(raw, { resolveName })
      if ((parsed.action === 'system' || parsed.action === 'message') && parsed.content?.systemText) {
        return parsed.content.systemText
      }
    } catch {
      // fall back to stored text
    }
    return ''
  })()
  const text = derivedText || msg.content.systemText || msg.text || ''
  if (!text) return null
  const sender = senderLabel(msg, isGroup)
  const time = formatMsgTime(msg.ts)
  if (msg.content.type === 'call') {
    const missed = msg.content.call?.missed
    return (
      <div className="flex justify-center px-4 py-1" data-msgid={msg.msgId}>
        <div className="flex items-center gap-2 rounded-lg bg-[var(--bg-bubble-sys)] px-3 py-1.5 text-[12.5px] text-[var(--text-secondary)] shadow-sm">
          {missed ? <PhoneMissed size={15} className="text-[var(--danger)]" /> : msg.content.call?.isVideo ? <Video size={15} /> : <Phone size={15} />}
          <span className={cn(missed && 'text-[var(--danger)]')}>{text}</span>
          <span className="text-[11px] opacity-70">{time}</span>
        </div>
      </div>
    )
  }
  return (
    <div className="flex justify-center px-4 py-1" data-msgid={msg.msgId}>
      <div className="max-w-[85%] rounded-lg bg-[var(--bg-bubble-sys)] px-3 py-1.5 text-center text-[12.5px] text-[var(--text-secondary)] shadow-sm">
        {sender && <span className="font-medium text-[var(--text-primary)]">{sender} </span>}
        {text}
        <span className="ml-1.5 text-[11px] opacity-70">{time}</span>
      </div>
    </div>
  )
}

/**
 * Messages rarely change, so skip re-rendering a bubble unless its own data
 * (or the selection state) changed. A chat with thousands of messages would
 * otherwise re-render every bubble on each incoming message.
 */
export const MessageBubble = memo(MessageBubbleImpl, (a, b) =>
  a.msg === b.msg &&
  a.chat.jid === b.chat.jid &&
  a.chat.pinnedMessage === b.chat.pinnedMessage &&
  a.isGroup === b.isGroup &&
  a.pinned === b.pinned &&
  a.groupTick === b.groupTick &&
  a.flash === b.flash &&
  a.selectionMode === b.selectionMode &&
  a.selected === b.selected &&
  a.onToggleSelect === b.onToggleSelect &&
  a.onStartSelect === b.onStartSelect,
)

/** Re-derives its text from the raw event (a protobuf parse), so only re-render when the message or group data changed. */
export const SystemMessage = memo(SystemMessageImpl, (a, b) => a.msg === b.msg && a.isGroup === b.isGroup && a.groupTick === b.groupTick)

export { formatDayLabel }
