import React, { useMemo, useState } from 'react'
import { Search, Check, Loader2, Users } from 'lucide-react'
import { useUi } from '../../state/store'
import { contactDisplayName } from '../../protocol/db'
import { wa } from '../../protocol/client'
import { formatPhone } from '../../protocol/normalize'
import { Avatar, Modal, cleanPhone, cn } from '../common'

export function NewGroupModal() {
  const contacts = useUi((s) => s.contacts)
  const selectChat = useUi((s) => s.selectChat)
  const toast = useUi((s) => s.toast)
  const [subject, setSubject] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Map<string, string>>(new Map())
  const [creating, setCreating] = useState(false)

  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    const qd = cleanPhone(query)
    return contacts
      .filter((c) => c.jid.endsWith('@s.whatsapp.net') && c.phone)
      .filter((c) => {
        if (!q) return true
        const name = contactDisplayName(c).toLowerCase()
        return name.includes(q) || (c.phone || '').includes(qd)
      })
      .sort((a, b) => contactDisplayName(a).localeCompare(contactDisplayName(b)))
      .slice(0, 200)
  }, [contacts, query])

  const toggle = (jid: string, name: string) => {
    setSelected((prev) => {
      const next = new Map(prev)
      if (next.has(jid)) next.delete(jid)
      else next.set(jid, name)
      return next
    })
  }

  const create = async () => {
    if (!subject.trim()) {
      toast('请输入群组名称', 'error')
      return
    }
    if (!selected.size) {
      toast('请至少选择一位成员', 'error')
      return
    }
    setCreating(true)
    try {
      const g = await wa.createGroup(subject.trim(), [...selected.keys()])
      const jid = g?.jid
      useUi.getState().setModal(null)
      if (jid) await selectChat(jid)
      toast('群组创建成功', 'success')
    } catch (err: any) {
      toast(err?.message || '创建群组失败', 'error')
    } finally {
      setCreating(false)
    }
  }

  return (
    <Modal
      title="新建群组"
      onClose={() => useUi.getState().setModal(null)}
      width="max-w-lg"
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[var(--text-secondary)]">已选 {selected.size} 人</span>
          <div className="flex gap-2">
            <button type="button" onClick={() => useUi.getState().setModal(null)} className="rounded-full px-4 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
              取消
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => void create()}
              className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-white disabled:opacity-60"
            >
              {creating ? <Loader2 size={15} className="animate-spin" /> : <Users size={15} />} 创建群组
            </button>
          </div>
        </div>
      }
    >
      <div className="p-4">
        <input
          autoFocus
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder="群组名称"
          className="mb-3 h-10 w-full rounded-lg bg-[var(--bg-input)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />
        {selected.size > 0 && (
          <div className="mb-3 flex flex-wrap gap-1.5">
            {[...selected.entries()].map(([jid, name]) => (
              <button
                key={jid}
                type="button"
                onClick={() => toggle(jid, name)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[12px] text-[var(--accent-2)]"
                title="点击移除"
              >
                {name}
                <span className="text-[14px] leading-none">×</span>
              </button>
            ))}
          </div>
        )}
        <div className="relative mb-2">
          <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索并选择成员"
            className="h-9 w-full rounded-lg bg-[var(--bg-input)] pl-10 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
        </div>
        {list.length === 0 ? (
          <div className="py-8 text-center text-sm text-[var(--text-secondary)]">暂无可选联系人</div>
        ) : (
          <ul className="max-h-[40vh] space-y-0.5 overflow-y-auto scroll-thin">
            {list.map((c) => {
              const name = contactDisplayName(c)
              const checked = selected.has(c.jid)
              return (
                <li key={c.jid}>
                  <button type="button" onClick={() => toggle(c.jid, name)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-[var(--bg-hover)]">
                    <span
                      className={cn(
                        'flex h-5 w-5 shrink-0 items-center justify-center rounded border',
                        checked ? 'border-[var(--accent-2)] bg-[var(--accent-2)] text-[#111b21]' : 'border-[var(--border-strong)]',
                      )}
                    >
                      {checked && <Check size={13} strokeWidth={3} />}
                    </span>
                    <Avatar jid={c.jid} name={name} url={c.avatar} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px]">{name}</span>
                      <span className="block truncate text-[12px] text-[var(--text-secondary)]">{c.phone ? formatPhone(c.phone) : ''}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </Modal>
  )
}
