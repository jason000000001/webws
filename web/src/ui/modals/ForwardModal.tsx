import React, { useEffect, useMemo, useState } from 'react'
import { Search, Check, Loader2, Forward } from 'lucide-react'
import { useUi } from '../../state/store'
import { db, chatDisplayName } from '../../protocol/db'
import { wa } from '../../protocol/client'
import { jidIsGroup, jidUser, jidPlaceholderLabel } from '../../protocol/normalize'
import { Avatar, Modal, cleanPhone, cn } from '../common'

export function ForwardModal() {
  const messages = useUi((s) => s.forwardMessages)
  const setForwardMessages = useUi((s) => s.setForwardMessages)
  const chats = useUi((s) => s.chats)
  const contacts = useUi((s) => s.contacts)
  const toast = useUi((s) => s.toast)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [sending, setSending] = useState(false)

  const first = messages && messages.length ? messages[0] : null
  const currentChatJid = first?.chatJid

  // reset selection & search whenever the modal opens with a new batch
  useEffect(() => {
    if (messages && messages.length) {
      setSelected(new Set())
      setQuery('')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages])

  const list = useMemo(() => {
    if (!first) return []
    const q = query.trim().toLowerCase()
    const qd = cleanPhone(query)
    const items: Array<{ jid: string; name: string; avatar?: string | null; sub?: string; group: boolean }> = []
    const seen = new Set<string>()
    for (const c of chats) {
      if (c.type === 'status' || c.jid === currentChatJid) continue
      seen.add(c.jid)
      items.push({ jid: c.jid, name: chatDisplayName(c), avatar: c.avatar, group: jidIsGroup(c.jid), sub: c.lastMsgText })
    }
    for (const c of contacts) {
      if (!c.jid.endsWith('@s.whatsapp.net') || seen.has(c.jid) || c.jid === currentChatJid) continue
      items.push({ jid: c.jid, name: c.name || c.notify || jidPlaceholderLabel(c.jid), avatar: c.avatar, group: false })
    }
    return items
      .filter((it) => {
        if (!q) return true
        return it.name.toLowerCase().includes(q) || (qd.length >= 3 && it.jid.includes(qd))
      })
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 150)
  }, [chats, contacts, query, first, currentChatJid])

  if (!messages || !messages.length || !first) return null

  const toggle = (jid: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(jid)) next.delete(jid)
      else next.add(jid)
      return next
    })
  }

  const forward = async () => {
    if (!selected.size || sending) return
    const forwardable = messages.filter((m) => !!m.raw?.message && m.content.type !== 'system' && m.content.type !== 'call')
    if (!forwardable.length) {
      toast('所选消息无法转发', 'info')
      return
    }
    setSending(true)
    const targets = [...selected]
    let done = 0
    try {
      for (const m of forwardable) {
        await wa.forwardMessages(m, targets)
        done++
      }
      toast(`已转发 ${forwardable.length} 条消息到 ${targets.length} 个聊天`, 'success')
      setForwardMessages(null)
    } catch (err: any) {
      toast(err?.message || '转发失败', 'error')
      if (done > 0) setForwardMessages(null)
    } finally {
      setSending(false)
    }
  }

  const previewText = first.text || first.content.media?.fileName || first.content.media?.caption || `[${first.content.type}]`

  return (
    <Modal
      title={messages.length > 1 ? `转发 ${messages.length} 条消息` : '转发消息'}
      onClose={() => setForwardMessages(null)}
      width="max-w-md"
      footer={
        <div className="flex items-center justify-between">
          <span className="text-xs text-[var(--text-secondary)]">已选 {selected.size} 个聊天</span>
          <div className="flex gap-2">
            <button type="button" onClick={() => setForwardMessages(null)} className="rounded-full px-4 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
              取消
            </button>
            <button
              type="button"
              disabled={!selected.size || sending}
              onClick={() => void forward()}
              className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {sending ? <Loader2 size={15} className="animate-spin" /> : <Forward size={15} />} 转发
            </button>
          </div>
        </div>
      }
    >
      <div className="p-4">
        <div className="mb-3 rounded-lg bg-[var(--bg-panel)] px-3 py-2 text-sm text-[var(--text-secondary)]">
          {messages.length > 1 ? (
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[12px] font-medium text-[var(--accent-2)]">{messages.length} 条消息</span>
              <span className="line-clamp-1 min-w-0 flex-1 break-words">{previewText}</span>
            </div>
          ) : (
            <span className="line-clamp-2 break-words">{previewText}</span>
          )}
        </div>
        <div className="relative mb-2">
          <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索聊天或联系人"
            className="h-9 w-full rounded-lg bg-[var(--bg-input)] pl-10 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
        </div>
        <ul className="max-h-[45vh] space-y-0.5 overflow-y-auto scroll-thin">
          {list.map((it) => {
            const checked = selected.has(it.jid)
            return (
              <li key={it.jid}>
                <button type="button" onClick={() => toggle(it.jid)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-[var(--bg-hover)]">
                  <span
                    className={cn(
                      'flex h-5 w-5 shrink-0 items-center justify-center rounded border',
                      checked ? 'border-[var(--accent-2)] bg-[var(--accent-2)] text-[#111b21]' : 'border-[var(--border-strong)]',
                    )}
                  >
                    {checked && <Check size={13} strokeWidth={3} />}
                  </span>
                  <Avatar jid={it.jid} name={it.name} url={it.avatar} size={38} group={it.group} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px]">{it.name}</span>
                    {it.sub && <span className="block truncate text-[12px] text-[var(--text-secondary)]">{it.sub}</span>}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </Modal>
  )
}
