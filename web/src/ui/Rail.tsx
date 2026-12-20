import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Plus,
  Smartphone,
  Settings as SettingsIcon,
  Sun,
  Moon,
  MessageCircle,
  Pencil,
  QrCode,
  Users,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  FolderMinus,
  FolderInput,
  Trash2,
} from 'lucide-react'
import { useUi } from '../state/store'
import { accounts, type AccountGroup, type AccountView } from '../protocol/accounts'
import { formatPhone } from '../protocol/normalize'
import { Avatar, cn, formatFullTime } from './common'
import { accountNickname, accountStatusInfo, accountTitle, toneText } from './AccountManager'
import { accountCategory } from './accountStatus'
import { ContextMenu, type MenuItem } from './ContextMenu'

interface HoverState {
  accountId: string
  top: number
}

const RAIL_WIDTH = 220

/** Left sidebar: account switcher with avatar + nickname (remark) visible for every account. */
export function AccountRail() {
  const view = useUi((s) => s.view)
  const activeAccountId = useUi((s) => s.activeAccountId)
  const selectedAccountId = useUi((s) => s.selectedAccountId)
  const accountsList = useUi((s) => s.accounts)
  const accountGroups = useUi((s) => s.accountGroups)
  const createAccountGroup = useUi((s) => s.createAccountGroup)
  const renameAccountGroup = useUi((s) => s.renameAccountGroup)
  const deleteAccountGroup = useUi((s) => s.deleteAccountGroup)
  const moveAccountToGroup = useUi((s) => s.moveAccountToGroup)
  const toggleAccountGroupCollapsed = useUi((s) => s.toggleAccountGroupCollapsed)
  const theme = useUi((s) => s.theme)
  const setTheme = useUi((s) => s.setTheme)
  const setModal = useUi((s) => s.setModal)
  const openAccountChats = useUi((s) => s.openAccountChats)
  const backToAccounts = useUi((s) => s.backToAccounts)
  const toast = useUi((s) => s.toast)

  const [hover, setHover] = useState<HoverState | null>(null)
  const [menuAccount, setMenuAccount] = useState<{ account: AccountView; x: number; y: number } | null>(null)
  const [menuGroup, setMenuGroup] = useState<{ group: AccountGroup; x: number; y: number } | null>(null)
  const [ungroupedCollapsed, setUngroupedCollapsed] = useState(false)
  const showTimer = useRef<any>(null)
  const hideTimer = useRef<any>(null)

  useEffect(() => {
    return () => {
      if (showTimer.current) clearTimeout(showTimer.current)
      if (hideTimer.current) clearTimeout(hideTimer.current)
    }
  }, [])

  // Close the card if the account disappears
  useEffect(() => {
    if (hover && !accountsList.some((a) => a.id === hover.accountId)) setHover(null)
  }, [accountsList, hover])

  const cancelHide = () => {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current)
      hideTimer.current = null
    }
  }

  const scheduleHide = () => {
    cancelHide()
    hideTimer.current = setTimeout(() => setHover(null), 200)
  }

  const scheduleShow = (accountId: string, el: HTMLElement) => {
    if (showTimer.current) clearTimeout(showTimer.current)
    cancelHide()
    showTimer.current = setTimeout(() => {
      const rect = el.getBoundingClientRect()
      const cardHeight = 420
      const top = Math.min(Math.max(rect.top - 10, 8), Math.max(8, window.innerHeight - cardHeight - 8))
      setHover({ accountId, top })
    }, 120)
  }

  const onAccountClick = (a: AccountView) => {
    if (showTimer.current) clearTimeout(showTimer.current)
    setHover(null)
    if (a.loggedOut || a.status === 'logged_out') {
      setModal({ type: 'addAccount', accountId: a.id })
    } else {
      void openAccountChats(a.id)
    }
  }

  const groupedAccounts = useMemo(() => {
    const byGroup = new Map<string, AccountView[]>()
    for (const g of accountGroups) byGroup.set(g.id, [])
    const ungrouped: AccountView[] = []
    for (const a of accountsList) {
      const gid = a.customGroupId
      if (gid && byGroup.has(gid)) byGroup.get(gid)!.push(a)
      else ungrouped.push(a)
    }
    return { byGroup, ungrouped }
  }, [accountsList, accountGroups])

  const hoverAccount = hover ? accountsList.find((a) => a.id === hover.accountId) || null : null

  const accountSummary = accountsList.reduce(
    (acc, a) => {
      acc[accountCategory(a)] += 1
      return acc
    },
    { online: 0, connecting: 0, offline: 0, banned: 0 },
  )

  const editAccountRemark = async (a: AccountView) => {
    const raw = prompt(`编辑账号备注（${a.name || formatPhone(a.phone || '') || a.id}）`, a.remark || '')
    if (raw === null) return
    if (raw.trim() === (a.remark || '')) return
    await accounts.setAccountRemark(a.id, raw)
    toast(raw.trim() ? '账号备注已更新' : '已清除账号备注', 'success')
  }

  const promptNewGroup = async (moveAccountId?: string) => {
    const raw = prompt('新建账号分组名称')
    if (raw === null) return
    const name = raw.trim()
    if (!name) {
      toast('分组名称不能为空', 'error')
      return
    }
    const g = await createAccountGroup(name)
    if (!g) return
    if (moveAccountId) {
      await moveAccountToGroup(moveAccountId, g.id)
      toast(`已移动到「${g.name}」`, 'success')
    } else {
      toast(`已创建分组「${g.name}」`, 'success')
    }
  }

  const openAccountMenu = (e: React.MouseEvent, a: AccountView) => {
    e.preventDefault()
    if (showTimer.current) clearTimeout(showTimer.current)
    setHover(null)
    setMenuAccount({ account: a, x: e.clientX, y: e.clientY })
  }

  const openGroupMenu = (e: React.MouseEvent, group: AccountGroup) => {
    e.preventDefault()
    setMenuGroup({ group, x: e.clientX, y: e.clientY })
  }

  const accountMenuItems = (a: AccountView): MenuItem[] => {
    const items: MenuItem[] = []
    const loggedOut = a.loggedOut || a.status === 'logged_out'
    if (loggedOut) {
      items.push({ label: '重新扫码登录', icon: <QrCode size={16} />, onClick: () => setModal({ type: 'addAccount', accountId: a.id }) })
    } else {
      items.push({ label: '进入聊天', icon: <MessageCircle size={16} />, onClick: () => void openAccountChats(a.id) })
    }
    items.push({ label: '编辑备注', icon: <Pencil size={16} />, onClick: () => void editAccountRemark(a) })
    items.push({ divider: true })
    for (const g of accountGroups) {
      items.push({ label: `移到「${g.name}」`, icon: <FolderInput size={16} />, onClick: () => void moveAccountToGroup(a.id, g.id) })
    }
    if (a.customGroupId) {
      items.push({ label: '移除分组', icon: <FolderMinus size={16} />, onClick: () => void moveAccountToGroup(a.id, null) })
    }
    items.push({ divider: true })
    items.push({ label: '+ 新建分组', icon: <FolderPlus size={16} />, onClick: () => void promptNewGroup(a.id) })
    return items
  }

  const groupMenuItems = (group: AccountGroup): MenuItem[] => [
    {
      label: '重命名分组',
      icon: <Pencil size={16} />,
      onClick: () => {
        const raw = prompt('重命名分组', group.name)
        if (raw === null) return
        const name = raw.trim()
        if (!name || name === group.name) return
        void renameAccountGroup(group.id, name)
      },
    },
    {
      label: group.collapsed ? '展开分组' : '折叠分组',
      icon: <Folder size={16} />,
      onClick: () => void toggleAccountGroupCollapsed(group.id),
    },
    { divider: true },
    {
      label: '删除分组',
      icon: <Trash2 size={16} />,
      danger: true,
      onClick: () => {
        if (confirm(`删除分组「${group.name}」？分组内的账号将移到「未分组」`)) void deleteAccountGroup(group.id)
      },
    },
    { divider: true },
    { label: '+ 新建分组', icon: <FolderPlus size={16} />, onClick: () => void promptNewGroup() },
  ]

  const renderAccountRow = (a: AccountView) => {
    const active = view === 'chats' && activeAccountId === a.id
    const selected = view === 'accounts' && selectedAccountId === a.id
    const loggedOut = a.loggedOut || a.status === 'logged_out'
    const info = accountStatusInfo(a)
    const title = accountTitle(a)
    const nick = accountNickname(a)
    return (
      <div
        key={a.id}
        className="relative"
        onMouseEnter={(e) => scheduleShow(a.id, e.currentTarget as HTMLElement)}
        onMouseLeave={scheduleHide}
      >
        <button
          type="button"
          data-tour="account-item"
          onClick={() => onAccountClick(a)}
          onContextMenu={(e) => openAccountMenu(e, a)}
          title={title}
          aria-label={title}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors',
            active
              ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)]'
              : selected
                ? 'border-[var(--border-strong)] bg-[var(--bg-active)]'
                : 'border-transparent hover:bg-[var(--bg-hover)]',
            loggedOut && 'opacity-65',
          )}
        >
          <span className="relative shrink-0">
            <Avatar jid={a.jid || a.id} name={nick} url={a.avatar || undefined} size={38} />
            <span
              className={cn('absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[var(--bg-panel)]', info.dot)}
              title={info.label}
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium leading-tight text-[var(--text-primary)]">{title}</span>
            <span className="mt-1 flex min-w-0 items-center gap-1 text-[11px] leading-tight">
              <span className={cn('truncate', toneText[info.tone])}>{info.label}</span>
              {a.phone && formatPhone(a.phone) !== title && (
                <span className="truncate text-[var(--text-muted)]">· {formatPhone(a.phone)}</span>
              )}
            </span>
          </span>
          {a.unread > 0 && (
            <span className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] px-1.5 text-[10px] font-semibold leading-none text-white">
              {a.unread > 99 ? '99+' : a.unread}
            </span>
          )}
        </button>
      </div>
    )
  }

  return (
    <nav
      className="relative hidden h-full shrink-0 flex-col border-r border-[var(--border-color)] bg-[var(--bg-panel)] sm:flex"
      style={{ width: RAIL_WIDTH }}
      aria-label="账号列表"
    >
      {/* Top header + add account */}
      <div className="shrink-0 px-3 pb-2 pt-3">
        <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
          <span className="text-[10.5px] font-medium uppercase tracking-[0.18em] text-[var(--text-muted)]">Accounts</span>
          <div className="flex items-center gap-1">
            <span className="text-[11px] text-[var(--text-muted)]">总数 {accountsList.length}</span>
            <button
              type="button"
              onClick={() => void promptNewGroup()}
              title="新建账号分组"
              aria-label="新建账号分组"
              className="inline-flex h-5 w-5 items-center justify-center rounded-md text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <FolderPlus size={14} />
            </button>
          </div>
        </div>
        <div className="mb-2 grid grid-cols-2 gap-1 px-1 text-[10.5px] leading-none">
          <span className="flex items-center gap-1.5 rounded-md bg-[var(--bg-input)] px-2 py-1 text-[#10b981]" title={`在线 ${accountSummary.online} 个账号`}>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#10b981]" />
            <span className="text-[var(--text-secondary)]">在线</span>
            <span className="ml-auto font-semibold tabular-nums">{accountSummary.online}</span>
          </span>
          <span className="flex items-center gap-1.5 rounded-md bg-[var(--bg-input)] px-2 py-1 text-amber-500" title={`连接中 ${accountSummary.connecting} 个账号`}>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
            <span className="text-[var(--text-secondary)]">连接中</span>
            <span className="ml-auto font-semibold tabular-nums">{accountSummary.connecting}</span>
          </span>
          <span className="flex items-center gap-1.5 rounded-md bg-[var(--bg-input)] px-2 py-1 text-[var(--text-secondary)]" title={`离线 ${accountSummary.offline} 个账号`}>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--text-muted)]" />
            <span className="text-[var(--text-secondary)]">离线</span>
            <span className="ml-auto font-semibold tabular-nums">{accountSummary.offline}</span>
          </span>
          <span className="flex items-center gap-1.5 rounded-md bg-[var(--bg-input)] px-2 py-1 text-[var(--danger)]" title={`封号 ${accountSummary.banned} 个账号`}>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
            <span className="text-[var(--text-secondary)]">封号</span>
            <span className="ml-auto font-semibold tabular-nums">{accountSummary.banned}</span>
          </span>
        </div>
        <button
          type="button"
          data-tour="add-account"
          onClick={() => setModal({ type: 'addAccount' })}
          title="添加 WhatsApp 账号（扫码配对）"
          aria-label="添加账号"
          className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] text-[13px] font-medium text-white shadow-md transition hover:brightness-110"
        >
          <Plus size={18} /> 添加账号
        </button>
      </div>

      <div className="mx-3 mb-1 h-px shrink-0 bg-[var(--border-color)]" />

      {/* Account list with avatar + nickname (remark) */}
      <div data-tour="account-list" className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 py-1.5" onScroll={() => setHover(null)}>
        {accountsList.length === 0 && (
          <div className="mt-6 flex flex-col items-center gap-2 px-3 text-center text-[var(--text-muted)]">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--bg-hover)]">
              <Users size={20} className="opacity-70" />
            </span>
            <span className="text-[12px] leading-relaxed">还没有账号，点击上方「添加账号」扫码配对</span>
          </div>
        )}
        {accountGroups.length > 0 ? (
          <div>
            {accountGroups.map((g) => {
              const list = groupedAccounts.byGroup.get(g.id) || []
              const unreadTotal = list.reduce((sum, a) => sum + (a.unread || 0), 0)
              return (
                <div key={g.id} className="mb-1">
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => void toggleAccountGroupCollapsed(g.id)}
                    onContextMenu={(e) => openGroupMenu(e, g)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void toggleAccountGroupCollapsed(g.id)
                    }}
                    className="flex cursor-pointer select-none items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    {g.collapsed ? (
                      <ChevronRight size={14} className="shrink-0 text-[var(--text-secondary)]" />
                    ) : (
                      <ChevronDown size={14} className="shrink-0 text-[var(--text-secondary)]" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--text-primary)]">{g.name}</span>
                    {unreadTotal > 0 && (
                      <span
                        className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] px-1.5 text-[10px] font-semibold leading-none text-white"
                        title={`未读 ${unreadTotal} 条消息`}
                      >
                        {unreadTotal > 99 ? '99+' : unreadTotal}
                      </span>
                    )}
                    <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)]">{list.length}</span>
                  </div>
                  {!g.collapsed &&
                    (list.length > 0 ? (
                      <div className="space-y-1">{list.map(renderAccountRow)}</div>
                    ) : (
                      <div className="px-8 py-1 text-[11px] text-[var(--text-muted)]">空分组</div>
                    ))}
                </div>
              )
            })}
            {groupedAccounts.ungrouped.length > 0 && (() => {
              const unreadTotal = groupedAccounts.ungrouped.reduce((sum, a) => sum + (a.unread || 0), 0)
              return (
              <div className="mb-1">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setUngroupedCollapsed((v) => !v)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setUngroupedCollapsed((v) => !v)
                  }}
                  className="flex cursor-pointer select-none items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  {ungroupedCollapsed ? (
                    <ChevronRight size={14} className="shrink-0 text-[var(--text-secondary)]" />
                  ) : (
                    <ChevronDown size={14} className="shrink-0 text-[var(--text-secondary)]" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--text-secondary)]">未分组</span>
                  {unreadTotal > 0 && (
                    <span
                      className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] px-1.5 text-[10px] font-semibold leading-none text-white"
                      title={`未读 ${unreadTotal} 条消息`}
                    >
                      {unreadTotal > 99 ? '99+' : unreadTotal}
                    </span>
                  )}
                  <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)]">{groupedAccounts.ungrouped.length}</span>
                </div>
                {!ungroupedCollapsed && <div className="space-y-1">{groupedAccounts.ungrouped.map(renderAccountRow)}</div>}
              </div>
              )
            })()}
            <button
              type="button"
              onClick={() => void promptNewGroup()}
              className="mt-0.5 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[11.5px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <FolderPlus size={14} /> 新建分组
            </button>
          </div>
        ) : (
          <div className="space-y-1">{accountsList.map(renderAccountRow)}</div>
        )}
      </div>

      {/* Bottom utilities */}
      <div className="shrink-0 space-y-1 border-t border-[var(--border-color)] p-2">
        <button
          type="button"
          onClick={() => backToAccounts()}
          title="账号管理"
          aria-label="账号管理"
          className={cn(
            'flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors',
            view === 'accounts' ? 'bg-[var(--accent-soft)] text-[var(--accent-2)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
          )}
        >
          <Smartphone size={17} /> 账号管理
        </button>
        <button
          type="button"
          onClick={() => setModal({ type: 'settings' })}
          title="设置"
          aria-label="设置"
          className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <SettingsIcon size={17} /> 设置
        </button>
        <button
          type="button"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          aria-label="切换主题"
          className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />} {theme === 'dark' ? '浅色主题' : '深色主题'}
        </button>
      </div>

      {/* Hover profile card */}
      {hover && hoverAccount && (
        <div
          className="fixed z-50 w-[280px] rounded-2xl border border-[var(--border-color)] bg-[var(--bg-panel)] p-4 shadow-2xl"
          style={{ left: RAIL_WIDTH + 8, top: hover.top }}
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
        >
          <div className="flex items-start gap-3">
            <Avatar
              jid={hoverAccount.jid || hoverAccount.id}
              name={hoverAccount.name || hoverAccount.phone || hoverAccount.id}
              url={hoverAccount.avatar || undefined}
              size={54}
            />
            <div className="min-w-0 flex-1">
              <div className="break-words text-[15px] font-semibold leading-snug text-[var(--text-primary)]">{accountTitle(hoverAccount)}</div>
              {hoverAccount.phone && formatPhone(hoverAccount.phone) !== accountTitle(hoverAccount) && (
                <div className="mt-0.5 truncate text-[12.5px] text-[var(--text-secondary)]">{formatPhone(hoverAccount.phone)}</div>
              )}
              <div className={cn('mt-1.5 flex items-center gap-1.5 text-[12px] font-medium', toneText[accountStatusInfo(hoverAccount).tone])}>
                <span className={cn('h-2 w-2 rounded-full', accountStatusInfo(hoverAccount).dot)} />
                {accountStatusInfo(hoverAccount).label}
              </div>
            </div>
          </div>

          <div className="mt-3 space-y-1.5 rounded-xl bg-[var(--bg-header)] px-3 py-2 text-[11.5px] text-[var(--text-secondary)]">
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0">昵称</span>
              <span className={cn('truncate text-right text-[var(--text-primary)]', !hoverAccount.name && 'text-[var(--text-muted)]')}>
                {hoverAccount.name || '未设置'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0">备注</span>
              <span className="flex min-w-0 items-center justify-end gap-1.5">
                <span className={cn('truncate text-right', hoverAccount.remark ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]')}>
                  {hoverAccount.remark || '未设置'}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    void editAccountRemark(hoverAccount)
                  }}
                  title="编辑账号备注"
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-[var(--border-strong)] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Pencil size={11} />
                </button>
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0">分组</span>
              <span className={cn('truncate text-right', hoverAccount.customGroupId ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]')}>
                {accountGroups.find((g) => g.id === hoverAccount.customGroupId)?.name || '未分组'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0">账号 ID</span>
              <span className="truncate font-mono text-[11px] text-[var(--text-muted)]" title={hoverAccount.jid || ''}>
                {hoverAccount.jid || '—'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span>未读消息</span>
              <span className={cn(hoverAccount.unread > 0 ? 'font-medium text-[var(--accent-2)]' : '')}>{hoverAccount.unread || 0}</span>
            </div>
            {hoverAccount.lastConnectedAt ? (
              <div className="flex items-center justify-between gap-3">
                <span>最近连接</span>
                <span>{formatFullTime(Math.floor(hoverAccount.lastConnectedAt / 1000))}</span>
              </div>
            ) : null}
          </div>

          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => {
                setHover(null)
                setModal({ type: 'profileEdit', accountId: hoverAccount.id })
              }}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2 text-[12.5px] font-medium text-white transition hover:brightness-110"
            >
              <Pencil size={14} /> 修改资料
            </button>
            {hoverAccount.loggedOut || hoverAccount.status === 'logged_out' ? (
              <button
                type="button"
                onClick={() => {
                  setHover(null)
                  setModal({ type: 'addAccount', accountId: hoverAccount.id })
                }}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] px-3 py-2 text-[12.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
              >
                <QrCode size={14} /> 重新扫码
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setHover(null)
                  void openAccountChats(hoverAccount.id)
                }}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] px-3 py-2 text-[12.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
              >
                <MessageCircle size={14} /> 进入聊天
              </button>
            )}
          </div>
        </div>
      )}

      {menuAccount && (
        <ContextMenu
          x={menuAccount.x}
          y={menuAccount.y}
          items={accountMenuItems(menuAccount.account)}
          onClose={() => setMenuAccount(null)}
        />
      )}
      {menuGroup && (
        <ContextMenu
          x={menuGroup.x}
          y={menuGroup.y}
          items={groupMenuItems(menuGroup.group)}
          onClose={() => setMenuGroup(null)}
        />
      )}
    </nav>
  )
}
