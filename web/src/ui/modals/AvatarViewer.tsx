import { useEffect, useState } from 'react'
import { Download, Loader2, RefreshCw, X } from 'lucide-react'
import { useUi } from '../../state/store'
import { wa } from '../../protocol/client'
import { formatPhone } from '../../protocol/normalize'

/** Full-screen profile picture viewer (opened from the contact / group info panel). */
export function AvatarViewer() {
  const modal = useUi((s) => s.modal)
  const setModal = useUi((s) => s.setModal)
  const [full, setFull] = useState<string | null | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const info = modal?.type === 'avatar' ? modal : null

  const load = async (refresh = false) => {
    if (!info) return
    setLoading(true)
    setFailed(false)
    try {
      const url = await wa.getFullAvatar(info.jid, info.url)
      setFull(url ?? null)
      if (refresh) void wa.refreshAvatar(info.jid, true)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!info) return
    setFull(undefined)
    void load()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModal(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info?.jid])

  if (!info) return null
  const close = () => setModal(null)
  const url = full ?? undefined

  const download = () => {
    if (!url) return
    const a = document.createElement('a')
    a.href = url
    a.download = `${info.name || 'avatar'}.jpg`
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  return (
    <div className="fixed inset-0 z-[95] flex flex-col bg-black/95 text-white" role="dialog" aria-label="查看头像">
      <div className="flex shrink-0 items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-medium">{info.name}</div>
          {info.phone && <div className="text-[11.5px] text-white/60">{formatPhone(info.phone)}</div>}
        </div>
        <button type="button" className="rounded-full p-2 hover:bg-white/10" title="刷新头像" onClick={() => void load(true)}>
          <RefreshCw size={18} />
        </button>
        <button type="button" className="rounded-full p-2 hover:bg-white/10 disabled:opacity-40" title="下载" disabled={!url} onClick={download}>
          <Download size={20} />
        </button>
        <button type="button" className="rounded-full p-2 hover:bg-white/10" title="关闭" onClick={close}>
          <X size={22} />
        </button>
      </div>

      <div
        className="relative flex min-h-0 flex-1 items-center justify-center px-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) close()
        }}
      >
        {loading && !url ? (
          <div className="flex flex-col items-center gap-3 text-white/70">
            <Loader2 size={30} className="animate-spin" />
            <div className="text-sm">正在加载头像…</div>
          </div>
        ) : url ? (
          <img src={url} alt={info.name} className="max-h-full max-w-full rounded-xl object-contain shadow-2xl" draggable={false} />
        ) : (
          <div className="flex flex-col items-center gap-3 text-white/70">
            <div className="text-sm">{failed ? '头像加载失败' : '对方未设置头像'}</div>
            {failed && (
              <button type="button" onClick={() => void load()} className="rounded-full bg-white/15 px-4 py-1.5 text-sm hover:bg-white/25">
                重试
              </button>
            )}
          </div>
        )}
      </div>

      <div className="shrink-0 px-6 py-4 text-center text-[12.5px] text-white/60">点击空白处或按 Esc 关闭</div>
    </div>
  )
}
