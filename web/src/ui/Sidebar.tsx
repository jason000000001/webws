import React, { useEffect, useMemo, useState } from 'react'
import {
  Search,
  Plus,
  MoreVertical,
  Archive,
  ArchiveRestore,
  Pin,
  PinOff,
  BellOff,
  Bell,
  CheckCheck,
  Circle,
  Trash2,
  Eraser,
  Users,
  UserPlus,
  Settings,
  LogOut,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  X,
  MessageCircle,
  Loader2,
  Contact,
  Megaphone,
  Folder,
  FolderPlus,
  FolderMinus,
  FolderInput,
  Pencil,
  Ban,
  CircleHelp,
  Check,
  BarChart3,
  ListChecks,
  CircleCheck,
  UserX,
  UserCheck,
  MailOpen,
} from 'lucide-react'
import { useUi } from '../state/store'
import { db, contactDisplayName, chatDisplayName } from '../protocol/db'
import { wa } from '../protocol/client'
import { formatPhone, jidIsGroup, jidUser } from '../protocol/normalize'
import { accountUidFromMe, contactIdFromJid, fetchContactProfile, saveContactProfile, type ContactProfile } from '../state/backend'
import type { ChatDTO, ChatGroupDTO, ContactDTO } from '../protocol/types'
import { Avatar, IconBtn, Tooltip, cn, formatChatTime } from './common'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { AppStatusBar } from './StatusBar'
import { ContactProfileModal } from './modals/ContactProfileModal'
import { accountTitle } from './AccountManager'

/** Second column when the "消息" rail section is active: chat list + account card + add-device entry */
export function ChatListColumn() {
  const me = useUi((s) => s.me)
  const conn = useUi((s) => s.conn)
  const chats = useUi((s) => s.chats)
  const statusGroups = useUi((s) => s.statusGroups)
  const activeChatJid = useUi((s) => s.activeChatJid)
  const search = useUi((s) => s.search)
  const filter = useUi((s) => s.filter)
  const showArchived = useUi((s) => s.showArchived)
  const setSearch = useUi((s) => s.setSearch)
  const setFilter = useUi((s) => s.setFilter)
  const setShowArchived = useUi((s) => s.setShowArchived)
  const setModal = useUi((s) => s.setModal)
  const selectChat = useUi((s) => s.selectChat)
  const toast = useUi((s) => s.toast)
  const openStatusViewer = useUi((s) => s.openStatusViewer)
  const activeAccountId = useUi((s) => s.activeAccountId)
  const activeAccountRecord = useUi((s) => s.accounts.find((a) => a.id === s.activeAccountId))
  const logoutAccount = useUi((s) => s.logoutAccount)
  const contacts = useUi((s) => s.contacts)
  const blocked = useUi((s) => s.blocked)
  const chatGroups = useUi((s) => s.chatGroups)
  const createChatGroup = useUi((s) => s.createChatGroup)
  const renameChatGroup = useUi((s) => s.renameChatGroup)
  const deleteChatGroup = useUi((s) => s.deleteChatGroup)
  const moveChatToGroup = useUi((s) => s.moveChatToGroup)
  const toggleChatGroupCollapsed = useUi((s) => s.toggleChatGroupCollapsed)

  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  const [menuChat, setMenuChat] = useState<ChatDTO | null>(null)
  const [menuGroup, setMenuGroup] = useState<{ group: ChatGroupDTO; x: number; y: number } | null>(null)
  const [ungroupedCollapsed, setUngroupedCollapsed] = useState(false)
  const [bulkMode, setBulkMode] = useState(false)
  const [selectedJids, setSelectedJids] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [editInfo, setEditInfo] = useState<{
    chat: ChatDTO
    uid: string
    contactId: string
    phone: string
    profile: ContactProfile | null
    defaultNickName: string
    defaultRemarkName: string
  } | null>(null)

  const archivedCount = useMemo(() => chats.filter((c) => c.archived).length, [chats])

  const isGroupChat = (c: ChatDTO) => c.type === 'group' || jidIsGroup(c.jid)
  const isSavedContactChat = (c: ChatDTO) => {
    if (c.type !== 'dm' || isGroupChat(c)) return false
    return !!String(db.resolveContact(c.jid)?.name || '').trim()
  }
  const isStrangerChat = (c: ChatDTO) => c.type === 'dm' && !isGroupChat(c) && !isSavedContactChat(c)

  const scopeChats = useMemo(
    () => chats.filter((c) => c.type !== 'status' && (showArchived ? !!c.archived : !c.archived)),
    [chats, showArchived],
  )

  /** Address-book contacts without a conversation, listed by the "联系人" tab (click to start chatting). */
  const contactOnly = useMemo(() => {
    if (filter !== 'contacts' || showArchived) return [] as ContactDTO[]
    const q = search.trim().toLowerCase()
    const listed = new Set(scopeChats.map((c) => c.jid))
    const seen = new Set<string>()
    const out: ContactDTO[] = []
    for (const c of contacts) {
      const name = String(c.name || '').trim()
      if (!name || !c.jid || jidIsGroup(c.jid)) continue
      if (listed.has(c.jid) || (c.lid && listed.has(c.lid)) || (c.phone && listed.has(`${c.phone}@s.whatsapp.net`))) continue
      const key = c.phone || c.jid
      if (seen.has(key)) continue
      seen.add(key)
      if (q && !name.toLowerCase().includes(q) && !(c.phone || '').includes(q) && !(c.notify || '').toLowerCase().includes(q)) continue
      out.push(c)
    }
    return out.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'))
  }, [filter, showArchived, contacts, scopeChats, search])

  const filterCounts = useMemo(() => {
    return {
      all: scopeChats.length,
      unread: scopeChats.filter((c) => c.unread > 0).length,
      groups: scopeChats.filter((c) => c.type === 'group' || jidIsGroup(c.jid)).length,
      contacts: scopeChats.filter(isSavedContactChat).length + contactOnly.length,
      strangers: scopeChats.filter(isStrangerChat).length,
    }
  }, [scopeChats, contacts, contactOnly])

  const visibleChats = useMemo(() => {
    const q = search.trim().toLowerCase()
    let list = chats.filter((c) => {
      if (c.type === 'status') return false
      if (showArchived ? !c.archived : !!c.archived) return false
      if (filter === 'unread' && !c.unread) return false
      if (filter === 'groups' && !(c.type === 'group' || jidIsGroup(c.jid))) return false
      if (filter === 'contacts' && !isSavedContactChat(c)) return false
      if (filter === 'strangers' && !isStrangerChat(c)) return false
      if (q) {
        const name = chatDisplayName(c).toLowerCase()
        const preview = (c.lastMsgText || '').toLowerCase()
        const phone = (c.phone || '').toLowerCase()
        const remark = (db.resolveContact(c.jid)?.name || '').toLowerCase()
        if (!name.includes(q) && !preview.includes(q) && !phone.includes(q) && !remark.includes(q)) return false
      }
      return true
    })
    list = list.slice().sort((a, b) => {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1
      return (b.lastMsgAt || 0) - (a.lastMsgAt || 0)
    })
    return list
  }, [chats, search, filter, showArchived, contacts])

  const openChatByJid = useUi((s) => s.openChatByJid)

  const groupedChats = useMemo(() => {
    const byGroup = new Map<string, ChatDTO[]>()
    for (const g of chatGroups) byGroup.set(g.id, [])
    const ungrouped: ChatDTO[] = []
    for (const c of visibleChats) {
      const gid = c.customGroupId
      if (gid && byGroup.has(gid)) byGroup.get(gid)!.push(c)
      else ungrouped.push(c)
    }
    return { byGroup, ungrouped }
  }, [visibleChats, chatGroups])

  const selectedChats = useMemo(() => chats.filter((c) => selectedJids.has(c.jid)), [chats, selectedJids])

  useEffect(() => {
    setSelectedJids((prev) => {
      if (!prev.size) return prev
      const valid = new Set(chats.map((c) => c.jid))
      const next = new Set([...prev].filter((j) => valid.has(j)))
      return next.size === prev.size ? prev : next
    })
  }, [chats])

  const toggleSelectChat = (jid: string) => {
    setSelectedJids((prev) => {
      const next = new Set(prev)
      if (next.has(jid)) next.delete(jid)
      else next.add(jid)
      return next
    })
  }

  const exitBulk = () => {
    setBulkMode(false)
    setSelectedJids(new Set())
  }

  const myStatusGroup = useMemo(() => statusGroups.find((g) => g.items.some((it) => it.fromMe)) || null, [statusGroups])
  const otherStatusGroups = useMemo(() => statusGroups.filter((g) => !g.items.some((it) => it.fromMe)), [statusGroups])

  const openChatMenu = (e: React.MouseEvent, chat: ChatDTO) => {
    e.preventDefault()
    e.stopPropagation()
    setMenuGroup(null)
    setMenuChat(chat)
    setMenuAt({ x: e.clientX, y: e.clientY })
  }

  const openGroupMenu = (e: React.MouseEvent, group: ChatGroupDTO) => {
    e.preventDefault()
    e.stopPropagation()
    setMenuChat(null)
    setMenuAt(null)
    setMenuGroup({ group, x: e.clientX, y: e.clientY })
  }

  const runAction = async (fn: () => Promise<any>) => {
    try {
      await fn()
    } catch (err: any) {
      toast(err?.message || String(err), 'error')
    }
  }

  const editRemark = async (chat: ChatDTO) => {
    const raw = prompt('编辑备注（会话显示名称）', chatDisplayName(chat))
    if (raw === null) return
    const v = raw.trim()
    if (!v) {
      toast('备注不能为空', 'error')
      return
    }
    try {
      if (chat.type === 'dm' && !jidIsGroup(chat.jid)) {
        // For direct chats the remark is the contact's address-book name, so it
        // is pushed to the phone (app-state sync) as well; the local contact and
        // chat follow automatically. Group remarks stay local.
        const result = await wa.setContactRemark(chat.jid, v)
        await db.updateChat(chat.jid, { name: v })
        toast(
          result.synced ? '备注已更新，并已同步到手机通讯录' : `备注已更新（未同步到手机：${result.error || '同步失败'}）`,
          result.synced ? 'success' : 'info',
        )
      } else {
        await db.updateChat(chat.jid, { name: v })
        toast('备注已更新', 'success')
      }
      // Sync the remark to the backend contact profile without blocking the UI.
      if (chat.type === 'dm' && !jidIsGroup(chat.jid)) {
        void (async () => {
          try {
            const snap: any = wa.getSnapshot?.() || {}
            const uid = accountUidFromMe(snap.me || useUi.getState().me)
            const c = db.getContact(chat.jid)
            const contactId = contactIdFromJid(chat.jid, c?.phone || chat.phone)
            if (!uid || !contactId) return
            const existing = await fetchContactProfile(uid, contactId)
            await saveContactProfile(uid, contactId, {
              Uid: uid,
              ContactId: contactId,
              NickName: existing?.NickName || c?.notify || '',
              Remark: {
                NickName: v,
                Age: existing?.Remark?.Age ?? null,
                Gender: existing?.Remark?.Gender || '',
                Region: existing?.Remark?.Region || '',
                Note: existing?.Remark?.Note || '',
                Extra: existing?.Remark?.Extra || {},
              },
              Groups: existing?.Groups || [],
            })
          } catch (err) {
            console.warn('[contact] sync remark to backend failed', err)
          }
        })()
      }
    } catch (err: any) {
      toast(err?.message || '更新备注失败', 'error')
    }
  }

  const openEditInfo = async (chat: ChatDTO) => {
    try {
      const snap: any = wa.getSnapshot?.() || {}
      const uid = accountUidFromMe(snap.me || useUi.getState().me)
      const contact = db.getContact(chat.jid)
      const phone = contact?.phone || chat.phone || (chat.jid.endsWith('@s.whatsapp.net') ? jidUser(chat.jid) : '')
      const contactId = contactIdFromJid(chat.jid, phone)
      if (!uid || !contactId) {
        toast('缺少账号或联系人标识，请稍后重试', 'error')
        return
      }
      let profile: ContactProfile | null = null
      try {
        profile = await fetchContactProfile(uid, contactId)
      } catch (err) {
        console.warn('[contact] load profile failed', err)
      }
      setEditInfo({
        chat,
        uid,
        contactId,
        phone: phone || contactId,
        profile,
        defaultNickName: contact?.notify || chatDisplayName(chat),
        defaultRemarkName: contact?.name || '',
      })
    } catch (err: any) {
      toast(err?.message || '加载联系人信息失败', 'error')
    }
  }

  const handleInfoSaved = async (saved: ContactProfile) => {
    const chat = editInfo?.chat
    setEditInfo(null)
    toast('联系人信息已保存', 'success')
    if (!chat) return
    const remarkNick = String(saved.Remark?.NickName || '').trim()
    if (remarkNick && remarkNick !== String(db.resolveContact(chat.jid)?.name || '')) {
      try {
        if (chat.type === 'dm' && !jidIsGroup(chat.jid)) {
          // push the new remark to the phone's address book too
          await wa.setContactRemark(chat.jid, remarkNick)
        } else {
          const c = db.getContact(chat.jid)
          await db.upsertContact({ jid: c?.jid || chat.jid, lid: c?.lid, phone: c?.phone || chat.phone, name: remarkNick })
        }
        await db.updateChat(chat.jid, { name: remarkNick })
        await useUi.getState().refreshChats()
      } catch {
        // local name sync is best effort
      }
    }
  }

  const promptNewGroup = async (moveChatJid?: string) => {
    const raw = prompt('新建分组名称')
    if (raw === null) return
    const name = raw.trim()
    if (!name) {
      toast('分组名称不能为空', 'error')
      return
    }
    const g = await createChatGroup(name)
    if (!g) return
    if (moveChatJid) {
      await moveChatToGroup(moveChatJid, g.id)
      toast(`已移动到「${g.name}」`, 'success')
    } else {
      toast(`已创建分组「${g.name}」`, 'success')
    }
  }

  const groupMenuItems = (group: ChatGroupDTO): MenuItem[] => [
    {
      label: '重命名分组',
      icon: <Pencil size={16} />,
      onClick: () => {
        const raw = prompt('重命名分组', group.name)
        if (raw === null) return
        const name = raw.trim()
        if (!name || name === group.name) return
        void renameChatGroup(group.id, name)
      },
    },
    {
      label: group.collapsed ? '展开分组' : '折叠分组',
      icon: <Folder size={16} />,
      onClick: () => void toggleChatGroupCollapsed(group.id),
    },
    { divider: true },
    {
      label: '删除分组',
      icon: <Trash2 size={16} />,
      danger: true,
      onClick: () => {
        if (confirm(`删除分组「${group.name}」？分组内的会话将移到「未分组」`)) void deleteChatGroup(group.id)
      },
    },
    { divider: true },
    { label: '+ 新建分组', icon: <FolderPlus size={16} />, onClick: () => void promptNewGroup() },
  ]

  // ---- batch operations ----
  const runBulk = async (
    label: string,
    fn: (chat: ChatDTO) => Promise<any>,
    opts: { confirmText?: string; filter?: (c: ChatDTO) => boolean } = {},
  ) => {
    if (bulkBusy) return
    const targets = selectedChats.filter((c) => !opts.filter || opts.filter(c))
    if (!targets.length) {
      toast('请先选择会话', 'info')
      return
    }
    if (opts.confirmText && !confirm(opts.confirmText)) return
    setBulkBusy(true)
    let ok = 0
    const failures: string[] = []
    for (const c of targets) {
      try {
        await fn(c)
        ok++
      } catch (err: any) {
        failures.push(`${chatDisplayName(c)}: ${err?.message || err}`)
      }
    }
    setBulkBusy(false)
    const skipped = selectedChats.length - targets.length
    if (failures.length) console.warn(`[bulk] ${label} failed`, failures.slice(0, 5))
    toast(
      `${label}：成功 ${ok}${failures.length ? `，失败 ${failures.length}` : ''}${skipped > 0 ? `，跳过 ${skipped}` : ''}`,
      failures.length && !ok ? 'error' : 'success',
    )
  }

  const chatMenuItems = (chat: ChatDTO): MenuItem[] => {
    const items: MenuItem[] = []
    items.push({ label: '编辑备注', icon: <Pencil size={16} />, onClick: () => void editRemark(chat) })
    if (!isGroupChat(chat)) {
      items.push({ label: '编辑信息', icon: <Contact size={16} />, onClick: () => void openEditInfo(chat) })
    }
    items.push({
      label: chat.pinned ? '取消置顶' : '置顶聊天',
      icon: chat.pinned ? <PinOff size={16} /> : <Pin size={16} />,
      onClick: () => void runAction(() => wa.chatModify(chat.jid, chat.pinned ? 'unpin' : 'pin')),
    })
    if (chat.mutedUntil && chat.mutedUntil > Date.now()) {
      items.push({ label: '取消静音', icon: <Bell size={16} />, onClick: () => void runAction(() => wa.chatModify(chat.jid, 'unmute')) })
    } else {
      items.push({ label: '静音 8 小时', icon: <BellOff size={16} />, onClick: () => void runAction(() => wa.muteChat(chat.jid, 8 * 3600 * 1000)) })
      items.push({ label: '静音 1 周', icon: <BellOff size={16} />, onClick: () => void runAction(() => wa.muteChat(chat.jid, 7 * 86400 * 1000)) })
      items.push({ label: '静音 1 年', icon: <BellOff size={16} />, onClick: () => void runAction(() => wa.muteChat(chat.jid, 365 * 86400 * 1000)) })
    }
    items.push({
      label: chat.archived ? '取消归档' : '归档聊天',
      icon: chat.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />,
      onClick: () => void runAction(() => wa.chatModify(chat.jid, chat.archived ? 'unarchive' : 'archive')),
    })
    items.push({
      label: chat.unread ? '标为已读' : '标为未读',
      icon: chat.unread ? <CheckCheck size={16} /> : <Circle size={16} />,
      onClick: () => void runAction(() => (chat.unread ? wa.markRead(chat.jid) : wa.chatModify(chat.jid, 'unread'))),
    })
    if (!isGroupChat(chat)) {
      const isBlocked = !!chat.blocked || blocked.includes(chat.jid)
      items.push({
        label: isBlocked ? '取消拉黑' : '拉黑',
        icon: <Ban size={16} />,
        danger: !isBlocked,
        onClick: () =>
          void runAction(async () => {
            await wa.blockContact(chat.jid, !isBlocked)
            toast(isBlocked ? '已取消拉黑' : '已拉黑', 'success')
          }),
      })
    }
    items.push({ divider: true })
    for (const g of chatGroups) {
      items.push({
        label: `移到「${g.name}」`,
        icon: <FolderInput size={16} />,
        onClick: () => void moveChatToGroup(chat.jid, g.id),
      })
    }
    if (chat.customGroupId) {
      items.push({ label: '移除分组', icon: <FolderMinus size={16} />, onClick: () => void moveChatToGroup(chat.jid, null) })
    }
    items.push({ divider: true })
    items.push({ label: '+ 新建分组', icon: <FolderPlus size={16} />, onClick: () => void promptNewGroup(chat.jid) })
    items.push({ divider: true })
    items.push({
      label: '清空聊天',
      icon: <Eraser size={16} />,
      onClick: () => {
        if (confirm(`清空与「${chatDisplayName(chat)}」的聊天记录？`)) void runAction(() => wa.chatModify(chat.jid, 'clear'))
      },
    })
    items.push({
      label: '删除聊天',
      icon: <Trash2 size={16} />,
      danger: true,
      onClick: () => {
        if (confirm(`删除与「${chatDisplayName(chat)}」的聊天？`)) void runAction(() => wa.chatModify(chat.jid, 'delete'))
      },
    })
    return items
  }

  const headerMenu = (): MenuItem[] => [
    { label: '新建聊天', icon: <MessageCircle size={16} />, onClick: () => setModal({ type: 'newChat' }) },
    { label: '新建群组', icon: <Users size={16} />, onClick: () => setModal({ type: 'newGroup' }) },
    { label: '加入群组', icon: <UserPlus size={16} />, onClick: () => setModal({ type: 'joinGroup' }) },
    { label: '新建分组', icon: <FolderPlus size={16} />, onClick: () => void promptNewGroup() },
    { label: '批量管理会话', icon: <CheckCheck size={16} />, onClick: () => { setBulkMode(true); setSelectedJids(new Set()) } },
    { label: '统计面板', icon: <BarChart3 size={16} />, onClick: () => setModal({ type: 'stats' }) },
    { label: '批量添加联系人', icon: <Contact size={16} />, onClick: () => setModal({ type: 'batchContacts' }) },
    { label: '批量群发', icon: <Megaphone size={16} />, onClick: () => setModal({ type: 'broadcast' }) },
    { divider: true },
    { label: '设置', icon: <Settings size={16} />, onClick: () => setModal({ type: 'settings' }) },
    { divider: true },
    {
      label: '退出当前账号',
      icon: <LogOut size={16} />,
      danger: true,
      onClick: () => {
        if (confirm('退出当前 WhatsApp 账号？本地聊天数据将被清除，可稍后在账号管理中重新扫码登录。')) {
          if (activeAccountId) void logoutAccount(activeAccountId)
        }
      },
    },
  ]

  const openOwnStatus = () => {
    if (myStatusGroup && myStatusGroup.items.length) {
      openStatusViewer(statusGroups, statusGroups.indexOf(myStatusGroup), 0)
    } else {
      setModal({ type: 'statusComposer' })
    }
  }

  const connected = conn.status === 'connected'

  const renderChatRow = (chat: ChatDTO) => (
    <ChatListItem
      key={chat.jid}
      chat={chat}
      active={chat.jid === activeChatJid}
      selectable={bulkMode}
      selected={selectedJids.has(chat.jid)}
      onClick={() => {
        if (bulkMode) toggleSelectChat(chat.jid)
        else void selectChat(chat.jid)
      }}
      onContextMenu={(e) => openChatMenu(e, chat)}
    />
  )

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {/* Header */}
      <header className="shrink-0 px-5 pb-2 pt-5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-[10.5px] font-medium uppercase tracking-[0.2em] text-[var(--text-muted)]">
              {activeAccountRecord
                ? `当前账号 · ${accountTitle(activeAccountRecord)}`
                : me?.name
                  ? `当前账号 · ${me.name}`
                  : me?.phone
                    ? `当前账号 · +${me.phone}`
                    : 'Local messenger lab'}
            </div>
            <h1 className="mt-1.5 text-[30px] font-semibold leading-none tracking-tight">消息</h1>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setModal({ type: 'newChat' })}
              title="新建聊天"
              aria-label="新建聊天"
              className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
            >
              <Plus size={20} />
            </button>
            <span data-tour="stats-btn" className="inline-flex">
              <IconBtn title="统计面板" onClick={() => setModal({ type: 'stats' })}>
                <BarChart3 size={19} />
              </IconBtn>
            </span>
            <span data-tour="bulk-btn" className="inline-flex">
              <IconBtn
                title={bulkMode ? '退出批量管理' : '批量管理会话'}
                onClick={() => {
                  setMenuGroup(null)
                  if (bulkMode) {
                    exitBulk()
                  } else {
                    setBulkMode(true)
                    setSelectedJids(new Set())
                  }
                }}
                active={bulkMode}
              >
                <CheckCheck size={19} />
              </IconBtn>
            </span>
            <span data-tour="chat-menu" className="inline-flex">
              <IconBtn
                title="菜单"
                onClick={(e) => {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  setMenuChat(null)
                  setMenuGroup(null)
                  setMenuAt({ x: r.right - 210, y: r.bottom + 4 })
                }}
              >
                <MoreVertical size={19} />
              </IconBtn>
            </span>
          </div>
        </div>
        <div className="relative mt-4">
          <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索会话和消息"
            className="h-11 w-full rounded-xl bg-[var(--bg-input)] pl-10 pr-8 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
              aria-label="清除搜索"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <div data-tour="filters" className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {(
            [
              { key: 'all', label: '全部', help: '显示全部未归档会话' },
              { key: 'unread', label: '未读', help: '仅显示有未读消息的会话' },
              { key: 'groups', label: '群组', help: '仅显示群组会话' },
              { key: 'contacts', label: '联系人', help: '仅显示已保存联系人的会话' },
              { key: 'strangers', label: '陌生人', help: '仅显示未保存联系人的会话（非联系人）' },
            ] as const
          ).map(({ key, label, help }) => {
            const count = filterCounts[key]
            return (
              <div key={key} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setFilter(key)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] transition-colors',
                    filter === key
                      ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-2)]'
                      : 'bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:bg-[var(--bg-active)]',
                  )}
                >
                  {label}
                  <span
                    className={cn(
                      'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-semibold leading-none',
                      key === 'unread' && count > 0
                        ? 'bg-[#10b981] text-white'
                        : filter === key
                          ? 'bg-[var(--accent)]/20 text-[var(--accent-2)]'
                          : 'bg-[var(--bg-active)] text-[var(--text-secondary)]',
                    )}
                  >
                    {count}
                  </span>
                </button>
                <Tooltip content={help}>
                  <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-muted)]">
                    <CircleHelp size={11} />
                  </span>
                </Tooltip>
              </div>
            )
          })}
        </div>
      </header>

      {/* batch operations toolbar */}
      {bulkMode && (
        <div className="mx-3 mb-2 shrink-0 rounded-xl border border-[var(--border-color)] bg-[var(--bg-panel)] p-2.5 shadow-sm">
          <div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-1.5 text-[12.5px]">
              <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[var(--accent)] px-1.5 text-[11px] font-semibold tabular-nums text-white">
                {selectedChats.length}
              </span>
              <span className="font-medium">已选会话</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Tooltip content="选择当前列表筛选结果中显示的全部会话（已归档或被筛选排除的不会选中）">
                <button
                  type="button"
                  onClick={() => setSelectedJids(new Set(visibleChats.map((c) => c.jid)))}
                  disabled={bulkBusy || visibleChats.length === 0}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] shadow-sm transition hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)] active:scale-[0.98] disabled:cursor-not-allowed disabled:pointer-events-none disabled:opacity-50"
                >
                  <ListChecks size={13} className="text-[var(--accent-2)]" /> 全选
                </button>
              </Tooltip>
              <Tooltip content="取消选择所有已选中的会话">
                <button
                  type="button"
                  onClick={() => setSelectedJids(new Set())}
                  disabled={bulkBusy || selectedChats.length === 0}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] shadow-sm transition hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)] active:scale-[0.98] disabled:cursor-not-allowed disabled:pointer-events-none disabled:opacity-50"
                >
                  <Eraser size={13} className="text-[var(--text-secondary)]" /> 清空
                </button>
              </Tooltip>
              <Tooltip content="退出批量管理模式并保留当前筛选条件">
                <button
                  type="button"
                  onClick={exitBulk}
                  disabled={bulkBusy}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-2.5 text-[12px] font-medium text-white shadow-sm transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
                >
                  <Check size={13} /> 完成
                </button>
              </Tooltip>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                {
                  label: '标为已读',
                  icon: <MailOpen size={13} />,
                  tip: '将所选会话全部标记为已读，并向对方发送已读回执',
                  run: () => void runBulk('标为已读', (c) => wa.markRead(c.jid)),
                },
                {
                  label: '标为未读',
                  icon: <Circle size={13} />,
                  tip: '将所选会话标记为未读（仅本地显示未读标记）',
                  run: () => void runBulk('标为未读', (c) => wa.chatModify(c.jid, 'unread')),
                },
                {
                  label: '静音 8 小时',
                  icon: <BellOff size={13} />,
                  tip: '将所选会话静音 8 小时，期间不播放提示音、不弹桌面通知',
                  run: () => void runBulk('静音', (c) => wa.muteChat(c.jid, 8 * 3600 * 1000)),
                },
                {
                  label: '静音 1 周',
                  icon: <BellOff size={13} />,
                  tip: '将所选会话静音 1 周，期间不播放提示音、不弹桌面通知',
                  run: () => void runBulk('静音', (c) => wa.muteChat(c.jid, 7 * 86400 * 1000)),
                },
                {
                  label: '取消静音',
                  icon: <Bell size={13} />,
                  tip: '取消所选会话的静音状态，恢复提示音与通知',
                  run: () => void runBulk('取消静音', (c) => wa.chatModify(c.jid, 'unmute')),
                },
                {
                  label: '归档',
                  icon: <Archive size={13} />,
                  tip: '将所选会话归档到「已归档」，不再显示在最近消息列表',
                  run: () => void runBulk('归档', (c) => wa.chatModify(c.jid, 'archive')),
                },
                {
                  label: '取消归档',
                  icon: <ArchiveRestore size={13} />,
                  tip: '将所选会话从「已归档」恢复到最近消息列表',
                  run: () => void runBulk('取消归档', (c) => wa.chatModify(c.jid, 'unarchive')),
                },
                {
                  label: '拉黑',
                  icon: <UserX size={13} />,
                  tip: '拉黑所选单聊联系人（群组会话自动跳过）',
                  run: () => void runBulk('拉黑', (c) => wa.blockContact(c.jid, true), { filter: (c) => c.type === 'dm' }),
                },
                {
                  label: '取消拉黑',
                  icon: <UserCheck size={13} />,
                  tip: '取消拉黑所选单聊联系人（群组会话自动跳过）',
                  run: () => void runBulk('取消拉黑', (c) => wa.blockContact(c.jid, false), { filter: (c) => c.type === 'dm' }),
                },
                {
                  label: '移出分组',
                  icon: <FolderMinus size={13} />,
                  tip: '将所选会话从自定义分组中移除，回到「未分组」',
                  run: () => void runBulk('移出分组', (c) => moveChatToGroup(c.jid, null), { filter: (c) => !!c.customGroupId }),
                },
                {
                  label: '删除会话',
                  icon: <Trash2 size={13} />,
                  tip: '删除所选会话及其聊天记录（会先弹窗确认，不可恢复）',
                  danger: true,
                  run: () =>
                    void runBulk('删除会话', (c) => wa.chatModify(c.jid, 'delete'), {
                      confirmText: `删除选中的 ${selectedChats.length} 个会话？`,
                    }),
                },
              ] as Array<{ label: string; icon: React.ReactNode; tip: string; danger?: boolean; run: () => void }>
            ).map((a) => (
              <Tooltip key={a.label} content={a.tip} className="w-full">
                <button
                  type="button"
                  onClick={a.run}
                  disabled={bulkBusy || selectedChats.length === 0}
                  className={cn(
                    'inline-flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg border px-2 text-left text-[11.5px] font-medium shadow-sm transition active:scale-[0.98] disabled:cursor-not-allowed disabled:pointer-events-none disabled:opacity-50',
                    a.danger
                      ? 'border-[var(--danger)]/45 bg-red-500/10 text-[var(--danger)] hover:bg-red-500/15'
                      : 'border-[var(--border-strong)] bg-[var(--bg-input)] text-[var(--text-primary)] hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)]',
                  )}
                >
                  <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center', a.danger ? 'text-[var(--danger)]' : 'text-[var(--accent-2)]')}>
                    {a.icon}
                  </span>
                  <span className="truncate">{a.label}</span>
                </button>
              </Tooltip>
            ))}
            <Tooltip
              className="w-full"
              content={chatGroups.length ? '将所选会话移入指定的自定义分组' : '还没有自定义分组，可先右键会话选择「+ 新建分组」'}
            >
              <div className="relative flex h-8 w-full items-center">
                <FolderInput size={13} className="pointer-events-none absolute left-2 z-10 text-[var(--accent-2)]" />
                <select
                  value=""
                  disabled={bulkBusy || selectedChats.length === 0 || chatGroups.length === 0}
                  onChange={(e) => {
                    const gid = e.target.value
                    if (gid) void runBulk('移入分组', (c) => moveChatToGroup(c.jid, gid))
                  }}
                  className="h-8 w-full appearance-none truncate rounded-lg border border-[var(--border-strong)] bg-[var(--bg-input)] pl-7 pr-6 text-[11.5px] font-medium text-[var(--text-primary)] shadow-sm outline-none transition hover:border-[var(--accent)]/50 disabled:cursor-not-allowed disabled:pointer-events-none disabled:opacity-50"
                >
                  <option value="">移入分组…</option>
                  {chatGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
                <ChevronDown size={13} className="pointer-events-none absolute right-2 z-10 text-[var(--text-secondary)]" />
              </div>
            </Tooltip>
          </div>
        </div>
      )}

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto pb-2">
        {showArchived ? (
          <div className="flex items-center gap-2 px-4 py-2">
            <IconBtn title="返回" onClick={() => setShowArchived(false)}>
              <ChevronLeft size={20} />
            </IconBtn>
            <span className="text-sm font-medium text-[var(--accent-2)]">已归档</span>
            <span className="text-xs text-[var(--text-secondary)]">{archivedCount}</span>
          </div>
        ) : (
          <>
            {archivedCount > 0 && (
              <button
                type="button"
                onClick={() => setShowArchived(true)}
                className="mx-3 mb-1 flex w-[calc(100%-24px)] items-center gap-3 rounded-2xl px-3 py-2.5 text-left hover:bg-[var(--bg-hover)]"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-header)] text-[var(--icon)]">
                  <Archive size={18} />
                </span>
                <span className="flex-1 text-[13.5px] font-medium">已归档</span>
                <span className="text-[12.5px] text-[var(--accent-2)]">{archivedCount}</span>
              </button>
            )}

            {/* Status strip */}
            <div className="py-2">
              <div className="scroll-thin flex gap-3.5 overflow-x-auto px-4">
                <div className="flex w-[64px] shrink-0 flex-col items-center gap-1">
                  <div className="relative">
                    <Avatar
                      jid={me?.jid}
                      name={me?.name || me?.phone}
                      url={me?.avatar}
                      size={50}
                      onClick={openOwnStatus}
                      ring={myStatusGroup && !myStatusGroup.viewed ? 'unseen' : 'seen'}
                    />
                    <button
                      type="button"
                      onClick={() => setModal({ type: 'statusComposer' })}
                      className="absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-[var(--bg-panel)] bg-[var(--accent)] text-white"
                      title="发布状态"
                    >
                      <Plus size={12} strokeWidth={3} />
                    </button>
                  </div>
                  <span className="w-full truncate text-center text-[11px] text-[var(--text-secondary)]">我的状态</span>
                </div>
                {otherStatusGroups.map((g) => {
                  const gi = statusGroups.indexOf(g)
                  return (
                    <button key={g.sender} type="button" onClick={() => openStatusViewer(statusGroups, gi, 0)} className="flex w-[64px] shrink-0 flex-col items-center gap-1">
                      <Avatar jid={g.sender} name={g.senderName} url={g.avatar} size={50} ring={g.viewed ? 'seen' : 'unseen'} />
                      <span className="w-full truncate text-center text-[11px] text-[var(--text-secondary)]">{g.senderName || formatPhone(g.sender)}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          </>
        )}

        {/* Recent chats header */}
        {!showArchived && (
          <div className="flex items-center justify-between px-4 pb-2 pt-1">
            <span className="text-[12.5px] text-[var(--text-secondary)]">最近消息</span>
            <span className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
              {connected ? (
                <>
                  <span className="h-1.5 w-1.5 rounded-full bg-[#10b981]" /> 实时
                </>
              ) : conn.status === 'connecting' ? (
                <>
                  <Loader2 size={11} className="animate-spin" /> 连接中…
                </>
              ) : (
                <>
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" /> 离线
                </>
              )}
            </span>
          </div>
        )}

        {/* Chats (grouped when custom groups exist) */}
        {chatGroups.length > 0 ? (
          <div className="px-2 pb-2">
            {chatGroups.map((g) => {
              const list = groupedChats.byGroup.get(g.id) || []
              return (
                <div key={g.id} className="mb-1">
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => void toggleChatGroupCollapsed(g.id)}
                    onContextMenu={(e) => openGroupMenu(e, g)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void toggleChatGroupCollapsed(g.id)
                    }}
                    className="flex cursor-pointer select-none items-center gap-1.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    {g.collapsed ? (
                      <ChevronRight size={15} className="shrink-0 text-[var(--text-secondary)]" />
                    ) : (
                      <ChevronDown size={15} className="shrink-0 text-[var(--text-secondary)]" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text-primary)]">{g.name}</span>
                    <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--text-secondary)]">{list.length}</span>
                  </div>
                  {!g.collapsed &&
                    (list.length > 0 ? (
                      <ul className="space-y-0.5">{list.map(renderChatRow)}</ul>
                    ) : (
                      <div className="px-8 py-1.5 text-[12px] text-[var(--text-muted)]">空分组</div>
                    ))}
                </div>
              )
            })}
            {groupedChats.ungrouped.length > 0 && (
              <div className="mb-1">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setUngroupedCollapsed((v) => !v)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setUngroupedCollapsed((v) => !v)
                  }}
                  className="flex cursor-pointer select-none items-center gap-1.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  {ungroupedCollapsed ? (
                    <ChevronRight size={15} className="shrink-0 text-[var(--text-secondary)]" />
                  ) : (
                    <ChevronDown size={15} className="shrink-0 text-[var(--text-secondary)]" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text-secondary)]">未分组</span>
                  <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--text-secondary)]">{groupedChats.ungrouped.length}</span>
                </div>
                {!ungroupedCollapsed && <ul className="space-y-0.5">{groupedChats.ungrouped.map(renderChatRow)}</ul>}
              </div>
            )}
            {contactOnly.length > 0 && (
              <div className="mb-1">
                <div className="px-2 py-2 text-[13px] font-medium text-[var(--text-secondary)]">通讯录联系人</div>
                <ul className="space-y-0.5">
                  {contactOnly.map((c) => (
                    <ContactRow key={c.jid} contact={c} active={c.jid === activeChatJid} onClick={() => void openChatByJid(c.jid)} />
                  ))}
                </ul>
              </div>
            )}
            <button
              type="button"
              onClick={() => void promptNewGroup()}
              className="mt-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-[12.5px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <FolderPlus size={15} /> 新建分组
            </button>
          </div>
        ) : visibleChats.length === 0 && contactOnly.length === 0 ? (
          <div className="mx-2 flex flex-col items-center rounded-2xl border border-dashed border-[var(--border-strong)] px-6 py-10 text-center text-[13px] text-[var(--text-secondary)]">
            <MessageCircle size={30} className="mb-2.5 opacity-40" />
            {search
              ? '没有匹配的会话'
              : showArchived
                ? '没有归档的会话'
                : filter === 'unread'
                  ? '没有未读消息'
                  : filter === 'contacts'
                    ? '没有已保存的联系人'
                    : filter === 'strangers'
                      ? '没有陌生人的会话'
                      : connected
                        ? '暂无会话，等待同步…'
                        : '正在连接并同步会话…'}
          </div>
        ) : (
          <ul className="space-y-0.5 px-2">
            {visibleChats.map(renderChatRow)}
            {contactOnly.map((c) => (
              <ContactRow
                key={c.jid}
                contact={c}
                active={c.jid === activeChatJid}
                onClick={() => void openChatByJid(c.jid)}
              />
            ))}
          </ul>
        )}
      </div>

      {/* Bottom: connection / version status bar (account card & add-device moved to the left rail) */}
      <div className="shrink-0 px-3 pb-3 pt-1">
        <AppStatusBar />
      </div>

      {editInfo && (
        <ContactProfileModal
          uid={editInfo.uid}
          contactId={editInfo.contactId}
          initial={editInfo.profile}
          defaultNickName={editInfo.defaultNickName}
          defaultRemarkName={editInfo.defaultRemarkName}
          defaultPhone={editInfo.phone}
          onClose={() => setEditInfo(null)}
          onSaved={(saved) => void handleInfoSaved(saved)}
        />
      )}
      {menuAt && (
        <ContextMenu
          x={menuAt.x}
          y={menuAt.y}
          items={menuChat ? chatMenuItems(menuChat) : headerMenu()}
          onClose={() => {
            setMenuAt(null)
            setMenuChat(null)
          }}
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
    </div>
  )
}

/** Address-book contact without a conversation yet (shown in the "联系人" tab). */
function ContactRow({ contact, active, onClick }: { contact: ContactDTO; active: boolean; onClick: () => void }) {
  const name = String(contact.name || '').trim() || contactDisplayName(contact)
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className={cn(
          'flex w-full items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition-colors',
          active ? 'border-[var(--accent)]/15 bg-[var(--accent-soft)]' : 'border-transparent hover:bg-[var(--bg-hover)]',
        )}
      >
        <Avatar jid={contact.jid} name={name} url={contact.avatar ?? undefined} size={46} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14.5px] font-medium text-[var(--text-primary)]">{name}</div>
          <div className="mt-0.5 truncate text-[12.5px] text-[var(--text-secondary)]">
            {contact.phone ? formatPhone(contact.phone) : contact.notify || '点击发起聊天'}
          </div>
        </div>
      </button>
    </li>
  )
}

function ChatListItem({
  chat,
  active,
  onClick,
  onContextMenu,
  selectable,
  selected,
}: {
  chat: ChatDTO
  active: boolean
  onClick: () => void
  onContextMenu: (e: React.MouseEvent) => void
  selectable?: boolean
  selected?: boolean
}) {
  const typing = useUi((s) => s.typing)
  const muted = !!chat.mutedUntil && chat.mutedUntil > Date.now()
  const isTyping = !!typing[chat.jid]
  const isGroup = jidIsGroup(chat.jid)

  let senderPrefix = ''
  if (chat.lastMsgFromMe) senderPrefix = '你: '
  else if (isGroup && chat.lastMsgSender) {
    const c = db.getContact(chat.lastMsgSender)
    const n = c ? contactDisplayName(c) : ''
    senderPrefix = n ? `${n.split(' ')[0]}: ` : ''
  }

  let preview = chat.lastMsgText || ''
  if (isTyping) {
    preview = '正在输入…'
    senderPrefix = ''
  }
  if (preview.length > 80) preview = preview.slice(0, 80) + '…'

  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        onContextMenu={onContextMenu}
        className={cn(
          'flex w-full items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition-colors',
          selectable && selected
            ? 'border-[var(--accent)]/30 bg-[var(--accent-soft)]'
            : active
              ? 'border-[var(--accent)]/15 bg-[var(--accent-soft)]'
              : 'border-transparent hover:bg-[var(--bg-hover)]',
        )}
      >
        {selectable && (
          <span
            className={cn(
              'flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors',
              selected ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border-strong)] bg-transparent',
            )}
          >
            {selected && <Check size={13} strokeWidth={3} />}
          </span>
        )}
        <Avatar jid={chat.jid} name={chatDisplayName(chat)} url={chat.avatar} size={46} group={isGroup} muted={muted} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[14.5px] font-medium text-[var(--text-primary)]">{chatDisplayName(chat)}</span>
            <span className={cn('shrink-0 text-[11px]', chat.unread ? 'font-medium text-[var(--accent-2)]' : 'text-[var(--text-muted)]')}>
              {formatChatTime(chat.lastMsgAt)}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <span className={cn('truncate text-[12.5px]', isTyping ? 'text-[var(--accent-2)]' : 'text-[var(--text-secondary)]')}>
              {senderPrefix}
              {preview || (chat.type === 'group' ? '点击查看群组' : '')}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {chat.pinned && <Pin size={12} className="rotate-45 text-[var(--text-secondary)]" />}
              {muted && <BellOff size={12} className="text-[var(--text-secondary)]" />}
              {chat.unread > 0 && (
                <span className={cn('flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-semibold', muted ? 'bg-[var(--text-muted)] text-white' : 'bg-[var(--accent)] text-white')}>
                  {chat.unread > 99 ? '99+' : chat.unread}
                </span>
              )}
            </span>
          </div>
        </div>
      </button>
    </li>
  )
}
