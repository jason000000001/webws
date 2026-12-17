import React, { useEffect, useState } from 'react'
import { X, ChevronLeft, ChevronRight, Download, Reply, Loader2 } from 'lucide-react'
import { useUi } from '../../state/store'
import { db, contactDisplayName } from '../../protocol/db'
import { wa } from '../../protocol/client'
import { formatPhone, jidUser } from '../../protocol/normalize'
import { Avatar, formatFullTime } from '../common'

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
  const sender = msg.fromMe ? '你' : msg.senderName || contactDisplayName(db.getContact(msg.participant || msg.fromJid)) || (chat ? chat.name : '') || formatPhone(jidUser(msg.fromJid))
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
          <video src={url} controls autoPlay playsInline className="max-h-full max-w-full rounded-lg" />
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
