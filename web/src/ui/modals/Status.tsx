import React, { useEffect, useRef, useState } from 'react'
import { X, Trash2, Loader2, Send, Type, Image as ImageIcon, Video, ChevronLeft, ChevronRight } from 'lucide-react'
import { useUi } from '../../state/store'
import { db, contactDisplayName } from '../../protocol/db'
import { wa } from '../../protocol/client'
import { formatPhone, jidUser, jidPlaceholderLabel } from '../../protocol/normalize'
import type { MessageDTO, StatusItem } from '../../protocol/types'
import { Avatar, Modal, Spinner, cn, formatClock, formatMsgTime } from '../common'

const STATUS_BG = ['#25D366', '#128C7E', '#0B141A', '#1D4ED8', '#7C3AED', '#DC2626', '#EA580C', '#0891B2']

function timeAgo(ts: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - ts)
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  return formatMsgTime(ts)
}

function argbToHex(argb: any): string | undefined {
  const n = typeof argb === 'number' ? argb : Number(argb)
  if (!Number.isFinite(n) || n === 0) return undefined
  const rgb = n & 0xffffff
  return `#${rgb.toString(16).padStart(6, '0')}`
}

export function StatusViewer() {
  const sv = useUi((s) => s.statusViewer)
  const close = useUi((s) => s.closeStatusViewer)
  const setStatusViewer = useUi((s) => s.setStatusViewer)
  const refreshStatuses = useUi((s) => s.refreshStatuses)
  const toast = useUi((s) => s.toast)
  const setMediaUrl = useState<string | undefined>(undefined)
  const [mediaUrl, setMediaUrlState] = setMediaUrl
  const [loadingMedia, setLoadingMedia] = useState(false)
  const [reply, setReply] = useState('')
  const [paused, setPaused] = useState(false)
  const [sendingReply, setSendingReply] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const group = sv ? sv.groups[sv.gi] : null
  const item: StatusItem | undefined = group?.items[sv?.ii ?? 0]
  const msg = item?.message
  const msgId = item?.msgId
  const isOwn = !!item?.fromMe

  // advance logic
  const next = () => {
    if (!sv) return
    if (sv.ii + 1 < (sv.groups[sv.gi]?.items.length || 0)) setStatusViewer(sv.gi, sv.ii + 1)
    else if (sv.gi + 1 < sv.groups.length) setStatusViewer(sv.gi + 1, 0)
    else close()
  }
  const prev = () => {
    if (!sv) return
    if (sv.ii > 0) setStatusViewer(sv.gi, sv.ii - 1)
    else if (sv.gi > 0) {
      const pg = sv.groups[sv.gi - 1]
      setStatusViewer(sv.gi - 1, Math.max(0, pg.items.length - 1))
    }
  }

  // mark viewed
  useEffect(() => {
    if (!item) return
    if (!item.viewed) {
      void wa.viewStatuses([item]).then(() => refreshStatuses())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgId])

  // load media
  useEffect(() => {
    let cancelled = false
    setMediaUrlState(item?.message.mediaUrl)
    if (!item?.message.content.media) return
    if (item.message.mediaUrl) return
    if (item.message.mediaError) return
    setLoadingMedia(true)
    wa.loadMedia(item.message)
      .then((url) => {
        if (!cancelled && url) setMediaUrlState(url)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingMedia(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgId])

  // auto advance
  useEffect(() => {
    if (!item || paused) return
    const c = item.message.content
    let ms = 5000
    if (c.type === 'video') ms = Math.max(4000, Math.min(30000, (c.media?.seconds || 8) * 1000 + 1500))
    const t = setTimeout(() => next(), ms)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgId, paused, sv?.gi, sv?.ii])

  // keyboard
  useEffect(() => {
    if (!sv) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      else if (e.key === 'ArrowRight' && !(e.target instanceof HTMLInputElement)) next()
      else if (e.key === 'ArrowLeft' && !(e.target instanceof HTMLInputElement)) prev()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!sv || !group || !item) return null

  const content = item.message.content
  const media = content.media
  const textBg = argbToHex((item.message.raw?.message?.extendedTextMessage as any)?.backgroundColor) || STATUS_BG[0]
  const senderName = isOwn ? '我的状态' : group.senderName || contactDisplayName(db.getContact(group.sender)) || jidPlaceholderLabel(group.sender)

  const sendReply = async () => {
    const text = reply.trim()
    if (!text || sendingReply) return
    setSendingReply(true)
    try {
      let target = group.sender
      if (isOwn) {
        target = useUi.getState().me?.jid || target
      } else if (!target.endsWith('@s.whatsapp.net')) {
        target = await db.canonicalJid(target)
      }
      await wa.sendText(target, text, { replyTo: item.message })
      setReply('')
      toast('已回复状态', 'success')
    } catch (err: any) {
      toast(err?.message || '回复失败', 'error')
    } finally {
      setSendingReply(false)
    }
  }

  const deleteStatus = async () => {
    if (deleting || !msg) return
    setDeleting(true)
    try {
      await wa.deleteStatus(msg)
      await refreshStatuses()
      const remaining = group.items.filter((x) => x.msgId !== item.msgId)
      if (remaining.length === 0) {
        if (sv.gi + 1 < sv.groups.length) setStatusViewer(sv.gi + 1, 0)
        else close()
      } else {
        const idx = Math.min(sv.ii, remaining.length - 1)
        const nextGroups = sv.groups.map((g, i) => (i === sv.gi ? { ...g, items: remaining } : g))
        useUi.setState({ statusViewer: { groups: nextGroups, gi: sv.gi, ii: idx } })
      }
    } catch (err: any) {
      toast(err?.message || '删除状态失败', 'error')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/95">
      <div className="relative flex h-full w-full max-w-[480px] flex-col overflow-hidden bg-[#0b141a] md:h-[min(92vh,860px)] md:rounded-xl md:shadow-2xl">
        {/* progress bars */}
        <div className="absolute left-0 right-0 top-0 z-30 flex gap-1 px-2 pt-2">
          {group.items.map((it, i) => (
            <div key={it.msgId} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/25">
              <div
                className={cn('h-full bg-white transition-[width]', i < sv.ii ? 'w-full' : i === sv.ii ? 'w-full opacity-90' : 'w-0')}
                style={i === sv.ii ? { animation: paused ? 'none' : `status-progress ${content.type === 'video' ? Math.max(4, Math.min(30, (media?.seconds || 8) + 1.5)) : 5}s linear forwards` } : undefined}
              />
            </div>
          ))}
        </div>
        <style>{`@keyframes status-progress { from { width: 0% } to { width: 100% } }`}</style>

        {/* header */}
        <div className="relative z-30 flex items-center gap-3 bg-gradient-to-b from-black/65 to-transparent px-3 pb-6 pt-5">
          <Avatar jid={group.sender} name={senderName} url={group.avatar} size={38} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-medium text-white">{senderName}</div>
            <div className="text-[11.5px] text-white/70">{timeAgo(item.ts)}</div>
          </div>
          {isOwn && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                void deleteStatus()
              }}
              className="rounded-full p-2 text-white/85 hover:bg-white/10"
              title="删除此状态"
              disabled={deleting}
            >
              {deleting ? <Loader2 size={18} className="animate-spin" /> : <Trash2 size={19} />}
            </button>
          )}
          <button type="button" onClick={close} className="rounded-full p-2 text-white/85 hover:bg-white/10" title="关闭">
            <X size={21} />
          </button>
        </div>

        {/* content */}
        <div className="relative flex min-h-0 flex-1 items-center justify-center" onClick={next}>
          {(content.type === 'text' || (!media && !content.media)) && (
            <div className="flex h-full w-full items-center justify-center p-8 text-center" style={{ background: `linear-gradient(160deg, ${textBg}, ${textBg}cc)` }}>
              <div className="max-h-full overflow-y-auto whitespace-pre-wrap break-words text-[24px] font-medium leading-relaxed text-white">{content.text || item.message.text}</div>
            </div>
          )}
          {media && content.type === 'image' && (
            <div className="relative flex h-full w-full items-center justify-center bg-black">
              {mediaUrl ? (
                <img src={mediaUrl} alt="" className="max-h-full max-w-full object-contain" />
              ) : (
                <div className="relative flex h-full w-full items-center justify-center">
                  {media.thumb && <img src={media.thumb} alt="" className="h-full w-full object-contain opacity-60 blur-sm" />}
                  <div className="absolute inset-0 flex items-center justify-center">
                    {item.message.mediaError ? <span className="rounded bg-black/60 px-3 py-1.5 text-xs text-white">下载失败</span> : <Loader2 size={28} className="animate-spin text-white" />}
                  </div>
                </div>
              )}
              {media.caption && (
                <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 to-transparent px-4 pb-8 pt-10 text-center text-[15px] text-white">{media.caption}</div>
              )}
            </div>
          )}
          {media && content.type === 'video' && (
            <div className="relative flex h-full w-full items-center justify-center bg-black">
              {mediaUrl ? (
                <video src={mediaUrl} autoPlay playsInline className="max-h-full max-w-full" poster={media.thumb} onClick={(e) => { e.stopPropagation(); const v = e.currentTarget; if (v.paused) void v.play(); else v.pause() }} />
              ) : (
                <div className="relative flex h-full w-full items-center justify-center">
                  {media.thumb && <img src={media.thumb} alt="" className="h-full w-full object-contain opacity-60 blur-sm" />}
                  <div className="absolute inset-0 flex items-center justify-center">
                    {item.message.mediaError ? <span className="rounded bg-black/60 px-3 py-1.5 text-xs text-white">下载失败</span> : <Loader2 size={28} className="animate-spin text-white" />}
                  </div>
                </div>
              )}
              {media.caption && (
                <div className="pointer-events-none absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 to-transparent px-4 pb-8 pt-10 text-center text-[15px] text-white">{media.caption}</div>
              )}
            </div>
          )}
          {/* tap zones */}
          <button
            type="button"
            className="absolute inset-y-0 left-0 z-20 w-[28%]"
            aria-label="上一个"
            onClick={(e) => {
              e.stopPropagation()
              prev()
            }}
          />
        </div>

        {/* footer reply */}
        <div className="relative z-30 shrink-0 px-3 pb-3 pt-2">
          {!isOwn ? (
            <div className="flex items-center gap-2">
              <input
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                onFocus={() => setPaused(true)}
                onBlur={() => setPaused(false)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void sendReply()
                  e.stopPropagation()
                }}
                placeholder={`回复 ${senderName}…`}
                className="h-10 min-w-0 flex-1 rounded-full border border-white/25 bg-white/10 px-4 text-sm text-white placeholder:text-white/55"
              />
              <button
                type="button"
                onClick={() => void sendReply()}
                disabled={!reply.trim() || sendingReply}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white disabled:opacity-45"
                title="发送回复"
              >
                {sendingReply ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />}
              </button>
            </div>
          ) : (
            <div className="pb-1 text-center text-[11.5px] text-white/50">点击右侧区域查看下一条 · 共 {group.items.length} 条</div>
          )}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Status composer
// ---------------------------------------------------------------------------

export function StatusComposer({ initialFile }: { initialFile?: File | null }) {
  const setModal = useUi((s) => s.setModal)
  const refreshStatuses = useUi((s) => s.refreshStatuses)
  const toast = useUi((s) => s.toast)
  const [tab, setTab] = useState<'text' | 'image' | 'video'>(initialFile ? (initialFile.type.startsWith('video/') ? 'video' : 'image') : 'text')
  const [text, setText] = useState('')
  const [bg, setBg] = useState(STATUS_BG[0])
  const [font, setFont] = useState(1)
  const [file, setFile] = useState<File | null>(initialFile || null)
  const [fileUrl, setFileUrl] = useState<string | null>(initialFile ? URL.createObjectURL(initialFile) : null)
  const [caption, setCaption] = useState('')
  const [posting, setPosting] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    return () => {
      if (fileUrl) URL.revokeObjectURL(fileUrl)
    }
  }, [fileUrl])

  const pickFile = (f: File | undefined) => {
    if (!f) return
    if (fileUrl) URL.revokeObjectURL(fileUrl)
    setFile(f)
    setFileUrl(URL.createObjectURL(f))
    setTab(f.type.startsWith('video/') ? 'video' : 'image')
  }

  const post = async () => {
    if (posting) return
    if (tab === 'text') {
      if (!text.trim()) {
        toast('请输入状态文字', 'error')
        return
      }
      setPosting(true)
      try {
        await wa.postTextStatus(text.trim(), { backgroundColor: bg, font })
        await refreshStatuses()
        setModal(null)
        toast('状态已发布', 'success')
      } catch (err: any) {
        toast(err?.message || '发布失败', 'error')
      } finally {
        setPosting(false)
      }
    } else {
      if (!file) {
        fileRef.current?.click()
        return
      }
      setPosting(true)
      try {
        await wa.postMediaStatus(file, tab, { caption: caption.trim() || undefined })
        await refreshStatuses()
        setModal(null)
        toast('状态已发布', 'success')
      } catch (err: any) {
        toast(err?.message || '发布失败', 'error')
      } finally {
        setPosting(false)
      }
    }
  }

  return (
    <Modal
      title="发布状态"
      onClose={() => setModal(null)}
      width="max-w-lg"
      footer={
        <div className="flex items-center justify-between">
          <div className="text-[12px] text-[var(--text-secondary)]">状态将在 24 小时后自动过期</div>
          <button
            type="button"
            onClick={() => void post()}
            disabled={posting}
            className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-white disabled:opacity-60"
          >
            {posting ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} 发布
          </button>
        </div>
      }
    >
      <div className="p-5">
        <div className="mb-4 flex gap-2">
          {(
            [
              ['text', '文字', Type],
              ['image', '图片', ImageIcon],
              ['video', '视频', Video],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm',
                tab === key ? 'bg-[var(--accent)] text-white' : 'bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
              )}
            >
              <Icon size={15} /> {label}
            </button>
          ))}
        </div>

        {tab === 'text' ? (
          <>
            <div className="mb-3 flex min-h-[160px] items-center justify-center rounded-xl p-4" style={{ background: `linear-gradient(160deg, ${bg}, ${bg}cc)` }}>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="输入状态内容…"
                rows={3}
                className="w-full resize-none bg-transparent text-center text-[19px] font-medium leading-relaxed text-white placeholder:text-white/60"
              />
            </div>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="text-[12px] text-[var(--text-secondary)]">背景</span>
              {STATUS_BG.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setBg(c)}
                  className={cn('h-7 w-7 rounded-full border-2', bg === c ? 'border-[var(--text-primary)]' : 'border-transparent')}
                  style={{ background: c }}
                  aria-label={`背景 ${c}`}
                />
              ))}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-[var(--text-secondary)]">字体</span>
              {[1, 2, 3].map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFont(f)}
                  className={cn('rounded-full px-3 py-1 text-sm', font === f ? 'bg-[var(--accent-soft)] text-[var(--accent-2)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')}
                  style={{ fontFamily: f === 1 ? 'sans-serif' : f === 2 ? 'serif' : 'monospace' }}
                >
                  {f === 1 ? '黑体' : f === 2 ? '衬线' : '等宽'}
                </button>
              ))}
            </div>
          </>
        ) : (
          <div>
            <input
              ref={fileRef}
              type="file"
              accept={tab === 'image' ? 'image/*' : 'video/*'}
              className="hidden"
              onChange={(e) => {
                pickFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            {file && fileUrl ? (
              <div className="mb-3 flex flex-col items-center gap-3">
                {tab === 'image' ? (
                  <img src={fileUrl} alt="" className="max-h-[320px] w-full rounded-xl object-contain bg-black/30" />
                ) : (
                  <video src={fileUrl} controls className="max-h-[320px] w-full rounded-xl bg-black/30" />
                )}
                <button type="button" onClick={() => fileRef.current?.click()} className="text-[13px] text-[var(--accent-2)] hover:underline">
                  更换文件
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="mb-3 flex h-[180px] w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[var(--border-strong)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                {tab === 'image' ? <ImageIcon size={30} /> : <Video size={30} />}
                <span className="text-sm">点击选择{tab === 'image' ? '图片' : '视频'}</span>
              </button>
            )}
            <input
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="添加说明文字…"
              className="w-full rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>
        )}
      </div>
    </Modal>
  )
}
