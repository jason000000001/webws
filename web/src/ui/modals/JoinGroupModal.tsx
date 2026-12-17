import React, { useState } from 'react'
import { Loader2, Users, Link2 } from 'lucide-react'
import { useUi } from '../../state/store'
import { wa } from '../../protocol/client'
import type { GroupDTO } from '../../protocol/types'
import { Avatar, Modal } from '../common'

export function JoinGroupModal() {
  const selectChat = useUi((s) => s.selectChat)
  const toast = useUi((s) => s.toast)
  const [input, setInput] = useState('')
  const [info, setInfo] = useState<GroupDTO | null>(null)
  const [loading, setLoading] = useState(false)
  const [joining, setJoining] = useState(false)

  const lookup = async () => {
    if (!input.trim()) return
    setLoading(true)
    setInfo(null)
    try {
      const res = await wa.getGroupInviteInfo(input)
      if (!res) {
        toast('邀请链接无效或已过期', 'error')
        return
      }
      setInfo(res)
    } catch (err: any) {
      toast(err?.message || '查询群组失败', 'error')
    } finally {
      setLoading(false)
    }
  }

  const join = async () => {
    if (!input.trim()) return
    setJoining(true)
    try {
      const jid = await wa.joinGroup(input)
      toast('已加入群组', 'success')
      useUi.getState().setModal(null)
      if (jid) await selectChat(jid)
    } catch (err: any) {
      toast(err?.message || '加入群组失败', 'error')
    } finally {
      setJoining(false)
    }
  }

  return (
    <Modal title="加入群组" onClose={() => useUi.getState().setModal(null)} width="max-w-md">
      <div className="space-y-4 p-4">
        <p className="text-sm text-[var(--text-secondary)]">输入群组邀请链接或邀请码，例如 https://chat.whatsapp.com/XXXXXXXX</p>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Link2 size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input
              autoFocus
              value={input}
              onChange={(e) => {
                setInput(e.target.value)
                setInfo(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void (info ? join() : lookup())
              }}
              placeholder="粘贴邀请链接或输入邀请码"
              className="h-10 w-full rounded-lg bg-[var(--bg-input)] pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>
          <button
            type="button"
            disabled={loading || !input.trim()}
            onClick={() => void lookup()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-4 text-sm text-[var(--accent-2)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            {loading && <Loader2 size={14} className="animate-spin" />} 查询
          </button>
        </div>
        {info && (
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-panel)] p-4">
            <div className="flex items-center gap-3">
              <Avatar name={info.subject} size={52} group />
              <div className="min-w-0">
                <div className="truncate text-[16px] font-medium">{info.subject || '群组'}</div>
                <div className="text-[12px] text-[var(--text-secondary)]">{info.participants.length ? `${info.participants.length} 位成员` : 'WhatsApp 群组'}</div>
              </div>
            </div>
            {info.description && <div className="mt-3 whitespace-pre-wrap break-words text-sm text-[var(--text-secondary)]">{info.description}</div>}
            <button
              type="button"
              disabled={joining}
              onClick={() => void join()}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-medium text-white hover:brightness-110 disabled:opacity-60"
            >
              {joining ? <Loader2 size={16} className="animate-spin" /> : <Users size={16} />} 加入群组
            </button>
          </div>
        )}
      </div>
    </Modal>
  )
}
