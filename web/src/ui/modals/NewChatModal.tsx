import React, { useMemo, useState } from 'react'
import { Search, Loader2, MessageCircle } from 'lucide-react'
import { useUi } from '../../state/store'
import { db, contactDisplayName } from '../../protocol/db'
import { wa } from '../../protocol/client'
import { formatPhone } from '../../protocol/normalize'
import { Avatar, Modal, cleanPhone, cn, isPhoneNumberLike } from '../common'

export function NewChatModal() {
  const contacts = useUi((s) => s.contacts)
  const openChatByJid = useUi((s) => s.openChatByJid)
  const toast = useUi((s) => s.toast)
  const [query, setQuery] = useState('')
  const [checking, setChecking] = useState(false)

  const q = query.trim()
  const qLower = q.toLowerCase()
  const list = useMemo(() => {
    return contacts
      .filter((c) => c.jid.endsWith('@s.whatsapp.net') || !!c.phone)
      .filter((c) => {
        if (!qLower) return true
        const name = contactDisplayName(c).toLowerCase()
        const phone = c.phone || ''
        return name.includes(qLower) || phone.includes(cleanPhone(q)) || (phone && formatPhone(phone).includes(q))
      })
      .sort((a, b) => contactDisplayName(a).localeCompare(contactDisplayName(b)))
      .slice(0, 200)
  }, [contacts, qLower, q])

  const phoneCandidate = isPhoneNumberLike(q)
  const digits = cleanPhone(q)

  const startWithPhone = async (raw: string) => {
    const d = cleanPhone(raw)
    if (d.length < 6) {
      toast('请输入包含国家区号的手机号，例如 8613800138000', 'error')
      return
    }
    setChecking(true)
    try {
      const res = await wa.checkNumber(d)
      if (!res?.exists) {
        toast(`号码 +${d} 未注册 WhatsApp`, 'error')
        return
      }
      await db.upsertContact({ jid: res.jid, phone: d })
      await openChatByJid(res.jid)
    } catch (err: any) {
      toast(err?.message || '检查号码失败', 'error')
    } finally {
      setChecking(false)
    }
  }

  return (
    <Modal title="新建聊天" onClose={() => useUi.getState().setModal(null)} width="max-w-md">
      <div className="p-4">
        <div className="relative mb-1">
          <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && phoneCandidate && !checking) void startWithPhone(q)
            }}
            placeholder="搜索联系人姓名或输入手机号"
            className="h-10 w-full rounded-lg bg-[var(--bg-input)] pl-10 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
        </div>

        {phoneCandidate && (
          <button
            type="button"
            disabled={checking}
            onClick={() => void startWithPhone(q)}
            className="mb-2 flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-[var(--bg-hover)] disabled:opacity-60"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-2)]">
              {checking ? <Loader2 size={18} className="animate-spin" /> : <MessageCircle size={18} />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px]">发送消息到 +{digits}</span>
              <span className="block text-[12px] text-[var(--text-secondary)]">检查该号码是否已注册 WhatsApp</span>
            </span>
          </button>
        )}

        <div className="mb-2 mt-3 text-[12px] text-[var(--text-secondary)]">联系人</div>
        {list.length === 0 ? (
          <div className="py-8 text-center text-sm text-[var(--text-secondary)]">
            {q ? '没有找到匹配的联系人' : '暂无联系人，可在上方直接输入手机号开始聊天'}
          </div>
        ) : (
          <ul className="space-y-0.5">
            {list.map((c) => (
              <li key={c.jid}>
                <button
                  type="button"
                  onClick={() => void openChatByJid(c.jid)}
                  className={cn('flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-[var(--bg-hover)]')}
                >
                  <Avatar jid={c.jid} name={contactDisplayName(c)} url={c.avatar} size={40} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px]">{contactDisplayName(c)}</span>
                    <span className="block truncate text-[12px] text-[var(--text-secondary)]">
                      {c.status || (c.phone ? formatPhone(c.phone) : '')}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}
