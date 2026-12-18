import React, { useEffect, useMemo, useState } from 'react'
import { CheckCheck, Loader2, Users } from 'lucide-react'
import { useUi } from '../../state/store'
import { db } from '../../protocol/db'
import { wa } from '../../protocol/client'
import { formatPhone, jidNormalize, jidUser, previewText } from '../../protocol/normalize'
import { Avatar, Modal, cn } from '../common'

interface ReadRow {
  key: string
  jid: string
  name: string
  phone?: string
  admin?: 'admin' | 'superadmin' | null
  deliveredAt: number
  readAt: number
  avatar?: string | null
}

function timeShort(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const hm = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (sameDay) return hm
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}

/** Group message read-receipt list: who has read / received the message (WhatsApp-like message info). */
export function ReadListModal({ chatJid, msgId }: { chatJid: string; msgId: string }) {
  const setModal = useUi((s) => s.setModal)
  const storeMsg = useUi((s) => s.messages.find((m) => m.msgId === msgId && m.chatJid === chatJid))
  const storeGroup = useUi((s) => s.groups[chatJid])
  const me = useUi((s) => s.me)
  const [fallbackMsg, setFallbackMsg] = useState<any>(null)
  const [liveGroup, setLiveGroup] = useState<any>(null)
  const [loadingGroup, setLoadingGroup] = useState(false)
  const [sectionTab, setSectionTab] = useState<'read' | 'delivered' | 'unread'>('read')

  useEffect(() => {
    if (storeMsg) return
    let cancelled = false
    void db
      .findMessage(chatJid, msgId)
      .then((m) => {
        if (!cancelled) setFallbackMsg(m || null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [chatJid, msgId, storeMsg])

  useEffect(() => {
    if (storeGroup) return
    const existing = db.getGroup(chatJid)
    if (existing) {
      setLiveGroup(existing)
      return
    }
    let cancelled = false
    setLoadingGroup(true)
    void wa
      .refreshGroup(chatJid)
      .then((g) => {
        if (!cancelled && g) setLiveGroup(g)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingGroup(false)
      })
    return () => {
      cancelled = true
    }
  }, [chatJid, storeGroup])

  const msg = storeMsg || fallbackMsg
  const group = liveGroup || storeGroup || db.getGroup(chatJid)

  const rows = useMemo<ReadRow[]>(() => {
    if (!msg) return []
    const receipts: Record<string, any> = msg.receipts && typeof msg.receipts === 'object' ? msg.receipts : {}
    const usedReceiptKeys = new Set<string>()
    const myJids = new Set(
      [jidNormalize(me?.jid || ''), jidNormalize(me?.lid || '')].filter(Boolean) as string[],
    )
    const out: ReadRow[] = []
    const seen = new Set<string>()

    const matchReceiptsForKeys = (keys: Set<string>) => {
      let deliveredAt = 0
      let readAt = 0
      for (const [rk, rv] of Object.entries(receipts)) {
        const k = jidNormalize(rk)
        if (!k || !keys.has(k)) continue
        usedReceiptKeys.add(rk)
        deliveredAt = Math.max(deliveredAt, Number(rv?.delivered) || 0)
        readAt = Math.max(readAt, Number(rv?.read) || 0, Number(rv?.played) || 0)
      }
      return { deliveredAt, readAt }
    }

    const addRow = (p: any, requireParticipant = true) => {
      const keys = new Set<string>()
      const addKey = (v?: string) => {
        const n = jidNormalize(v || '')
        if (n) keys.add(n)
      }
      const phoneRaw = p?.phone ? String(p.phone).replace(/\D/g, '') : ''
      if (p?.jid) addKey(p.jid)
      if (p?.lid) addKey(p.lid)
      if (phoneRaw) keys.add(`${phoneRaw}@s.whatsapp.net`)
      let c: any = null
      for (const cand of [p?.jid, p?.lid, phoneRaw ? `${phoneRaw}@s.whatsapp.net` : ''].filter(Boolean) as string[]) {
        const found = db.getContact(cand) || db.findContactByLidOrPhone(cand)
        if (found) {
          c = found
          break
        }
      }
      if (c) {
        addKey(c.jid)
        addKey(c.lid)
        if (c.phone) keys.add(`${String(c.phone).replace(/\D/g, '')}@s.whatsapp.net`)
      }
      const isSelf = [...keys].some((k) => myJids.has(k))
      const { deliveredAt, readAt } = matchReceiptsForKeys(keys)
      if (isSelf) return
      if (requireParticipant && !keys.size) return
      const phone =
        String(
          p?.phone ||
            c?.phone ||
            (jidNormalize(p?.jid || '').endsWith('@s.whatsapp.net') ? jidUser(p.jid) : '') ||
            (c?.jid && String(c.jid).endsWith('@s.whatsapp.net') ? jidUser(c.jid) : '') ||
            '',
        ).replace(/\D/g, '') || undefined
      const dedupeKey = phone
        ? `p:${phone}`
        : p?.lid
          ? `l:${jidNormalize(p.lid)}`
          : `j:${jidNormalize(p?.jid || '')}`
      if (seen.has(dedupeKey)) return
      seen.add(dedupeKey)
      const nameCandidates = [
        c?.name,
        c?.username,
        c?.verifiedName,
        p?.name,
        p?.notify && p.notify !== '~' ? p.notify : '',
        c?.notify && c.notify !== '~' ? c.notify : '',
      ]
      const rawName = nameCandidates.find((x: any) => x && String(x).trim()) as string | undefined
      const name =
        rawName ||
        (phone ? formatPhone(phone) : formatPhone(jidUser(p?.jid || p?.lid || c?.jid || '')) || '未知成员')
      const jid = c?.jid || p?.jid || (phone ? `${phone}@s.whatsapp.net` : '') || p?.lid || ''
      out.push({
        key: dedupeKey,
        jid,
        name,
        phone,
        admin: p?.admin || null,
        deliveredAt,
        readAt,
        avatar: c?.avatar,
      })
    }

    for (const p of group?.participants || []) addRow(p)

    // Receipts from members who may have left the group / aren't in the current participant list.
    for (const [rk, rv] of Object.entries(receipts)) {
      if (usedReceiptKeys.has(rk)) continue
      const k = jidNormalize(rk)
      if (!k || myJids.has(k)) continue
      const c: any = db.getContact(k) || db.findContactByLidOrPhone(k)
      const phone =
        String(c?.phone || (k.endsWith('@s.whatsapp.net') ? jidUser(k) : '')).replace(/\D/g, '') || undefined
      const dedupeKey = phone ? `p:${phone}` : `l:${c?.lid ? jidNormalize(c.lid) : k}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      const rawName = [
        c?.name,
        c?.notify && c.notify !== '~' ? c.notify : '',
        c?.username,
        c?.verifiedName,
      ].find((x: any) => x && String(x).trim()) as string | undefined
      const name = rawName || (phone ? formatPhone(phone) : formatPhone(jidUser(k)) || '未知成员')
      out.push({
        key: dedupeKey,
        jid: c?.jid || (phone ? `${phone}@s.whatsapp.net` : k),
        name,
        phone,
        deliveredAt: Number(rv?.delivered) || 0,
        readAt: Math.max(Number(rv?.read) || 0, Number(rv?.played) || 0),
        avatar: c?.avatar,
      })
    }
    return out
  }, [msg, group, me?.jid, me?.lid])

  const readers = useMemo(
    () => rows.filter((r) => r.readAt > 0).sort((a, b) => b.readAt - a.readAt || a.name.localeCompare(b.name)),
    [rows],
  )
  const deliveredOnly = useMemo(
    () =>
      rows
        .filter((r) => !r.readAt && r.deliveredAt > 0)
        .sort((a, b) => b.deliveredAt - a.deliveredAt || a.name.localeCompare(b.name)),
    [rows],
  )
  const unreadRest = useMemo(
    () =>
      rows
        .filter((r) => !r.readAt && !r.deliveredAt)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [rows],
  )
  const preview = msg ? previewText(msg.content) || msg.text || '[消息]' : ''

  const renderRow = (r: ReadRow, kind: 'read' | 'delivered' | 'unread') => (
    <li key={r.key} className="flex items-center gap-3 rounded-xl px-2 py-2 transition hover:bg-[var(--bg-hover)]">
      <Avatar jid={r.jid} name={r.name} url={r.avatar || undefined} size={38} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">{r.name}</span>
          {r.admin === 'superadmin' && (
            <span className="shrink-0 rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-2)]">群主</span>
          )}
          {r.admin === 'admin' && (
            <span className="shrink-0 rounded-md bg-[var(--bg-input)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">管理员</span>
          )}
        </div>
        <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
          {r.phone ? formatPhone(r.phone) : r.jid && !r.jid.endsWith('@lid') ? jidUser(r.jid) : r.jid}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 text-[11.5px]">
        {kind === 'read' ? (
          <>
            <CheckCheck size={15} className="text-[var(--blue-tick)]" />
            <span className="tabular-nums text-[var(--text-secondary)]">{timeShort(r.readAt)}</span>
          </>
        ) : kind === 'delivered' ? (
          <>
            <CheckCheck size={15} className="text-[var(--text-muted)]" />
            <span className="tabular-nums text-[var(--text-muted)]">{timeShort(r.deliveredAt)}</span>
          </>
        ) : (
          <span className="text-[var(--text-muted)]">未读</span>
        )}
      </div>
    </li>
  )

  const renderSection = (title: string, items: ReadRow[], kind: 'read' | 'delivered' | 'unread', emptyText?: string) => (
    <section>
      <div className="mb-1 flex items-center gap-2 px-1 text-[12px] font-medium text-[var(--text-secondary)]">
        <span>{title}</span>
        <span className="rounded-full bg-[var(--bg-input)] px-1.5 py-0.5 text-[10.5px] tabular-nums text-[var(--text-muted)]">
          {items.length}
        </span>
      </div>
      {items.length === 0 ? (
        emptyText ? <div className="px-2 py-3 text-center text-[12px] text-[var(--text-muted)]">{emptyText}</div> : null
      ) : (
        <ul className="space-y-0.5">{items.map((r) => renderRow(r, kind))}</ul>
      )}
    </section>
  )

  return (
    <Modal title="消息已读与送达" onClose={() => setModal(null)} width="max-w-[500px]">
      <div className="space-y-4 p-4">
        <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/45 px-3.5 py-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">消息内容</div>
          <div className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[var(--text-primary)]">
            {msg ? preview : '正在加载消息…'}
          </div>
          {msg && (
            <div className="mt-1 text-[11px] text-[var(--text-muted)]">
              你发送 · {timeShort(msg.ts)}
            </div>
          )}
        </div>

        <div className="grid grid-cols-4 gap-2">
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 px-1.5 py-2.5 text-center">
            <div className="text-[19px] font-semibold leading-none text-[#10b981]">{readers.length}</div>
            <div className="mt-1 text-[11px] text-[var(--text-secondary)]">已读</div>
          </div>
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 px-1.5 py-2.5 text-center">
            <div className="text-[19px] font-semibold leading-none text-[#8696a0]">{deliveredOnly.length}</div>
            <div className="mt-1 text-[11px] text-[var(--text-secondary)]">已送达</div>
          </div>
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 px-1.5 py-2.5 text-center">
            <div className="text-[19px] font-semibold leading-none text-[var(--text-primary)]">{unreadRest.length}</div>
            <div className="mt-1 text-[11px] text-[var(--text-secondary)]">未读</div>
          </div>
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 px-1.5 py-2.5 text-center">
            <div className="flex items-center justify-center gap-1 text-[19px] font-semibold leading-none text-[var(--text-primary)]">
              {loadingGroup && !group?.participants?.length ? <Loader2 size={16} className="animate-spin" /> : rows.length}
            </div>
            <div className="mt-1 text-[11px] text-[var(--text-secondary)]">群成员</div>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-xl bg-[var(--bg-input)]/45 p-1">
          {(
            [
              { key: 'read', label: `已读 (${readers.length})` },
              { key: 'delivered', label: `已送达 (${deliveredOnly.length})` },
              { key: 'unread', label: `未读 (${unreadRest.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setSectionTab(t.key)}
              className={cn(
                'flex-1 rounded-lg px-2 py-1.5 text-[12.5px] font-medium transition',
                sectionTab === t.key
                  ? 'bg-[var(--bg-panel)] text-[var(--accent-2)] shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="scroll-thin max-h-[340px] min-h-[100px] overflow-y-auto pr-0.5">
          {!msg ? (
            <div className="flex items-center justify-center py-8 text-[12.5px] text-[var(--text-secondary)]">
              <Loader2 size={16} className="mr-2 animate-spin" /> 正在加载消息…
            </div>
          ) : sectionTab === 'read' ? (
            renderSection('已读成员', readers, 'read', '还没有人已读这条消息')
          ) : sectionTab === 'delivered' ? (
            renderSection('已送达未读成员', deliveredOnly, 'delivered', '暂无人已送达（或已送达的成员均已读）')
          ) : (
            renderSection('未读且未送达成员', unreadRest, 'unread', '没有未读成员')
          )}
        </div>

        {msg && (
          <div className="text-center text-[11px] text-[var(--text-muted)]">
            共 {rows.length} 位群成员可见此消息 · 已读 {readers.length} · 已送达未读 {deliveredOnly.length} · 未读 {unreadRest.length}
          </div>
        )}

        {!group && !loadingGroup && (
          <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
            <Users size={13} /> 群成员信息暂未同步，仅显示已产生回执的成员
          </div>
        )}
      </div>
    </Modal>
  )
}
