import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Search,
  Info,
  X,
  ChevronUp,
  ChevronDown,
  ArrowDown,
  Loader2,
  History,
  ShieldCheck,
  Star,
  Trash2,
  Forward,
  Copy,
  Download,
  CheckCheck,
  Megaphone,
  Lock,
  Ban,
  Pin,
  PinOff,
  UserCheck,
} from 'lucide-react'
import { useActiveChat, useUi } from '../../state/store'
import { db, contactDisplayName, chatDisplayName } from '../../protocol/db'
import { wa } from '../../protocol/client'
import { getGroupSendRestriction, isGroupAdmin } from '../../protocol/groupPermissions'
import { formatPhone, jidIsGroup, jidUser, previewText, jidPlaceholderLabel, peerPhoneLabel } from '../../protocol/normalize'
import type { ChatDTO, MessageDTO } from '../../protocol/types'
import { Avatar, IconBtn, Spinner, cn, copyText, formatDayLabel, formatLastSeen, sameDay } from '../common'
import { MessageBubble, SystemMessage } from './MessageBubble'
import { Composer, emitComposerFiles } from './Composer'

/** Messages rendered when a chat opens; older ones are appended in steps while scrolling up. */
const MESSAGE_WINDOW = 60
const MESSAGE_WINDOW_STEP = 100

export function ChatView() {
  const chat = useActiveChat()
  const messages = useUi((s) => s.messages)
  const messagesLoading = useUi((s) => s.messagesLoading)
  const conn = useUi((s) => s.conn)
  const me = useUi((s) => s.me)
  const groups = useUi((s) => s.groups)
  const presence = useUi((s) => s.presence)
  const typing = useUi((s) => s.typing)
  const chatSearch = useUi((s) => s.chatSearch)
  const setChatSearch = useUi((s) => s.setChatSearch)
  const infoPanel = useUi((s) => s.infoPanel)
  const setInfoPanel = useUi((s) => s.setInfoPanel)
  const selectChat = useUi((s) => s.selectChat)
  const scrollToMsgId = useUi((s) => s.scrollToMsgId)
  const flashMsgId = useUi((s) => s.flashMsgId)
  const jumpToMessage = useUi((s) => s.jumpToMessage)
  const toast = useUi((s) => s.toast)
  const activeAccountId = useUi((s) => s.activeAccountId)
  const reconnectAccount = useUi((s) => s.reconnectAccount)
  const setForwardMessages = useUi((s) => s.setForwardMessages)
  const loadMedia = useUi((s) => s.loadMedia)
  // long chats: the loaded part may not cover the whole chat in storage
  const olderAvailable = useUi((s) => s.olderAvailable)
  const newerAvailable = useUi((s) => s.newerAvailable)
  const olderCount = useUi((s) => s.olderCount)
  const newerCount = useUi((s) => s.newerCount)
  const newBelowCount = useUi((s) => s.newBelowCount)
  const storeLoadOlder = useUi((s) => s.loadOlderMessages)
  const storeLoadNewer = useUi((s) => s.loadNewerMessages)
  const jumpToRecent = useUi((s) => s.jumpToRecent)
  const searchChatMessages = useUi((s) => s.searchChatMessages)

  // multi-select messages
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  // re-render when the pinned message expires
  const [pinTick, setPinTick] = useState(0)

  const [searchOpen, setSearchOpen] = useState(false)
  const [searchIdx, setSearchIdx] = useState(0)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [atBottom, setAtBottom] = useState(true)
  const [hasNewBelow, setHasNewBelow] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const prevChatRef = useRef<string | null>(null)
  const prevCountRef = useRef(0)
  const prevLastIdRef = useRef<string | undefined>(undefined)
  const dragCounter = useRef(0)
  // Only a window of a long chat is rendered at once: the newest messages by
  // default, or a range around a jumped-to message; older/newer ones are
  // added on demand. Rendering thousands of bubbles at once freezes the page.
  const list = useMemo(() => messages.filter((m) => !m.deleted), [messages])
  // `rangeFrom`/`rangeTo` are message ids bounding the window (null = oldest / newest)
  const [rangeFrom, setRangeFrom] = useState<string | null>(null)
  const [rangeTo, setRangeTo] = useState<string | null>(null)
  const prevHeightRef = useRef(0)
  const hiddenBeforeRef = useRef(0)
  const olderLoadingRef = useRef(false)
  // scroll behaviour to apply once a ranged window has been reset to the newest messages
  const scrollAfterResetRef = useRef<ScrollBehavior | null>(null)
  // reveal more of the window once the page read from storage is in the list
  // (remembered with the list length it was requested at, so intermediate
  // renders of the same list do not consume it)
  const expandAfterLoadRef = useRef<{ dir: 'older' | 'newer'; listLen: number } | null>(null)

  const windowOf = useCallback(() => {
    const len = list.length
    const endIdx = rangeTo ? list.findIndex((m) => m.msgId === rangeTo) : len
    const to = endIdx < 0 ? len : endIdx
    let from = rangeFrom ? list.findIndex((m) => m.msgId === rangeFrom) : -1
    if (from < 0) from = Math.max(0, to - MESSAGE_WINDOW)
    return { from, to }
  }, [list, rangeFrom, rangeTo])

  const showOlder = useCallback(() => {
    const { from } = windowOf()
    if (from <= 0) return
    const el = listRef.current
    prevHeightRef.current = el ? el.scrollHeight : 0
    setRangeFrom(list[Math.max(0, from - MESSAGE_WINDOW_STEP)].msgId)
  }, [list, windowOf])

  const showNewer = useCallback(() => {
    const { to } = windowOf()
    const next = Math.min(list.length, to + MESSAGE_WINDOW_STEP)
    setRangeTo(next >= list.length ? null : list[next].msgId)
  }, [list, windowOf])
  const showOlderRef = useRef(showOlder)
  showOlderRef.current = showOlder
  const showNewerRef = useRef(showNewer)
  showNewerRef.current = showNewer

  /** The in-memory window reached the start of the loaded part: read the previous page from storage. */
  const loadOlderPage = useCallback(async () => {
    const el = listRef.current
    if (el) prevHeightRef.current = el.scrollHeight
    // keep the window on the same messages while older ones are prepended
    setRangeFrom(list[windowOf().from]?.msgId ?? null)
    expandAfterLoadRef.current = { dir: 'older', listLen: list.length }
    await storeLoadOlder()
  }, [list, windowOf, storeLoadOlder])

  /** The window reached the end of the loaded part with a gap to the newest messages. */
  const loadNewerPage = useCallback(async () => {
    expandAfterLoadRef.current = { dir: 'newer', listLen: list.length }
    await storeLoadNewer()
  }, [list, storeLoadNewer])

  useLayoutEffect(() => {
    const el = listRef.current
    const pending = scrollAfterResetRef.current
    if (pending) {
      scrollAfterResetRef.current = null
      if (pending === 'smooth') bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
      else if (el) el.scrollTop = el.scrollHeight
      return
    }
    // keep the viewport in place when older messages are prepended
    const prev = prevHeightRef.current
    if (el && prev) {
      prevHeightRef.current = 0
      el.scrollTop += el.scrollHeight - prev
    }
    // a page read from storage is in the list now: reveal its next slice
    const expand = expandAfterLoadRef.current
    if (expand && expand.listLen !== list.length && !messagesLoading) {
      expandAfterLoadRef.current = null
      if (expand.dir === 'older') showOlderRef.current()
      else showNewerRef.current()
    }
  }, [rangeFrom, rangeTo, list, messagesLoading])

  if (!chat) return null

  const isGroup = jidIsGroup(chat.jid)
  const group = isGroup ? groups[chat.jid] || db.getGroup(chat.jid) : undefined
  const sendRestriction = isGroup ? getGroupSendRestriction(group, me) : null
  const isConnected = conn.status === 'connected'
  const nowMs = Math.max(Date.now(), pinTick)
  const pinnedInfo = chat.pinnedMessage && (!chat.pinnedMessage.expiresAt || chat.pinnedMessage.expiresAt > nowMs) ? chat.pinnedMessage : null
  const pinnedMsg = pinnedInfo ? messages.find((m) => m.msgId === pinnedInfo.msgId) : undefined
  const pinnedPreview = (() => {
    if (!pinnedInfo) return ''
    if (!pinnedMsg) return '点击查看置顶消息'
    if (pinnedMsg.deleted) return '此消息已删除'
    if (pinnedMsg.content.type === 'system') return pinnedMsg.content.systemText || pinnedMsg.text || '系统消息'
    const base = previewText(pinnedMsg.content) || pinnedMsg.text || '[消息]'
    return pinnedMsg.revoked ? `${base}（已删除）` : base
  })()
  const isTyping = !!typing[chat.jid]
  const pres = presence[chat.jid]

  // ---- previews for rich header subtitle ----
  const subtitle = (() => {
    if (isGroup) {
      if (isTyping) return '正在输入…'
      if (group?.participants?.length) {
        const names = group.participants.slice(0, 3).map((p) => {
          if (p.jid === me?.jid || p.jid === me?.lid) return '你'
          const c = db.getContact(p.jid) || (p.lid ? db.getContact(p.lid) : undefined)
          return c?.name || c?.username || c?.verifiedName || p.name || p.notify || (/^\d+$/.test(p.phone || '') ? '' : p.phone || '') || contactDisplayName(c) || peerPhoneLabel(p.phone, p.jid) || jidPlaceholderLabel(p.jid)
        })
        return names.join('、') + (group.participants.length > 3 ? ` 等 ${group.participants.length} 人` : '')
      }
      return '群组'
    }
    if (isTyping) return '正在输入…'
    if (pres?.presence === 'available') return '在线'
    if (pres?.lastSeen) return formatLastSeen(pres.lastSeen)
    if (chat.about) return chat.about
    if (chat.type === 'newsletter') return '频道'
    return formatPhone(chat.phone || '') || '点击查看联系人信息'
  })()

  // search matches (whole chat in storage when only part of it is loaded)
  const [searchMatches, setSearchMatches] = useState<string[]>([])
  useEffect(() => {
    const q = chatSearch.trim().toLowerCase()
    if (!q) {
      setSearchMatches([])
      return
    }
    if (!olderAvailable && !newerAvailable) {
      setSearchMatches(messages.filter((m) => !m.deleted && (m.text || '').toLowerCase().includes(q)).map((m) => m.msgId))
      return
    }
    let cancelled = false
    searchChatMessages(q).then((ids) => { if (!cancelled) setSearchMatches(ids) }).catch(() => {})
    return () => {
      cancelled = true
    }
  }, [chatSearch, messages, olderAvailable, newerAvailable, searchChatMessages])

  const goSearch = useCallback(
    (dir: 1 | -1) => {
      if (!searchMatches.length) return
      const next = (searchIdx + dir + searchMatches.length) % searchMatches.length
      setSearchIdx(next)
      jumpToMessage(searchMatches[next])
    },
    [searchMatches, searchIdx, jumpToMessage],
  )

  useEffect(() => {
    setSearchIdx(0)
  }, [chatSearch])

  // ---- scroll management ----
  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = 'auto') => {
      const el = listRef.current
      if (!el) return
      setHasNewBelow(false)
      // the newest messages are meant: leave a range around an older message
      if (rangeFrom !== null || rangeTo !== null) {
        scrollAfterResetRef.current = behavior
        setRangeFrom(null)
        setRangeTo(null)
        return
      }
      if (behavior === 'smooth') {
        bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
      } else {
        el.scrollTop = el.scrollHeight
      }
    },
    [rangeFrom, rangeTo],
  )

  useLayoutEffect(() => {
    if (!listRef.current) return
    if (prevChatRef.current !== chat.jid) {
      prevChatRef.current = chat.jid
      prevCountRef.current = 0
      prevLastIdRef.current = undefined
      // jump to bottom after messages render
      requestAnimationFrame(() => scrollToBottom('auto'))
    }
  }, [chat.jid, messages.length, scrollToBottom])

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const live = messages.filter((m) => m.content.type !== 'system')
    const count = live.length
    const last = live[live.length - 1]
    if (count > prevCountRef.current) {
      const added = count - prevCountRef.current
      prevCountRef.current = count
      // an older page read from storage also grows the list; only a new last
      // message means something arrived
      const arrived = last?.msgId !== prevLastIdRef.current
      prevLastIdRef.current = last?.msgId
      // inside a range around an older message the list bottom is not the latest message
      const ranged = rangeFrom !== null || rangeTo !== null
      const nearBottom = !ranged && el.scrollHeight - el.scrollTop - el.clientHeight < 180
      if (arrived && (nearBottom || last?.fromMe || added >= 20 || messagesLoading)) {
        requestAnimationFrame(() => scrollToBottom('auto'))
      } else if (arrived && last && !last.fromMe) {
        setHasNewBelow(true)
      }
    } else {
      prevCountRef.current = count
      prevLastIdRef.current = last?.msgId
    }
  }, [messages, messagesLoading, scrollToBottom, rangeFrom, rangeTo])

  useEffect(() => {
    if (!scrollToMsgId) return
    const el = listRef.current?.querySelector(`[data-msgid="${CSS.escape(scrollToMsgId)}"]`) as HTMLElement | null
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      // consume the request so a later window change does not jump back to it
      useUi.setState({ scrollToMsgId: null })
      return
    }
    // The target is outside the rendered window: move the window around it
    // and let this effect run again on the new range.
    const idx = list.findIndex((m) => m.msgId === scrollToMsgId)
    if (idx < 0) return
    const from = Math.max(0, idx - 15)
    const to = Math.min(list.length, idx + 45)
    setRangeFrom(list[from].msgId)
    setRangeTo(to >= list.length ? null : list[to].msgId)
  }, [scrollToMsgId, flashMsgId, rangeFrom, rangeTo, list])

  const onScroll = () => {
    const el = listRef.current
    if (!el) return
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160
    setAtBottom(bottom)
    if (bottom) setHasNewBelow(false)
    if (el.scrollTop < 240) {
      if (hiddenBeforeRef.current > 0) showOlder()
      else if (olderAvailable && !olderLoadingRef.current) {
        olderLoadingRef.current = true
        void loadOlderPage().finally(() => {
          olderLoadingRef.current = false
        })
      }
    }
  }

  // live messages that arrived below the loaded part (after a jump into old history)
  useEffect(() => {
    if (newBelowCount > 0) setHasNewBelow(true)
  }, [newBelowCount])

  /** Back to the newest messages: reload them first when the open part ends before the end. */
  const backToLatest = useCallback(
    async (behavior: ScrollBehavior) => {
      if (newerAvailable) await jumpToRecent()
      scrollToBottom(behavior)
    },
    [newerAvailable, jumpToRecent, scrollToBottom],
  )

  // close search / clear selection when switching chats
  useEffect(() => {
    setSearchOpen(false)
    setChatSearch('')
    setSelectionMode(false)
    setSelectedIds(new Set())
    setRangeFrom(null)
    setRangeTo(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.jid])

  // refresh group metadata (announce / admin / participants) when opening a group
  useEffect(() => {
    if (!isGroup || !isConnected) return
    void wa.refreshGroup(chat.jid).catch((err: any) => console.warn('[group] refresh failed', chat.jid, err?.message || err))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.jid, isGroup, isConnected])

  // re-render when the pinned message expires
  useEffect(() => {
    const exp = chat.pinnedMessage?.expiresAt
    if (!exp) return
    const ms = exp - Date.now()
    if (ms <= 0) return
    const t = setTimeout(() => setPinTick(Date.now()), Math.min(ms + 50, 2147483647))
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.pinnedMessage?.expiresAt, chat.pinnedMessage?.msgId])

  const unpinPinned = async () => {
    if (!pinnedInfo) return
    try {
      await wa.pinMessage(chat.jid, pinnedMsg || null, false, {
        msgId: pinnedInfo.msgId,
        fromMe: pinnedInfo.fromMe,
        participant: pinnedInfo.participant,
      })
    } catch (err: any) {
      toast(err?.message || '取消置顶失败', 'error')
    }
  }

  const jumpToPinned = async () => {
    if (!pinnedInfo) return
    const id = pinnedInfo.msgId
    if (!messages.some((m) => m.msgId === id)) {
      try {
        const ok = await wa.fetchMoreHistory(chat.jid)
        if (ok) await useUi.getState().reloadActiveMessages()
      } catch {
        // ignore
      }
    }
    jumpToMessage(id)
  }

  // Esc leaves selection mode
  useEffect(() => {
    if (!selectionMode) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectionMode(false)
        setSelectedIds(new Set())
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectionMode])

  // Load pending join-approval requests when opening a group with approval enabled.
  useEffect(() => {
    if (isGroup && group?.joinApproval) {
      void wa.fetchGroupJoinRequests(chat.jid).catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.jid, isGroup, group?.joinApproval])

  const selectedMsgs = useMemo(() => messages.filter((m) => selectedIds.has(m.msgId)), [messages, selectedIds])

  const toggleSelect = useCallback((m: MessageDTO) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(m.msgId)) next.delete(m.msgId)
      else next.add(m.msgId)
      return next
    })
  }, [])
  const startSelect = useCallback((m: MessageDTO) => {
    setSelectionMode(true)
    setSelectedIds(new Set([m.msgId]))
  }, [])
  const exitSelect = () => {
    setSelectionMode(false)
    setSelectedIds(new Set())
  }
  const selectAllMessages = () => {
    setSelectedIds(
      new Set(messages.filter((m) => !m.deleted && m.content.type !== 'system' && m.content.type !== 'call').map((m) => m.msgId)),
    )
  }

  const copySelected = async () => {
    const text = selectedMsgs
      .map((m) => m.text || m.content.text || '')
      .filter(Boolean)
      .join('\n')
    if (!text) return
    try {
      await copyText(text)
      toast(`已复制 ${selectedMsgs.length} 条消息`, 'success')
      exitSelect()
    } catch {
      toast('复制失败', 'error')
    }
  }

  const forwardSelected = () => {
    if (!selectedMsgs.length) return
    setForwardMessages(selectedMsgs)
    exitSelect()
  }

  const starSelected = async () => {
    if (!selectedMsgs.length) return
    const target = !selectedMsgs.every((m) => m.starred)
    try {
      for (const m of selectedMsgs) {
        await wa.starMessage(m.chatJid, m.msgId, target)
      }
      toast(target ? `已收藏 ${selectedMsgs.length} 条消息` : '已取消收藏', 'success')
      exitSelect()
    } catch (err: any) {
      toast(err?.message || '操作失败', 'error')
    }
  }

  const deleteSelected = async () => {
    if (!selectedMsgs.length) return
    const canDeleteOthers = isGroup && isGroupAdmin(group, me)
    const hasEveryone = selectedMsgs.some((m) => !m.revoked && (m.fromMe || canDeleteOthers))
    const ok = confirm(
      hasEveryone
        ? canDeleteOthers && selectedMsgs.some((m) => !m.fromMe)
          ? `删除选中的 ${selectedMsgs.length} 条消息？\n你发送的和群成员发送的消息都将为所有人删除。`
          : `删除选中的 ${selectedMsgs.length} 条消息？\n你发送的消息将为所有人删除，其他人的消息仅为你自己删除。`
        : `删除选中的 ${selectedMsgs.length} 条消息（仅为你自己）？`,
    )
    if (!ok) return
    try {
      for (const m of selectedMsgs) {
        if (m.revoked) continue
        await wa.deleteMessage(m.chatJid, m.msgId, m.fromMe || canDeleteOthers ? 'everyone' : 'me')
      }
      exitSelect()
    } catch (err: any) {
      toast(err?.message || '删除失败', 'error')
    }
  }

  const downloadSelected = async () => {
    const withMedia = selectedMsgs.filter((m) => !!m.content.media)
    if (!withMedia.length) {
      toast('所选消息中没有可下载的媒体', 'info')
      return
    }
    let count = 0
    for (const m of withMedia) {
      const url = await loadMedia(m)
      if (!url) continue
      try {
        const mime = m.content.media?.mimetype || ''
        const ext = mime.includes('/') ? mime.split('/')[1].split(';')[0].replace('jpeg', 'jpg') : m.content.type
        const name = m.content.media?.fileName || `${m.content.type}-${m.msgId}.${ext || 'bin'}`
        const a = document.createElement('a')
        a.href = url
        a.download = name
        document.body.appendChild(a)
        a.click()
        a.remove()
        count++
      } catch {
        // ignore single failure
      }
    }
    if (count) toast(`已保存 ${count} 个媒体文件`, 'success')
  }

  const loadOlder = async () => {
    if (loadingOlder) return
    setLoadingOlder(true)
    try {
      const ok = await wa.fetchMoreHistory(chat.jid)
      if (!ok) toast('没有更早的消息了')
    } catch (err: any) {
      toast(err?.message || '加载历史消息失败', 'error')
    } finally {
      setLoadingOlder(false)
    }
  }

  // ---- render list with date separators ----
  const rendered: React.ReactNode[] = []
  let lastTs = 0
  const { from, to } = windowOf()
  const hiddenBefore = from
  const hiddenAfter = list.length - to
  hiddenBeforeRef.current = hiddenBefore
  const shown = list.slice(from, to)
  for (let i = 0; i < shown.length; i++) {
    const m = shown[i]
    if (!lastTs || !sameDay(lastTs, m.ts)) {
      lastTs = m.ts
      rendered.push(
        <div key={`day-${m.ts}-${i}`} className="flex justify-center py-2">
          <span className="rounded-lg bg-[var(--bg-bubble-sys)] px-3 py-1 text-[12px] text-[var(--text-secondary)] shadow-sm">{formatDayLabel(m.ts)}</span>
        </div>,
      )
    }
    if (m.content.type === 'system' || m.content.type === 'call') {
      rendered.push(<SystemMessage key={m.id} msg={m} isGroup={isGroup} groupTick={groups} />)
    } else {
      const pinnedNow = !!pinnedInfo && pinnedInfo.msgId === m.msgId
      rendered.push(
        <MessageBubble
          key={m.id}
          msg={m}
          chat={chat}
          isGroup={isGroup}
          pinned={pinnedNow}
          groupTick={groups}
          flash={flashMsgId === m.msgId}
          selectionMode={selectionMode}
          selected={selectedIds.has(m.msgId)}
          onToggleSelect={toggleSelect}
          onStartSelect={startSelect}
        />,
      )
    }
  }

  // ---- drag & drop ----
  const onDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return
    e.preventDefault()
    dragCounter.current++
    setDragOver(true)
  }
  const onDragLeave = (e: React.DragEvent) => {
    e.preventDefault()
    dragCounter.current = Math.max(0, dragCounter.current - 1)
    if (dragCounter.current === 0) setDragOver(false)
  }
  const onDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault()
  }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    dragCounter.current = 0
    setDragOver(false)
    const files = Array.from(e.dataTransfer?.files || [])
    if (files.length) emitComposerFiles(files)
  }

  return (
    <section className="relative flex h-full min-w-0 flex-1 flex-col" onDragEnter={onDragEnter} onDragLeave={onDragLeave} onDragOver={onDragOver} onDrop={onDrop}>
      {/* Header */}
      <header className="flex h-[60px] shrink-0 items-center gap-2 bg-[var(--bg-header)] px-2 md:px-4">
        {selectionMode ? (
          <>
            <IconBtn title="取消选择" onClick={exitSelect}>
              <X size={20} />
            </IconBtn>
            <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{selectedMsgs.length} 条已选择</span>
            <div className="flex shrink-0 items-center gap-0.5">
              <IconBtn title="全选" onClick={selectAllMessages}>
                <CheckCheck size={19} />
              </IconBtn>
              <IconBtn title="复制" onClick={() => void copySelected()} disabled={!selectedMsgs.some((m) => !!(m.text || m.content.text))}>
                <Copy size={18} />
              </IconBtn>
              <IconBtn
                title={selectedMsgs.length > 0 && selectedMsgs.every((m) => m.starred) ? '取消收藏' : '收藏'}
                onClick={() => void starSelected()}
                disabled={!selectedMsgs.length}
              >
                <Star size={19} />
              </IconBtn>
              <IconBtn title="转发" onClick={forwardSelected} disabled={!selectedMsgs.length}>
                <Forward size={19} />
              </IconBtn>
              <IconBtn title="下载媒体" onClick={() => void downloadSelected()} disabled={!selectedMsgs.some((m) => !!m.content.media)}>
                <Download size={19} />
              </IconBtn>
              <IconBtn title="删除" onClick={() => void deleteSelected()} disabled={!selectedMsgs.length}>
                <Trash2 size={19} />
              </IconBtn>
            </div>
          </>
        ) : (
          <>
        <IconBtn title="返回" className="md:hidden" onClick={() => void selectChat(null)}>
          <ArrowLeft size={20} />
        </IconBtn>
        {searchOpen ? (
          <div className="flex flex-1 items-center gap-2">
            <div className="relative flex-1">
              <input
                autoFocus
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') goSearch(e.shiftKey ? -1 : 1)
                  if (e.key === 'Escape') {
                    setSearchOpen(false)
                    setChatSearch('')
                  }
                }}
                placeholder="在聊天中搜索…"
                className="h-9 w-full rounded-lg bg-[var(--bg-input)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              {chatSearch && (
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--text-secondary)]">
                  {searchMatches.length ? `${searchIdx + 1}/${searchMatches.length}` : '无结果'}
                </span>
              )}
            </div>
            <IconBtn title="上一个" onClick={() => goSearch(-1)} disabled={!searchMatches.length}>
              <ChevronUp size={18} />
            </IconBtn>
            <IconBtn title="下一个" onClick={() => goSearch(1)} disabled={!searchMatches.length}>
              <ChevronDown size={18} />
            </IconBtn>
            <IconBtn
              title="关闭搜索"
              onClick={() => {
                setSearchOpen(false)
                setChatSearch('')
              }}
            >
              <X size={20} />
            </IconBtn>
          </div>
        ) : (
          <>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-1 text-left hover:bg-[var(--bg-hover)]" onClick={() => setInfoPanel(!infoPanel)}>
              <Avatar jid={chat.jid} name={chatDisplayName(chat)} url={chat.avatar} size={40} group={isGroup} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[16px] font-medium text-[var(--text-primary)]">{chatDisplayName(chat)}</span>
                  {sendRestriction && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-500">
                      {sendRestriction.reason === 'announce' ? (
                        <Megaphone size={10} />
                      ) : sendRestriction.reason === 'forbidden' ? (
                        <Ban size={10} />
                      ) : (
                        <Lock size={10} />
                      )}
                      {sendRestriction.reason === 'announce'
                        ? '仅管理员可发言'
                        : sendRestriction.reason === 'forbidden'
                          ? '群已封禁/受限'
                          : '已不在群组'}
                    </span>
                  )}
                </div>
                <div className={cn('truncate text-[12.5px]', isTyping ? 'text-[var(--accent-2)]' : 'text-[var(--text-secondary)]')}>
                  {isTyping ? (
                    <span className="inline-flex items-center gap-1">
                      {subtitle}
                      <span className="inline-flex gap-0.5">
                        <span className="typing-dot h-1 w-1 rounded-full bg-current" />
                        <span className="typing-dot h-1 w-1 rounded-full bg-current" />
                        <span className="typing-dot h-1 w-1 rounded-full bg-current" />
                      </span>
                    </span>
                  ) : (
                    subtitle
                  )}
                </div>
              </div>
            </button>
            <IconBtn title="搜索" onClick={() => setSearchOpen(true)}>
              <Search size={20} />
            </IconBtn>
            <IconBtn title="聊天信息" active={infoPanel} onClick={() => setInfoPanel(!infoPanel)}>
              <Info size={20} />
            </IconBtn>
          </>
        )}
          </>
        )}
      </header>

      {/* Connection banner */}
      {!isConnected && (() => {
        const ci = conn.closeInfo
        const isLoggedOut = conn.status === 'logged_out'
        const isError = conn.status === 'error'
        const text = isLoggedOut
          ? '登录已失效，请重新扫码登录'
          : isError
            ? conn.error || '连接出错'
            : conn.status === 'connecting'
              ? `正在重新连接 WhatsApp…${ci ? `（${ci.reason}${ci.attempt > 1 ? `，第 ${ci.attempt} 次重试` : ''}）` : ''}`
              : conn.status === 'loading'
                ? '正在加载账号并连接 WhatsApp…'
                : conn.status === 'idle'
                  ? '未找到登录凭据，请在账号管理中重新扫码登录'
                  : '连接已断开，正在尝试恢复…'
        const canRetry = (conn.status === 'connecting' || conn.status === 'loading' || conn.status === 'idle' || isError) && !!activeAccountId
        return (
          <div className="flex shrink-0 items-center justify-center gap-2 bg-[#b9770e]/90 px-3 py-1.5 text-[12.5px] text-white">
            {!isLoggedOut && !isError && <Spinner size={14} />}
            <span className="min-w-0 truncate" title={text}>{text}</span>
            {canRetry && (
              <button
                type="button"
                onClick={() => {
                  if (isError || conn.status === 'idle' || conn.status === 'loading') void reconnectAccount(activeAccountId)
                  else wa.resume()
                }}
                className="ml-1 shrink-0 rounded-full bg-white/20 px-2.5 py-0.5 text-[11.5px] hover:bg-white/30"
              >
                立即重试
              </button>
            )}
          </div>
        )
      })()}

      {/* Pinned message banner */}
      {pinnedInfo && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-color)] bg-[var(--bg-header)] px-3 py-1.5">
          <button type="button" onClick={() => void jumpToPinned()} className="flex min-w-0 flex-1 items-center gap-2 text-left" title="点击跳转到置顶消息">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-2)]">
              <Pin size={15} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[11.5px] font-medium text-[var(--accent-2)]">置顶消息</span>
              <span className="block truncate text-[12.5px] text-[var(--text-secondary)]">{pinnedPreview}</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => void unpinPinned()}
            className="shrink-0 rounded-full p-1.5 text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)]"
            title="取消置顶"
            aria-label="取消置顶"
          >
            <PinOff size={16} />
          </button>
        </div>
      )}

      {/* Pending join-approval requests banner */}
      {isGroup &&
        group?.joinApproval &&
        (() => {
          const reqs = group.joinRequests || []
          if (!reqs.length) return null
          const preview = reqs
            .slice(0, 3)
            .map((r) => {
              const c = db.getContact(r.jid) || (r.lid ? db.getContact(r.lid) : undefined) || (r.phone ? db.getContact(`${r.phone}@s.whatsapp.net`) : undefined)
              return r.name || r.notify || contactDisplayName(c) || jidPlaceholderLabel(r.phone ? `${r.phone}@s.whatsapp.net` : r.lid || r.jid)
            })
            .join('、')
          return (
            <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-color)] bg-[var(--bg-header)] px-3 py-1.5">
              <button type="button" onClick={() => setInfoPanel(true)} className="flex min-w-0 flex-1 items-center gap-2 text-left" title="点击查看并审批加入请求">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-2)]">
                  <UserCheck size={15} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[11.5px] font-medium text-[var(--accent-2)]">
                    待批准的加入请求（{reqs.length}）
                  </span>
                  <span className="block truncate text-[12.5px] text-[var(--text-secondary)]">
                    {preview}
                    {reqs.length > 3 ? ` 等 ${reqs.length} 人` : ''}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => setInfoPanel(true)}
                className="shrink-0 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-2)] hover:brightness-110"
              >
                查看审批
              </button>
            </div>
          )
        })()}

      {/* Message list */}
      <div
        ref={listRef}
        onScroll={onScroll}
        className="chat-bg scroll-thin relative min-h-0 flex-1 overflow-y-auto py-3"
      >
        {messagesLoading ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-[var(--text-secondary)]">
            <Spinner size={18} /> 正在加载消息…
          </div>
        ) : (
          <>
            <div className="mb-2 flex flex-col items-center gap-2">
              {(hiddenBefore > 0 || olderAvailable) && (
                <button
                  type="button"
                  onClick={() => {
                    if (hiddenBefore > 0) showOlder()
                    else void loadOlderPage()
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-bubble-sys)] px-3 py-1 text-[12px] text-[var(--text-secondary)] shadow-sm hover:bg-[var(--bg-hover)]"
                >
                  <ChevronUp size={13} /> 显示更早的 {hiddenBefore > 0 ? hiddenBefore : olderCount} 条消息
                </button>
              )}
              <button
                type="button"
                onClick={() => void loadOlder()}
                disabled={loadingOlder}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-bubble-sys)] px-3 py-1 text-[12px] text-[var(--text-secondary)] shadow-sm hover:bg-[var(--bg-hover)] disabled:opacity-60"
              >
                {loadingOlder ? <Loader2 size={13} className="animate-spin" /> : <History size={13} />}
                {loadingOlder ? '正在从手机同步更早的消息…' : '加载更早的消息'}
              </button>
              {conn.sync?.active && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-bubble-sys)] px-3 py-1 text-[12px] text-[var(--text-secondary)] shadow-sm">
                  <Loader2 size={12} className="animate-spin" /> 正在同步历史记录{typeof conn.sync.progress === 'number' ? ` ${conn.sync.progress}%` : '…'}
                </span>
              )}
            </div>
            {list.length === 0 && (
              <div className="flex h-[60%] flex-col items-center justify-center gap-2 text-center text-sm text-[var(--text-secondary)]">
                <div className="text-4xl">💬</div>
                <div>还没有消息</div>
                {chat.type !== 'group' && <div className="text-xs text-[var(--text-muted)]">发送第一条消息开始聊天吧</div>}
              </div>
            )}
            {rendered}
            {(hiddenAfter > 0 || newerAvailable) && (
              <div className="mt-2 flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    if (hiddenAfter > 0) showNewer()
                    else void loadNewerPage()
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-bubble-sys)] px-3 py-1 text-[12px] text-[var(--text-secondary)] shadow-sm hover:bg-[var(--bg-hover)]"
                >
                  <ChevronDown size={13} /> 显示之后的 {hiddenAfter > 0 ? hiddenAfter : newerCount} 条消息
                </button>
              </div>
            )}
            <div className="mt-2 flex justify-center">
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-bubble-sys)]/80 px-2.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                <ShieldCheck size={11} /> 消息经过端到端加密
              </span>
            </div>
            <div ref={bottomRef} className="h-1" />
          </>
        )}

        {hasNewBelow && (
          <button
            type="button"
            onClick={() => void backToLatest('smooth')}
            className="sticky bottom-3 left-full z-20 mr-4 flex h-10 w-10 -translate-x-1 items-center justify-center rounded-full bg-[var(--bg-header)] text-[var(--icon)] shadow-lg hover:text-[var(--text-primary)]"
            title="有新消息"
          >
            <ArrowDown size={19} />
            <span className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-[var(--bg-header)] bg-[var(--accent-2)]" />
          </button>
        )}
      </div>

      {/* Composer (hidden during multi-select; selection actions live in the header) */}
      {!selectionMode && <Composer chat={chat} isGroup={isGroup} restricted={sendRestriction} />}

      {/* Drag overlay */}
      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 bg-black/55 text-white">
          <div className="rounded-2xl border-2 border-dashed border-white/70 px-8 py-6 text-center">
            <div className="text-3xl">📎</div>
            <div className="mt-2 text-sm">松开以发送文件</div>
          </div>
        </div>
      )}
    </section>
  )
}
