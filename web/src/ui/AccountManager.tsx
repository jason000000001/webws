import React, { useMemo, useRef, useState } from 'react'
import {
  Plus,
  MessageCircle,
  RefreshCw,
  LogOut,
  Trash2,
  MoreVertical,
  Wifi,
  WifiOff,
  QrCode,
  Loader2,
  ShieldCheck,
  Smartphone,
  Users,
  ChevronRight,
  AlertCircle,
  Search,
  X,
  Download,
  Upload,
  Contact,
  Megaphone,
  Pencil,
} from 'lucide-react'
import { useUi } from '../state/store'
import { accounts, type AccountView } from '../protocol/accounts'
import { formatPhone } from '../protocol/normalize'
import { Avatar, IconBtn, cn, formatFullTime } from './common'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { AppStatusBar } from './StatusBar'

function downloadTextFile(filename: string, text: string) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

export function accountStatusInfo(a: AccountView): { label: string; tone: 'ok' | 'warn' | 'info' | 'muted' | 'error'; dot: string } {
  if (a.loggedOut || a.status === 'logged_out') return { label: '已退出登录', tone: 'muted', dot: 'bg-[var(--text-muted)]' }
  switch (a.status) {
    case 'connected':
      return { label: a.syncing ? '已连接 · 同步中' : '已连接', tone: 'ok', dot: 'bg-[#10b981]' }
    case 'connecting':
      return { label: a.closeInfo ? '正在重新连接…' : '正在连接…', tone: 'warn', dot: 'bg-amber-400 animate-pulse' }
    case 'qr':
      return { label: '等待扫码', tone: 'info', dot: 'bg-sky-400 animate-pulse' }
    case 'pairing':
      return { label: '等待输入配对码', tone: 'info', dot: 'bg-sky-400 animate-pulse' }
    case 'loading':
      return { label: '正在启动…', tone: 'warn', dot: 'bg-amber-400 animate-pulse' }
    case 'error':
      return { label: a.error ? '连接异常' : '连接失败', tone: 'error', dot: 'bg-red-500' }
    default:
      return { label: '未连接', tone: 'muted', dot: 'bg-[var(--text-muted)]' }
  }
}

export const toneText: Record<string, string> = {
  ok: 'text-[#10b981]',
  warn: 'text-amber-500',
  info: 'text-sky-500',
  muted: 'text-[var(--text-secondary)]',
  error: 'text-[var(--danger)]',
}

/** Display title for an account/device: "昵称（备注）" when a remark is set. */
export function accountTitle(a: Pick<AccountView, 'name' | 'phone' | 'jid' | 'remark'>): string {
  const base = a.name || (a.phone ? formatPhone(a.phone) : a.jid || 'WhatsApp 账号')
  const remark = String(a.remark || '').trim()
  return remark ? `${base}（${remark}）` : base
}

/** Editable nickname part (without remark). */
export function accountNickname(a: Pick<AccountView, 'name' | 'phone' | 'jid'>): string {
  return a.name || (a.phone ? formatPhone(a.phone) : a.jid || '未设置昵称')
}

function useAccountActions() {
  const openAccountChats = useUi((s) => s.openAccountChats)
  const reconnectAccount = useUi((s) => s.reconnectAccount)
  const logoutAccount = useUi((s) => s.logoutAccount)
  const removeAccount = useUi((s) => s.removeAccount)
  const setModal = useUi((s) => s.setModal)
  const toast = useUi((s) => s.toast)
  const exportAccount = async (a: AccountView) => {
    try {
      const { filename, text } = await accounts.exportAccount(a.id)
      downloadTextFile(filename, text)
      toast(`已导出 ${filename}`, 'success')
    } catch (err: any) {
      toast(err?.message || '导出账号失败', 'error')
    }
  }
  const startReauth = (a: AccountView) => setModal({ type: 'addAccount', accountId: a.id })
  const enterChats = (a: AccountView) => {
    if (a.loggedOut || a.status === 'logged_out') startReauth(a)
    else void openAccountChats(a.id)
  }
  const confirmLogout = (a: AccountView) => {
    if (confirm(`退出账号「${accountTitle(a)}」？本地聊天记录将被清除，可稍后重新扫码登录。`)) void logoutAccount(a.id)
  }
  const confirmRemove = (a: AccountView) => {
    if (confirm(`删除账号「${accountTitle(a)}」？将解除设备关联并删除该账号的全部本地数据。`)) void removeAccount(a.id)
  }
  const editRemark = async (a: AccountView) => {
    const raw = prompt(`编辑账号备注（${accountNickname(a)}）`, a.remark || '')
    if (raw === null) return
    await accounts.setAccountRemark(a.id, raw)
    toast(raw.trim() ? '账号备注已更新' : '已清除账号备注', 'success')
  }
  const menuItems = (a: AccountView): MenuItem[] => {
    const items: MenuItem[] = []
    const loggedOut = a.loggedOut || a.status === 'logged_out'
    if (loggedOut) {
      items.push({ label: '重新扫码登录', icon: <QrCode size={16} />, onClick: () => startReauth(a) })
    } else {
      items.push({ label: '进入聊天', icon: <MessageCircle size={16} />, onClick: () => void openAccountChats(a.id) })
      items.push({ label: '重新连接', icon: <RefreshCw size={16} />, onClick: () => void reconnectAccount(a.id) })
    }
    items.push({ label: '编辑备注', icon: <Pencil size={16} />, onClick: () => void editRemark(a) })
    items.push({ label: '导出账号', icon: <Download size={16} />, onClick: () => void exportAccount(a) })
    items.push({ divider: true })
    items.push({ label: '退出登录', icon: <LogOut size={16} />, onClick: () => confirmLogout(a) })
    items.push({ label: '删除账号', icon: <Trash2 size={16} />, danger: true, onClick: () => confirmRemove(a) })
    return items
  }
  return { enterChats, startReauth, reconnectAccount, confirmLogout, confirmRemove, exportAccount, editRemark, menuItems }
}

/** Second column when the "账号" rail section is active: account list + add account */
export function AccountsListColumn() {
  const accountsList = useUi((s) => s.accounts)
  const selectedId = useUi((s) => s.selectedAccountId)
  const selectAccount = useUi((s) => s.selectAccount)
  const setModal = useUi((s) => s.setModal)
  const [query, setQuery] = useState('')
  const [menu, setMenu] = useState<{ x: number; y: number; account: AccountView } | null>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const toast = useUi((s) => s.toast)
  const refreshAccounts = useUi((s) => s.refreshAccounts)
  const { enterChats, menuItems, exportAccount } = useAccountActions()

  const onImportFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (!files.length) return
    let ok = 0
    let lastId: string | null = null
    for (const f of files) {
      try {
        const text = await f.text()
        const res = await accounts.importAccount(text)
        ok++
        lastId = res.accountId
        toast(`已导入账号${res.phone ? ' +' + res.phone : res.name ? ' ' + res.name : ''}，正在恢复登录…`, 'success')
      } catch (err: any) {
        toast(`${f.name}: ${err?.message || '导入失败'}`, 'error')
      }
    }
    if (ok) {
      refreshAccounts()
      if (lastId) useUi.getState().selectAccount(lastId)
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return accountsList
    return accountsList.filter((a) => {
      const title = accountTitle(a).toLowerCase()
      return title.includes(q) || (a.phone || '').includes(q) || (a.jid || '').toLowerCase().includes(q)
    })
  }, [accountsList, query])

  const openAdd = () => setModal({ type: 'addAccount' })
  const online = accountsList.filter((a) => a.status === 'connected').length

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* header */}
      <header className="shrink-0 px-5 pb-3 pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[10.5px] font-medium uppercase tracking-[0.2em] text-[var(--text-muted)]">Multi-account workspace</div>
            <h1 className="mt-1.5 text-[30px] font-semibold leading-none tracking-tight">账号</h1>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <input ref={importRef} type="file" accept=".txt,text/plain" multiple className="hidden" onChange={(e) => void onImportFiles(e)} />
            <button
              type="button"
              onClick={() => setModal({ type: 'broadcast' })}
              title="批量群发"
              aria-label="批量群发"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
            >
              <Megaphone size={19} />
            </button>
            <button
              type="button"
              onClick={() => setModal({ type: 'batchContacts' })}
              title="批量添加联系人"
              aria-label="批量添加联系人"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
            >
              <Contact size={19} />
            </button>
            <button
              type="button"
              onClick={() => importRef.current?.click()}
              title="导入账号（.txt）"
              aria-label="导入账号"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
            >
              <Upload size={19} />
            </button>
            <button
              type="button"
              data-tour="add-account"
              onClick={openAdd}
              title="添加账号"
              aria-label="添加账号"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
            >
              <Plus size={20} />
            </button>
          </div>
        </div>
        <div className="relative mt-4">
          <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索账号"
            className="h-11 w-full rounded-xl bg-[var(--bg-input)] pl-10 pr-8 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)]" aria-label="清除搜索">
              <X size={14} />
            </button>
          )}
        </div>
      </header>

      {/* list */}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 pb-2">
        <div className="mb-2 flex items-center justify-between px-2 pt-1">
          <span className="text-[12.5px] text-[var(--text-secondary)]">已登录账号</span>
          <span className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
            <span className={cn('h-1.5 w-1.5 rounded-full', online ? 'bg-[#10b981]' : 'bg-[var(--text-muted)]')} />
            {online ? `实时 · ${online} 在线` : `${accountsList.length} 个账号`}
          </span>
        </div>

        {accountsList.length === 0 ? (
          <div className="mx-2 mt-4 rounded-2xl border border-dashed border-[var(--border-strong)] px-5 py-8 text-center">
            <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--bg-input)] text-[var(--text-secondary)]">
              <Smartphone size={24} />
            </div>
            <div className="text-[14.5px] font-medium">还没有添加账号</div>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
              点击上方 + 或下方「添加设备」，用手机 WhatsApp 扫描二维码即可关联账号，可同时管理多个账号。
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-3 py-8 text-center text-[13px] text-[var(--text-secondary)]">没有匹配的账号</div>
        ) : (
          <ul className="space-y-1">
            {filtered.map((a) => {
              const info = accountStatusInfo(a)
              const active = a.id === selectedId
              const title = accountTitle(a)
              return (
                <li key={a.id}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => selectAccount(a.id)}
                    onDoubleClick={() => enterChats(a)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      setMenu({ x: e.clientX, y: e.clientY, account: a })
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') selectAccount(a.id)
                    }}
                    className={cn(
                      'group flex cursor-pointer items-center gap-3 rounded-2xl border px-3 py-3 text-left transition-colors',
                      active ? 'border-[var(--accent)]/20 bg-[var(--accent-soft)]' : 'border-transparent hover:bg-[var(--bg-hover)]',
                    )}
                  >
                    <div className="relative shrink-0">
                      <Avatar jid={a.jid || a.id} name={accountNickname(a)} url={a.avatar} size={46} />
                      <span className={cn('absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-[var(--bg-panel)]', info.dot)} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[14.5px] font-medium">{title}</span>
                        {a.unread > 0 && (
                          <span className="ml-auto flex h-[19px] min-w-[19px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] px-1.5 text-[11px] font-semibold text-white">
                            {a.unread > 99 ? '99+' : a.unread}
                          </span>
                        )}
                      </div>
                      <div className={cn('mt-0.5 truncate text-[12px]', toneText[info.tone])}>{info.label}</div>
                      {a.phone && <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">{formatPhone(a.phone)}</div>}
                    </div>
                    <button
                      type="button"
                      className="rounded-full p-1.5 text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-active)] group-hover:opacity-100"
                      onClick={(e) => {
                        e.stopPropagation()
                        const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                        setMenu({ x: r.right - 195, y: r.bottom + 4, account: a })
                      }}
                      aria-label="账号操作"
                    >
                      <MoreVertical size={17} />
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {accountsList.length > 0 && (
          <button
            type="button"
            onClick={openAdd}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--border-strong)] py-3 text-[13.5px] text-[var(--accent-2)] transition hover:bg-[var(--accent-soft)]"
          >
            <Plus size={16} /> 添加账号 · 扫码配对
          </button>
        )}
      </div>

      {/* bottom summary + add device */}
      <div className="shrink-0 space-y-2 px-3 pb-4 pt-2">
        <div className="rounded-2xl bg-[var(--bg-header)] px-4 py-3">
          <div className="flex items-center gap-2 text-[13px] font-medium">
            <span className={cn('h-2 w-2 rounded-full', online ? 'bg-[#10b981]' : 'bg-[var(--text-muted)]')} />
            多账号本地管理
            <span className="ml-auto text-[11.5px] font-normal text-[var(--text-muted)]">
              在线 {online} / 共 {accountsList.length}
            </span>
          </div>
          <div className="mt-1 truncate text-[11.5px] text-[var(--text-muted)]">每个账号使用独立的加密存储空间与会话</div>
        </div>
        <button type="button" onClick={openAdd} className="flex w-full items-center gap-3 rounded-2xl px-2 py-2.5 text-left transition hover:bg-[var(--bg-hover)]">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-strong)] text-[var(--accent-2)]">
            <QrCode size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-medium">添加设备</span>
            <span className="block text-[11.5px] text-[var(--text-secondary)]">通过二维码安全配对</span>
          </span>
          <ChevronRight size={17} className="text-[var(--text-muted)]" />
        </button>
        <AppStatusBar />
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.account)} onClose={() => setMenu(null)} />}
    </div>
  )
}

/** Main content when the "账号" rail section is active */
export function AccountsMain() {
  const accountsList = useUi((s) => s.accounts)
  const selectedId = useUi((s) => s.selectedAccountId)
  const selectAccount = useUi((s) => s.selectAccount)
  const setModal = useUi((s) => s.setModal)
  const { enterChats, startReauth, reconnectAccount, confirmLogout, confirmRemove, exportAccount, editRemark } = useAccountActions()
  const selected = accountsList.find((a) => a.id === selectedId) || null
  const online = accountsList.filter((a) => a.status === 'connected').length
  const totalUnread = accountsList.reduce((n, a) => n + (a.unread || 0), 0)
  const openAdd = () => setModal({ type: 'addAccount' })

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-y-auto">
      <div className="pointer-events-none absolute inset-0 opacity-70" style={{ backgroundImage: 'var(--chat-pattern)', backgroundSize: '260px 260px' }} />
      <div className="relative flex min-h-full flex-col items-center justify-center p-8">
        {accountsList.length === 0 ? (
          <div className="flex max-w-md flex-col items-center text-center">
            <div className="mb-5 flex h-24 w-24 items-center justify-center rounded-3xl bg-[var(--bg-panel)] text-[var(--accent)] shadow-lg">
              <Users size={44} />
            </div>
            <h1 className="text-[26px] font-semibold tracking-tight">欢迎使用 WhatsApp 多账号管理</h1>
            <p className="mt-3 text-[14px] leading-relaxed text-[var(--text-secondary)]">
              在一个页面里同时管理多个 WhatsApp 账号：每个账号独立连接、独立存储、独立聊天界面。点击左侧「+」或「添加设备」扫描二维码即可开始。
            </p>
            <button
              type="button"
              onClick={openAdd}
              className="mt-6 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-7 py-3 text-[14px] font-medium text-white shadow hover:brightness-110"
            >
              <Plus size={18} /> 添加 WhatsApp 账号
            </button>
            <div className="mt-8 flex flex-wrap justify-center gap-x-5 gap-y-2 text-[12px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5"><ShieldCheck size={13} /> 端到端加密</span>
              <span className="inline-flex items-center gap-1.5"><Users size={13} /> 账号数据完全隔离</span>
              <span className="inline-flex items-center gap-1.5"><Wifi size={13} /> 无服务器直连</span>
            </div>
          </div>
        ) : selected ? (
          <AccountDetail
            account={selected}
            onEnter={() => enterChats(selected)}
            onReauth={() => startReauth(selected)}
            onReconnect={() => void reconnectAccount(selected.id)}
            onLogout={() => confirmLogout(selected)}
            onRemove={() => confirmRemove(selected)}
            onExport={() => void exportAccount(selected)}
            onEditRemark={() => void editRemark(selected)}
          />
        ) : (
          <div className="flex max-w-lg flex-col items-center text-center">
            <div className="mb-6 grid w-full grid-cols-3 gap-3">
              <StatCard label="账号总数" value={accountsList.length} icon={<Users size={18} />} />
              <StatCard label="在线账号" value={online} icon={<Wifi size={18} />} tone="ok" />
              <StatCard label="未读消息" value={totalUnread} icon={<MessageCircle size={18} />} tone={totalUnread ? 'warn' : undefined} />
            </div>
            <h2 className="text-[22px] font-semibold tracking-tight">选择一个账号查看详情</h2>
            <p className="mt-2 text-[13.5px] text-[var(--text-secondary)]">在左侧点击账号可查看状态与操作；双击账号或点击「进入聊天」打开该账号的聊天界面。</p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {accountsList.map((a) => {
                const info = accountStatusInfo(a)
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => selectAccount(a.id)}
                    className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-panel)] px-3.5 py-1.5 text-[12.5px] text-[var(--text-secondary)] shadow-sm hover:bg-[var(--bg-hover)]"
                  >
                    <span className={cn('h-2 w-2 rounded-full', info.dot)} />
                    {accountTitle(a)}
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function StatCard({ label, value, icon, tone }: { label: string; value: number; icon: React.ReactNode; tone?: 'ok' | 'warn' }) {
  return (
    <div className="rounded-2xl bg-[var(--bg-panel)] px-4 py-4 text-left shadow-sm">
      <div className={cn('mb-2 flex items-center gap-1.5 text-[12px]', tone === 'ok' ? 'text-[#10b981]' : tone === 'warn' ? 'text-amber-500' : 'text-[var(--text-secondary)]')}>
        {icon} {label}
      </div>
      <div className="text-[26px] font-semibold leading-none">{value}</div>
    </div>
  )
}

function AccountDetail({
  account: a,
  onEnter,
  onReauth,
  onReconnect,
  onLogout,
  onRemove,
  onExport,
  onEditRemark,
}: {
  account: AccountView
  onEnter: () => void
  onReauth: () => void
  onReconnect: () => void
  onLogout: () => void
  onRemove: () => void
  onExport: () => void
  onEditRemark: () => void
}) {
  const info = accountStatusInfo(a)
  const title = accountTitle(a)
  const loggedOut = a.loggedOut || a.status === 'logged_out'
  return (
    <div className="w-full max-w-[560px]">
      <div className="overflow-hidden rounded-3xl border border-[var(--border-color)] bg-[var(--bg-panel)] shadow-xl">
        <div className="flex flex-col items-center border-b border-[var(--border-color)] px-6 py-8">
          <div className="relative">
            <Avatar jid={a.jid || a.id} name={accountNickname(a)} url={a.avatar} size={112} />
            <span className={cn('absolute bottom-1.5 right-1.5 h-5 w-5 rounded-full border-[3px] border-[var(--bg-panel)]', info.dot)} />
          </div>
          <div className="mt-4 max-w-full break-words text-center text-[22px] font-semibold">{title}</div>
          {a.phone && <div className="mt-1 text-[14px] text-[var(--text-secondary)]">{formatPhone(a.phone)}</div>}
          {!a.name && (
            <div className="mt-1 text-[12px] text-[var(--text-muted)]">尚未同步到昵称</div>
          )}
          <div className={cn('mt-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px]', toneText[info.tone], 'bg-[var(--bg-header)]')}>
            {info.tone === 'ok' ? <Wifi size={13} /> : info.tone === 'error' ? <AlertCircle size={13} /> : loggedOut ? <WifiOff size={13} /> : <Loader2 size={13} className={info.tone === 'muted' ? '' : 'animate-spin'} />}
            {info.label}
          </div>
          {a.error && <div className="mt-2 max-w-full break-words text-center text-[12px] text-[var(--danger)]">{a.error}</div>}
        </div>

        <div className="space-y-2.5 px-6 py-5 text-[13px]">
          <InfoRow label="昵称" value={a.name || '未设置'} />
          <div data-tour="account-remark" className="flex items-start justify-between gap-4">
            <span className="shrink-0 text-[var(--text-secondary)]">备注</span>
            <span className="flex min-w-0 items-center justify-end gap-2">
              <span className={cn('min-w-0 break-all text-right', a.remark ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]')}>{a.remark || '未设置'}</span>
              <button
                type="button"
                onClick={onEditRemark}
                title="编辑账号备注"
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-strong)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Pencil size={11} /> 编辑
              </button>
            </span>
          </div>
          <InfoRow label="账号标识" value={a.jid || a.id} mono />
          <InfoRow label="未读消息" value={a.unread ? `${a.unread} 条` : '无'} />
          <InfoRow label="添加时间" value={a.addedAt ? formatFullTime(Math.floor(a.addedAt / 1000)) : '—'} />
          <InfoRow label="最近连接" value={a.lastConnectedAt ? formatFullTime(Math.floor(a.lastConnectedAt / 1000)) : '—'} />
        </div>

        <div className="flex flex-wrap gap-2 border-t border-[var(--border-color)] px-6 py-4">
          {loggedOut ? (
            <button type="button" onClick={onReauth} className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 text-[14px] font-medium text-white hover:brightness-110">
              <QrCode size={16} /> 重新扫码登录
            </button>
          ) : (
            <button type="button" onClick={onEnter} className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 text-[14px] font-medium text-white hover:brightness-110">
              <MessageCircle size={16} /> 进入聊天 <ChevronRight size={15} />
            </button>
          )}
          {!loggedOut && (
            <button type="button" onClick={onReconnect} className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-4 py-2.5 text-[13.5px] hover:bg-[var(--bg-hover)]">
              <RefreshCw size={15} /> 重新连接
            </button>
          )}
          {!loggedOut && (
            <button type="button" onClick={onLogout} className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-4 py-2.5 text-[13.5px] text-[var(--danger)] hover:bg-[var(--bg-hover)]">
              <LogOut size={15} /> 退出登录
            </button>
          )}
          <button type="button" onClick={onEditRemark} className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-4 py-2.5 text-[13.5px] hover:bg-[var(--bg-hover)]">
            <Pencil size={15} /> 编辑备注
          </button>
          <button type="button" onClick={onExport} className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-4 py-2.5 text-[13.5px] hover:bg-[var(--bg-hover)]">
            <Download size={15} /> 导出账号
          </button>
          <button type="button" data-tour="account-delete" onClick={onRemove} className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-4 py-2.5 text-[13.5px] text-[var(--danger)] hover:bg-[var(--bg-hover)]">
            <Trash2 size={15} /> 删除账号
          </button>
        </div>
      </div>
      <div className="mt-4 flex items-center justify-center gap-1.5 text-[12px] text-[var(--text-muted)]">
        <ShieldCheck size={13} /> 该账号的消息、联系人、媒体与密钥独立存储在本浏览器中
      </div>
    </div>
  )
}

function InfoRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="shrink-0 text-[var(--text-secondary)]">{label}</span>
      <span className={cn('min-w-0 break-all text-right text-[var(--text-primary)]', mono && 'font-mono text-[12px]')}>{value}</span>
    </div>
  )
}
