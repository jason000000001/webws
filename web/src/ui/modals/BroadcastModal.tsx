import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  CircleHelp,
  Image as ImageIcon,
  Film,
  Mic,
  FileText,
  Sticker,
  Contact as ContactIcon,
  MapPin,
  ListChecks,
  MessageSquare,
  Loader2,
  Megaphone,
  Search,
  Square,
  Upload,
  ChevronDown,
  ChevronRight,
  Minus,
} from 'lucide-react'
import { useUi } from '../../state/store'
import { accounts } from '../../protocol/accounts'
import { contactDisplayName } from '../../protocol/db'
import { formatPhone, jidUser } from '../../protocol/normalize'
import {
  formatBytes,
  prepareAudio,
  prepareDocument,
  prepareImage,
  prepareSticker,
  prepareVideo,
  type PreparedUpload,
} from '../../protocol/media'
import { Avatar, Modal, cleanPhone, cn } from '../common'
import { accountTitle } from '../AccountManager'

type MsgKind = 'text' | 'image' | 'video' | 'voice' | 'document' | 'sticker' | 'contact' | 'location' | 'poll'
type RecipientKind = 'contact' | 'group'

interface RecipientOption {
  jid: string
  kind: RecipientKind
  name: string
  phone?: string
  remark?: string
  avatar?: string | null
  /** Custom chat group id from the sidebar grouping; undefined = ungrouped. */
  groupId?: string
}

type PreparedBroadcast =
  | { kind: 'text'; text: string }
  | {
      kind: 'media'
      mediaKind: 'image' | 'video' | 'ptt' | 'audio' | 'document' | 'sticker'
      file: File
      prepared: PreparedUpload
      caption?: string
    }
  | { kind: 'contacts'; contacts: Array<{ name: string; phone: string }> }
  | { kind: 'location'; loc: { lat: number; lng: number; name?: string; address?: string } }
  | { kind: 'poll'; poll: { name: string; options: string[]; selectableCount?: number } }

const KIND_TABS: Array<{ key: MsgKind; label: string; icon: React.ReactNode; help: string }> = [
  { key: 'text', label: '文字', icon: <MessageSquare size={15} />, help: '发送文本消息' },
  { key: 'image', label: '图片', icon: <ImageIcon size={15} />, help: '发送图片，可附带说明文字' },
  { key: 'video', label: '视频', icon: <Film size={15} />, help: '发送视频，可附带说明文字' },
  { key: 'voice', label: '语音', icon: <Mic size={15} />, help: '发送语音/音频消息' },
  { key: 'contact', label: '好友名片', icon: <ContactIcon size={15} />, help: '发送好友名片（手动填写或从联系人选择）' },
  { key: 'document', label: '文件', icon: <FileText size={15} />, help: '发送任意文件（文档），可附带说明文字' },
  { key: 'sticker', label: '贴纸', icon: <Sticker size={15} />, help: '发送贴纸' },
  { key: 'location', label: '位置', icon: <MapPin size={15} />, help: '发送位置信息' },
  { key: 'poll', label: '投票', icon: <ListChecks size={15} />, help: '发送投票' },
]

const INPUT_CLS =
  'h-10 w-full rounded-lg border border-[var(--border-color)] bg-[var(--bg-input)] px-3 text-[13.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60 disabled:opacity-60'

const FIELD_LABEL_CLS = 'mb-1.5 text-[12.5px] text-[var(--text-secondary)]'

function sleepAbortable(ms: number, shouldStop: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0) return resolve()
    const start = Date.now()
    const tick = () => {
      if (shouldStop() || Date.now() - start >= ms) return resolve()
      setTimeout(tick, Math.min(100, Math.max(0, ms - (Date.now() - start))))
    }
    setTimeout(tick, Math.min(100, ms))
  })
}

export function BroadcastModal() {
  const accountsList = useUi((s) => s.accounts)
  const activeAccountId = useUi((s) => s.activeAccountId)
  const storeContacts = useUi((s) => s.contacts)
  const storeChats = useUi((s) => s.chats)
  const storeGroups = useUi((s) => s.groups)
  const storeChatGroups = useUi((s) => s.chatGroups)
  const storeMe = useUi((s) => s.me)
  const toast = useUi((s) => s.toast)
  const close = () => useUi.getState().setModal(null)

  // ---- seats ----
  const connected = useMemo(() => accountsList.filter((a) => a.status === 'connected'), [accountsList])
  const [pickedSeats, setPickedSeats] = useState<Set<string> | null>(null)
  const selectedSeats = useMemo(() => {
    if (pickedSeats) return new Set([...pickedSeats].filter((id) => accountsList.some((a) => a.id === id && a.status === 'connected')))
    return new Set(connected.map((a) => a.id))
  }, [pickedSeats, connected, accountsList])

  // ---- recipient source (active account store, or fallback to first selected seat's db) ----
  const [fallbackContacts, setFallbackContacts] = useState<any[]>([])
  const [fallbackChats, setFallbackChats] = useState<any[]>([])
  const [fallbackGroups, setFallbackGroups] = useState<Record<string, any>>({})
  const [fallbackChatGroups, setFallbackChatGroups] = useState<any[]>([])
  const fallbackSeatId = useMemo(() => {
    for (const id of selectedSeats) {
      if (accountsList.some((a) => a.id === id && a.status === 'connected')) return id
    }
    return null
  }, [selectedSeats, accountsList])

  useEffect(() => {
    if (activeAccountId || !fallbackSeatId) return
    const client = accounts.getClient(fallbackSeatId)
    if (!client) return
    let cancelled = false
    void (async () => {
      try {
        await client.db.init()
      } catch {
        // ignore
      }
      if (cancelled) return
      setFallbackContacts(client.db.allContacts())
      setFallbackChats(client.db.allChats())
      const gm: Record<string, any> = {}
      for (const g of client.db.allGroups()) gm[g.jid] = g
      setFallbackGroups(gm)
      try {
        setFallbackChatGroups(await client.db.getChatGroups())
      } catch {
        setFallbackChatGroups([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [activeAccountId, fallbackSeatId])

  const recipientOptions = useMemo<RecipientOption[]>(() => {
    const contacts = activeAccountId ? storeContacts : fallbackContacts
    const chats = activeAccountId ? storeChats : fallbackChats
    const groups = activeAccountId ? storeGroups : fallbackGroups
    const customGroups = activeAccountId ? storeChatGroups : fallbackChatGroups
    const selfJid = activeAccountId ? storeMe?.jid : undefined
    const selfLid = activeAccountId ? storeMe?.lid : undefined
    // Map each conversation to the custom sidebar group it was placed in.
    const validGroupIds = new Set((customGroups || []).map((g: any) => g?.id).filter(Boolean))
    const chatGroupOf = new Map<string, string>()
    for (const chat of chats || []) {
      const gid = chat?.customGroupId
      if (chat?.jid && gid && validGroupIds.has(gid)) chatGroupOf.set(chat.jid, gid)
    }
    const list: RecipientOption[] = []
    const seen = new Set<string>()
    for (const c of contacts || []) {
      const jid = c.jid || ''
      if (!jid.endsWith('@s.whatsapp.net')) continue
      if (jid === selfJid) continue
      if (selfLid && c.lid === selfLid) continue
      if (seen.has(jid)) continue
      seen.add(jid)
      const remark = typeof c.status === 'string' && c.status.trim() ? c.status.trim() : undefined
      list.push({
        jid,
        kind: 'contact',
        name: contactDisplayName(c),
        phone: c.phone || jidUser(jid),
        remark,
        avatar: c.avatar,
        groupId: chatGroupOf.get(jid),
      })
    }
    const addGroup = (jid: string, name?: string, avatar?: string | null) => {
      if (!jid || seen.has(jid)) return
      seen.add(jid)
      list.push({ jid, kind: 'group', name: name || '群组', phone: undefined, avatar, groupId: chatGroupOf.get(jid) })
    }
    for (const chat of chats || []) {
      if (chat?.type === 'group' || (chat?.jid || '').endsWith('@g.us')) {
        const g = groups?.[chat.jid]
        addGroup(chat.jid, g?.subject || chat.name, chat.avatar)
      }
    }
    for (const g of Object.values(groups || {}) as any[]) {
      if (g?.jid) addGroup(g.jid, g.subject || '群组')
    }
    list.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'contact' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    return list
  }, [
    activeAccountId,
    storeContacts,
    storeChats,
    storeGroups,
    storeChatGroups,
    storeMe,
    fallbackContacts,
    fallbackChats,
    fallbackGroups,
    fallbackChatGroups,
  ])

  // ---- recipients ----
  const [recipients, setRecipients] = useState<Set<string>>(new Set())
  const [recipientQuery, setRecipientQuery] = useState('')
  const [recipientTab, setRecipientTab] = useState<'all' | 'contacts' | 'groups'>('all')
  const filteredRecipients = useMemo(() => {
    const q = recipientQuery.trim().toLowerCase()
    const qd = cleanPhone(recipientQuery)
    return recipientOptions.filter((r) => {
      if (recipientTab === 'contacts' && r.kind !== 'contact') return false
      if (recipientTab === 'groups' && r.kind !== 'group') return false
      if (!q) return true
      if (r.name.toLowerCase().includes(q)) return true
      if (r.phone && (r.phone.includes(qd) || formatPhone(r.phone).toLowerCase().includes(q))) return true
      if (r.remark && r.remark.toLowerCase().includes(q)) return true
      return false
    })
  }, [recipientOptions, recipientQuery, recipientTab])
  const recipientLabelMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of recipientOptions) m.set(r.jid, r.name)
    return m
  }, [recipientOptions])

  // ---- recipient groups (same custom folders as the chat list + 未分组) ----
  const UNGROUPED_KEY = '__ungrouped__'
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const recipientSections = useMemo(() => {
    const customGroups = (activeAccountId ? storeChatGroups : fallbackChatGroups) || []
    const defs: Array<{ id: string; name: string; ungrouped?: boolean }> = customGroups
      .filter((g: any) => g && g.id)
      .map((g: any) => ({ id: String(g.id), name: String(g.name || '分组') }))
    defs.push({ id: UNGROUPED_KEY, name: '未分组', ungrouped: true })
    const valid = new Set(defs.filter((d) => !d.ungrouped).map((d) => d.id))
    const buckets = new Map<string, RecipientOption[]>()
    for (const d of defs) buckets.set(d.id, [])
    for (const r of filteredRecipients) {
      const key = r.groupId && valid.has(r.groupId) ? r.groupId : UNGROUPED_KEY
      buckets.get(key)?.push(r)
    }
    const filtering = !!recipientQuery.trim() || recipientTab !== 'all'
    return defs
      .map((d) => ({ ...d, members: buckets.get(d.id) || [] }))
      .filter((s) => {
        if (s.members.length > 0) return true
        if (filtering) return false
        if (s.ungrouped) return defs.length === 1
        return true
      })
  }, [activeAccountId, storeChatGroups, fallbackChatGroups, filteredRecipients, recipientQuery, recipientTab])

  const toggleGroupCollapsed = (id: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleGroupRecipients = (members: RecipientOption[]) => {
    if (sending || !members.length) return
    setRecipients((prev) => {
      const next = new Set(prev)
      const allSelected = members.every((r) => next.has(r.jid))
      if (allSelected) for (const r of members) next.delete(r.jid)
      else for (const r of members) next.add(r.jid)
      return next
    })
  }

  // ---- message composition ----
  const [kind, setKind] = useState<MsgKind>('text')
  const [text, setText] = useState('')
  const [mediaFile, setMediaFile] = useState<File | null>(null)
  const [mediaPreview, setMediaPreview] = useState<string | null>(null)
  const [caption, setCaption] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [cardMode, setCardMode] = useState<'manual' | 'pick'>('manual')
  const [cardName, setCardName] = useState('')
  const [cardPhone, setCardPhone] = useState('')
  const [cardSearch, setCardSearch] = useState('')
  const [pickedCards, setPickedCards] = useState<Set<string>>(new Set())
  const [locName, setLocName] = useState('')
  const [locAddress, setLocAddress] = useState('')
  const [locLat, setLocLat] = useState('')
  const [locLng, setLocLng] = useState('')
  const [locating, setLocating] = useState(false)
  const [pollName, setPollName] = useState('')
  const [pollOptions, setPollOptions] = useState('')
  const [pollMulti, setPollMulti] = useState(false)
  const [intervalMs, setIntervalMs] = useState('2000')

  useEffect(() => {
    if (!mediaFile) {
      setMediaPreview(null)
      return
    }
    const url = URL.createObjectURL(mediaFile)
    setMediaPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [mediaFile])

  useEffect(() => {
    setMediaFile(null)
    setMediaPreview(null)
    setCaption('')
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [kind])

  const pollOptionList = useMemo(
    () =>
      pollOptions
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    [pollOptions],
  )

  const cardContacts = useMemo(() => {
    const q = cardSearch.trim().toLowerCase()
    const qd = cleanPhone(cardSearch)
    return recipientOptions.filter((r) => {
      if (r.kind !== 'contact') return false
      if (!q) return true
      return r.name.toLowerCase().includes(q) || (r.phone || '').includes(qd) || formatPhone(r.phone || '').toLowerCase().includes(q)
    })
  }, [recipientOptions, cardSearch])

  const canSend = useMemo(() => {
    if (!selectedSeats.size || !recipients.size) return false
    switch (kind) {
      case 'text':
        return !!text.trim()
      case 'image':
      case 'video':
      case 'voice':
      case 'document':
      case 'sticker':
        return !!mediaFile
      case 'contact':
        if (cardMode === 'manual') return !!cardName.trim() && cleanPhone(cardPhone).length >= 6
        return pickedCards.size > 0
      case 'location': {
        const lat = Number(locLat)
        const lng = Number(locLng)
        return locLat.trim() !== '' && locLng.trim() !== '' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
      }
      case 'poll':
        return !!pollName.trim() && pollOptionList.length >= 2
    }
  }, [selectedSeats, recipients, kind, text, mediaFile, cardMode, cardName, cardPhone, pickedCards, locLat, locLng, pollName, pollOptionList])

  // ---- sending state ----
  const [sending, setSending] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number; ok: number; fail: number; label: string } | null>(null)
  const stopRef = useRef(false)

  const acceptFor = (k: MsgKind): string => {
    if (k === 'image' || k === 'sticker') return 'image/*'
    if (k === 'video') return 'video/*'
    if (k === 'voice') return 'audio/*'
    return '*/*'
  }
  const pickLabel = (k: MsgKind): string => {
    if (k === 'image') return '图片'
    if (k === 'video') return '视频'
    if (k === 'voice') return '语音文件'
    if (k === 'sticker') return '贴纸图片'
    return '文件'
  }

  const onPickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (!f) return
    const t = (f.type || '').toLowerCase()
    if (kind === 'image' && t && !t.startsWith('image/')) {
      toast('请选择图片文件', 'error')
      e.target.value = ''
      return
    }
    if (kind === 'video' && t && !t.startsWith('video/')) {
      toast('请选择视频文件', 'error')
      e.target.value = ''
      return
    }
    if (kind === 'voice' && t && !t.startsWith('audio/') && !/\.(ogg|opus|mp3|wav|m4a|aac|webm|flac)$/i.test(f.name)) {
      toast('请选择音频文件', 'error')
      e.target.value = ''
      return
    }
    if (kind === 'sticker' && t && !t.startsWith('image/')) {
      toast('请选择图片作为贴纸', 'error')
      e.target.value = ''
      return
    }
    setMediaFile(f)
  }

  const useCurrentLocation = () => {
    if (!navigator.geolocation) {
      toast('当前浏览器不支持定位，请手动填写经纬度', 'error')
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocLat(pos.coords.latitude.toFixed(6))
        setLocLng(pos.coords.longitude.toFixed(6))
        setLocating(false)
      },
      (err) => {
        setLocating(false)
        toast(err?.message || '获取当前位置失败，请手动填写', 'error')
      },
      { enableHighAccuracy: true, timeout: 8000 },
    )
  }

  const preparePayload = async (): Promise<PreparedBroadcast> => {
    if (kind === 'text') return { kind: 'text', text: text.trim() }
    if (kind === 'image' || kind === 'video' || kind === 'voice' || kind === 'document' || kind === 'sticker') {
      if (!mediaFile) throw new Error('请选择要发送的文件')
      if (kind === 'image') {
        return { kind: 'media', mediaKind: 'image', file: mediaFile, prepared: await prepareImage(mediaFile), caption: caption.trim() || undefined }
      }
      if (kind === 'video') {
        return { kind: 'media', mediaKind: 'video', file: mediaFile, prepared: await prepareVideo(mediaFile), caption: caption.trim() || undefined }
      }
      if (kind === 'document') {
        const f = new File([mediaFile], mediaFile.name || 'file', { type: mediaFile.type || 'application/octet-stream' })
        return { kind: 'media', mediaKind: 'document', file: f, prepared: await prepareDocument(f), caption: caption.trim() || undefined }
      }
      if (kind === 'sticker') {
        return { kind: 'media', mediaKind: 'sticker', file: mediaFile, prepared: await prepareSticker(mediaFile) }
      }
      // voice: ogg/opus/webm are sent as WhatsApp voice notes, other formats as audio
      const t = (mediaFile.type || '').toLowerCase()
      const voiceLike = t === 'audio/ogg' || t === 'audio/opus' || t === 'audio/webm' || /\.(ogg|opus|webm)$/i.test(mediaFile.name)
      const mediaKind: 'ptt' | 'audio' = voiceLike ? 'ptt' : 'audio'
      return { kind: 'media', mediaKind, file: mediaFile, prepared: await prepareAudio(mediaFile, { ptt: voiceLike }) }
    }
    if (kind === 'contact') {
      let contacts: Array<{ name: string; phone: string }>
      if (cardMode === 'manual') {
        const phone = cleanPhone(cardPhone)
        if (phone.length < 6) throw new Error('请输入包含国家区号的手机号')
        contacts = [{ name: cardName.trim() || formatPhone(phone), phone }]
      } else {
        contacts = [...pickedCards]
          .map((jid) => recipientOptions.find((r) => r.jid === jid))
          .filter(Boolean)
          .map((r) => ({ name: r!.name, phone: cleanPhone(r!.phone || jidUser(r!.jid)) }))
        if (!contacts.length) throw new Error('请至少选择一个联系人')
      }
      return { kind: 'contacts', contacts }
    }
    if (kind === 'location') {
      const lat = Number(locLat)
      const lng = Number(locLng)
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error('请输入有效的经纬度')
      return {
        kind: 'location',
        loc: { lat, lng, name: locName.trim() || undefined, address: locAddress.trim() || undefined },
      }
    }
    const options = pollOptionList
    if (!pollName.trim()) throw new Error('请输入投票问题')
    if (options.length < 2) throw new Error('投票至少需要两个选项')
    return { kind: 'poll', poll: { name: pollName.trim(), options, selectableCount: pollMulti ? options.length : 1 } }
  }

  const sendPreparedTo = async (client: any, jid: string, p: PreparedBroadcast) => {
    if (p.kind === 'text') return client.sendText(jid, p.text)
    if (p.kind === 'media') {
      return client.sendMedia(jid, p.file, p.mediaKind, {
        caption: p.caption,
        fileName: p.file.name,
        prepared: p.prepared,
      })
    }
    if (p.kind === 'contacts') return client.sendContacts(jid, p.contacts)
    if (p.kind === 'location') return client.sendLocation(jid, p.loc)
    return client.sendPoll(jid, p.poll)
  }

  const startBroadcast = async () => {
    if (sending || !canSend) return
    const seats = accountsList.filter((a) => selectedSeats.has(a.id) && a.status === 'connected')
    const targetJids = [...recipients]
    if (!seats.length) {
      toast('请选择至少一个在线的 WhatsApp 坐席', 'error')
      return
    }
    if (!targetJids.length) {
      toast('请选择至少一个接收联系人/群组', 'error')
      return
    }
    let payload: PreparedBroadcast
    try {
      payload = await preparePayload()
    } catch (err: any) {
      toast(err?.message || '消息内容不完整', 'error')
      return
    }
    stopRef.current = false
    setSending(true)
    const total = seats.length * targetJids.length
    let done = 0
    let ok = 0
    let fail = 0
    let stopped = false
    const failures: string[] = []
    setProgress({ done: 0, total, ok: 0, fail: 0, label: '准备发送…' })
    const parsedInterval = parseInt(intervalMs, 10)
    const interval = Number.isFinite(parsedInterval) ? Math.max(0, Math.min(120000, parsedInterval)) : 2000
    try {
      outer: for (const acc of seats) {
        const client = accounts.getClient(acc.id)
        const seatName = accountTitle(acc)
        for (const jid of targetJids) {
          if (stopRef.current) {
            stopped = true
            break outer
          }
          const targetName = recipientLabelMap.get(jid) || jid
          const label = `「${seatName}」→「${targetName}」`
          setProgress({ done, total, ok, fail, label: `正在发送：${label}` })
          if (!client) {
            fail++
            done++
            if (failures.length < 5) failures.push(`${label}：账号未连接`)
            setProgress({ done, total, ok, fail, label: `${label} 未连接` })
            continue
          }
          try {
            await sendPreparedTo(client, jid, payload)
            ok++
          } catch (err: any) {
            fail++
            const msg = String(err?.message || err || '发送失败')
            if (failures.length < 5) failures.push(`${label}：${msg}`)
          }
          done++
          setProgress({ done, total, ok, fail, label: `已发送：${label}` })
          if (done < total && interval > 0 && !stopRef.current) {
            await sleepAbortable(interval, () => stopRef.current)
            if (stopRef.current) {
              stopped = true
              break outer
            }
          }
        }
      }
      const parts = [`成功 ${ok}`, `失败 ${fail}`]
      if (stopped || done < total) parts.push(`未发送 ${Math.max(0, total - done)}`)
      toast(`群发${stopped || done < total ? '已停止' : '完成'}：${parts.join('，')}`, fail > 0 && ok === 0 ? 'error' : 'success')
      if (failures.length) toast(`失败示例：${failures[0]}`, 'error')
    } finally {
      stopRef.current = false
      setSending(false)
      setProgress(null)
    }
  }

  const toggleSeat = (id: string) => {
    if (sending) return
    setPickedSeats((prev) => {
      const next = new Set(prev || selectedSeats)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleRecipient = (jid: string) => {
    if (sending) return
    setRecipients((prev) => {
      const next = new Set(prev)
      if (next.has(jid)) next.delete(jid)
      else next.add(jid)
      return next
    })
  }

  const toggleCard = (jid: string) => {
    if (sending) return
    setPickedCards((prev) => {
      const next = new Set(prev)
      if (next.has(jid)) next.delete(jid)
      else next.add(jid)
      return next
    })
  }

  const selectAllFiltered = () => {
    if (sending) return
    setRecipients((prev) => {
      const next = new Set(prev)
      for (const r of filteredRecipients) next.add(r.jid)
      return next
    })
  }

  const pct = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0

  const selectedContactCards = useMemo(
    () => [...pickedCards].map((jid) => recipientOptions.find((r) => r.jid === jid)).filter(Boolean) as RecipientOption[],
    [pickedCards, recipientOptions],
  )

  if (collapsed) {
    return (
      <div className="fixed bottom-5 right-5 z-[60] w-[320px] rounded-2xl border border-[var(--border-color)] bg-[var(--bg-modal)] p-3 shadow-2xl">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-2)]">
            <Megaphone size={17} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-medium">批量群发{sending ? '中…' : ''}</div>
            <div className="truncate text-[11.5px] text-[var(--text-secondary)]">
              {progress
                ? `进度 ${progress.done}/${progress.total} · 成功 ${progress.ok} · 失败 ${progress.fail}`
                : '已折叠，点击展开继续操作'}
            </div>
          </div>
          {sending && (
            <button
              type="button"
              onClick={() => {
                stopRef.current = true
              }}
              className="rounded-lg border border-[var(--border-strong)] px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              停止
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12.5px] font-medium text-white hover:brightness-110"
          >
            展开
          </button>
        </div>
        {progress && (
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[var(--bg-input)]">
            <div className="h-full rounded-full bg-[var(--accent)] transition-all" style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>
    )
  }

  return (
    <Modal
      title="批量群发"
      onClose={() => {
        if (!sending) close()
      }}
      width="max-w-[1120px]"
      headerExtra={
        <>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
          >
            折叠
          </button>
          <span
            title="选择一个或多个 WhatsApp 坐席，再选择接收联系人或群组，填写消息内容后按设定间隔逐个发送，避免触发 WhatsApp 限流。"
            className="flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-secondary)]"
          >
            <CircleHelp size={14} />
          </span>
        </>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            {progress ? (
              <>
                <div className="mb-1 flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                  <span className="truncate">{progress.label}</span>
                  <span className="shrink-0 tabular-nums">
                    {progress.done} / {progress.total} · 成功 {progress.ok} · 失败 {progress.fail}
                  </span>
                </div>
                <div className="h-1.5 max-w-[420px] overflow-hidden rounded-full bg-[var(--bg-input)]">
                  <div className="h-full rounded-full bg-[var(--accent)] transition-all" style={{ width: `${pct}%` }} />
                </div>
              </>
            ) : (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  发送间隔 (ms)
                  <input
                    type="number"
                    value={intervalMs}
                    min={0}
                    max={120000}
                    step={100}
                    disabled={sending}
                    onChange={(e) => setIntervalMs(e.target.value)}
                    className="h-8 w-[88px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-input)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none disabled:opacity-60"
                  />
                </span>
                <span className="text-[11.5px] text-[var(--text-muted)]">防限流，建议 500-5000ms，速度过快容易导致群发消息频繁被限制！</span>
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={close}
              disabled={sending}
              className="rounded-lg bg-[var(--bg-input)] px-5 py-2.5 text-[13.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              关闭
            </button>
            <span
              title="关闭群发面板（发送过程中不可关闭，可先点击右上角「折叠」）"
              className="flex h-5 w-5 items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-secondary)]"
            >
              <CircleHelp size={13} />
            </span>
            <button
              type="button"
              onClick={() => {
                if (sending) {
                  stopRef.current = true
                } else {
                  void startBroadcast()
                }
              }}
              disabled={!sending && !canSend}
              className={cn(
                'inline-flex items-center gap-2 rounded-lg px-6 py-2.5 text-[13.5px] font-medium text-white shadow-sm transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50',
                sending ? 'bg-[#b45309]' : 'bg-[var(--accent)]',
              )}
            >
              {sending ? <Square size={14} /> : <Megaphone size={15} />}
              {sending
                ? `停止群发 (${progress?.done ?? 0}/${progress?.total ?? 0})`
                : `开始群发 (${selectedSeats.size * recipients.size})`}
            </button>
            <span
              title="将消息发送给所选坐席的每位接收联系人或群组；括号内为总发送条数（坐席数 × 接收对象数）"
              className="flex h-5 w-5 items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-secondary)]"
            >
              <CircleHelp size={13} />
            </span>
          </div>
        </div>
      }
    >
      <div className="grid gap-5 p-4 md:grid-cols-2">
        {/* ---------------- left column: seats + recipients ---------------- */}
        <div className="flex min-w-0 flex-col">
          <section className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="text-[12.5px] font-medium tracking-wide text-[var(--text-secondary)]">
                WHATSAPP 坐席（已选 {selectedSeats.size}）
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">
                {connected.length ? `${connected.length} 在线` : '暂无在线坐席'}
              </span>
            </div>
            <div className="mb-2.5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (!sending) setPickedSeats(new Set(connected.map((a) => a.id)))
                }}
                disabled={sending || connected.length === 0}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3.5 py-1 text-[12px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                全选
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!sending) setPickedSeats(new Set())
                }}
                disabled={sending || selectedSeats.size === 0}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3.5 py-1 text-[12px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                清空
              </button>
            </div>
            {accountsList.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--border-strong)] px-3 py-4 text-center text-[12px] text-[var(--text-secondary)]">
                还没有 WhatsApp 账号，请先添加账号并登录
              </div>
            ) : (
              <div className="scroll-thin grid max-h-[116px] grid-cols-2 gap-2 overflow-y-auto pr-0.5">
                {accountsList.map((a) => {
                  const online = a.status === 'connected'
                  const active = selectedSeats.has(a.id)
                  const title = accountTitle(a)
                  const sub = a.phone ? formatPhone(a.phone) : a.jid || a.id
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => online && toggleSeat(a.id)}
                      disabled={!online || sending}
                      title={online ? title : `${title}（未连接）`}
                      className={cn(
                        'flex min-w-0 items-center gap-2 rounded-lg border px-2 py-2 text-left transition',
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-color)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)]',
                        !online && 'cursor-not-allowed opacity-45',
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded border',
                          active ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border-strong)]',
                        )}
                      >
                        {active && <Check size={12} strokeWidth={3} />}
                      </span>
                      <Avatar jid={a.jid || a.id} name={title} url={a.avatar} size={26} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12px] font-medium leading-tight">{title}</span>
                        <span className="block truncate text-[10.5px] leading-tight text-[var(--text-secondary)]">{sub}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          <div className="mb-1.5 mt-3 flex items-center justify-between">
            <span className="text-[13px] text-[var(--text-secondary)]">接收联系人（已选 {recipients.size}）</span>
            {recipients.size > 0 && (
              <button
                type="button"
                disabled={sending}
                onClick={() => setRecipients(new Set())}
                className="text-[11.5px] text-[var(--accent-2)] hover:underline disabled:opacity-50"
              >
                清空已选
              </button>
            )}
          </div>
          <div className="relative">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input
              value={recipientQuery}
              onChange={(e) => setRecipientQuery(e.target.value)}
              disabled={sending}
              placeholder="搜索联系人/群"
              className="h-10 w-full rounded-lg border border-[var(--border-color)] bg-[var(--bg-input)] pl-9 pr-3 text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60 disabled:opacity-60"
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={selectAllFiltered}
              disabled={sending || filteredRecipients.length === 0}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1 text-[12px] font-medium transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              全选
            </button>
            <span title="选择当前筛选结果中的全部联系人与群组" className="flex h-[18px] w-[18px] items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-muted)]">
              <CircleHelp size={11} />
            </span>
            <button
              type="button"
              onClick={() => {
                if (!sending) setRecipients(new Set())
              }}
              disabled={sending || recipients.size === 0}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1 text-[12px] font-medium transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              清空
            </button>
            <span title="清空所有已选接收对象" className="flex h-[18px] w-[18px] items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-muted)]">
              <CircleHelp size={11} />
            </span>
            <div className="ml-auto flex items-center gap-1">
              {(
                [
                  { key: 'all', label: '全部', help: '显示联系人及群组' },
                  { key: 'contacts', label: '联系人', help: '仅显示联系人' },
                  { key: 'groups', label: '群组', help: '仅显示群组' },
                ] as const
              ).map((t) => (
                <React.Fragment key={t.key}>
                  <button
                    type="button"
                    onClick={() => setRecipientTab(t.key)}
                    disabled={sending}
                    className={cn(
                      'rounded-md border px-2.5 py-1 text-[12px] transition disabled:opacity-60',
                      recipientTab === t.key
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-2)]'
                        : 'border-[var(--border-color)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]',
                    )}
                  >
                    {t.label}
                  </button>
                  <span title={t.help} className="flex h-[18px] w-[18px] items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-muted)]">
                    <CircleHelp size={11} />
                  </span>
                </React.Fragment>
              ))}
            </div>
          </div>

          <div className="scroll-thin mt-2 max-h-[360px] min-h-[160px] overflow-y-auto rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 p-1.5">
            {filteredRecipients.length === 0 ? (
              <div className="flex h-full min-h-[140px] items-center justify-center px-3 text-center text-[12px] text-[var(--text-secondary)]">
                {recipientOptions.length === 0 ? '该账号暂未同步到联系人或群组' : '没有匹配的联系人或群组'}
              </div>
            ) : (
              <div className="space-y-1">
                {recipientSections.map((section) => {
                  const collapsed = collapsedGroups.has(section.id)
                  const total = section.members.length
                  const selectedCount = section.members.reduce((n, r) => n + (recipients.has(r.jid) ? 1 : 0), 0)
                  const allSelected = total > 0 && selectedCount === total
                  const someSelected = selectedCount > 0 && !allSelected
                  return (
                    <div key={section.id}>
                      <div className="flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition hover:bg-[var(--bg-hover)]">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={someSelected ? 'mixed' : allSelected}
                          aria-label={`${allSelected ? '取消全选' : '全选'}分组 ${section.name}`}
                          title={
                            total === 0
                              ? `分组「${section.name}」暂无可选接收对象`
                              : allSelected
                                ? `取消全选分组「${section.name}」内的 ${total} 个接收对象`
                                : `全选分组「${section.name}」内的 ${total} 个接收对象`
                          }
                          onClick={() => toggleGroupRecipients(section.members)}
                          disabled={sending || total === 0}
                          className={cn(
                            'flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded border transition disabled:opacity-40',
                            allSelected
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                              : someSelected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-2)]'
                                : 'border-[var(--border-strong)] bg-transparent',
                          )}
                        >
                          {allSelected ? <Check size={12} strokeWidth={3} /> : someSelected ? <Minus size={12} strokeWidth={3} /> : null}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleGroupCollapsed(section.id)}
                          aria-expanded={!collapsed}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          {collapsed ? (
                            <ChevronRight size={15} className="shrink-0 text-[var(--text-secondary)]" />
                          ) : (
                            <ChevronDown size={15} className="shrink-0 text-[var(--text-secondary)]" />
                          )}
                          <span
                            className={cn(
                              'truncate text-[12.5px] font-medium',
                              section.ungrouped ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]',
                            )}
                          >
                            {section.name}
                          </span>
                          <span className="ml-auto shrink-0 pl-2 text-[11.5px] tabular-nums text-[var(--text-secondary)]">{total}</span>
                        </button>
                      </div>
                      {!collapsed && total > 0 && (
                        <ul className="mt-0.5 space-y-0.5 pl-2">
                          {section.members.map((r) => {
                            const active = recipients.has(r.jid)
                            return (
                              <li key={r.jid}>
                                <button
                                  type="button"
                                  onClick={() => toggleRecipient(r.jid)}
                                  disabled={sending}
                                  className={cn(
                                    'flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition disabled:opacity-60',
                                    active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]',
                                  )}
                                >
                                  <span
                                    className={cn(
                                      'flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded border',
                                      active ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border-strong)]',
                                    )}
                                  >
                                    {active && <Check size={12} strokeWidth={3} />}
                                  </span>
                                  {r.kind === 'group' ? (
                                    <Avatar jid={r.jid} name={r.name} group size={34} />
                                  ) : (
                                    <Avatar jid={r.jid} name={r.name} url={r.avatar} size={34} />
                                  )}
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13px] font-medium leading-tight">{r.name}</span>
                                    {r.remark && <span className="block truncate text-[11.5px] leading-tight text-[#10b981]">备注: {r.remark}</span>}
                                    <span className="block truncate text-[11.5px] leading-tight text-[var(--text-secondary)]">
                                      {r.kind === 'group' ? '群组' : r.phone || jidUser(r.jid)}
                                    </span>
                                  </span>
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        {/* ---------------- right column: message composer ---------------- */}
        <div className="flex min-w-0 flex-col">
          <div className="mb-2 text-[13px] text-[var(--text-secondary)]">消息内容</div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
            {KIND_TABS.map((t) => (
              <div key={t.key} className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => {
                    if (!sending) setKind(t.key)
                  }}
                  disabled={sending}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12.5px] transition disabled:opacity-60',
                    kind === t.key
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-2)]'
                      : 'border-[var(--border-color)] bg-[var(--bg-input)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  {t.icon} {t.label}
                </button>
                <span
                  title={t.help}
                  className="flex h-[18px] w-[18px] items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-muted)]"
                >
                  <CircleHelp size={11} />
                </span>
              </div>
            ))}
          </div>

          <div className="mt-3 flex-1">
            {kind === 'text' && (
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                disabled={sending}
                spellCheck={false}
                placeholder="输入要群发的消息内容…"
                className="scroll-thin h-[286px] w-full resize-y rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)] p-3 text-[13.5px] leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60 disabled:opacity-70"
              />
            )}

            {(kind === 'image' || kind === 'video' || kind === 'voice' || kind === 'document' || kind === 'sticker') && (
              <div>
                <input ref={fileInputRef} type="file" accept={acceptFor(kind)} className="hidden" onChange={onPickFile} />
                {!mediaFile ? (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={sending}
                    className="flex h-[180px] w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-input)]/40 text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-60"
                  >
                    <Upload size={24} />
                    <span className="text-[13.5px] text-[var(--text-primary)]">点击选择{pickLabel(kind)}</span>
                    <span className="text-[11.5px] text-[var(--text-muted)]">
                      {kind === 'image'
                        ? '支持 jpg / png / webp 等图片格式'
                        : kind === 'video'
                          ? '支持 mp4 / mov / webm 等视频格式'
                          : kind === 'voice'
                            ? 'ogg / opus / webm 将作为语音消息发送，其他音频作为音频发送'
                            : kind === 'sticker'
                              ? '图片将转换为贴纸发送'
                              : '支持任意类型文件'}
                    </span>
                  </button>
                ) : (
                  <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/40 p-3">
                    {kind === 'image' && mediaPreview && (
                      <img src={mediaPreview} alt="" className="max-h-[190px] w-full rounded-lg object-contain" />
                    )}
                    {kind === 'sticker' && mediaPreview && (
                      <div className="flex h-[170px] items-center justify-center rounded-lg bg-[var(--bg-panel)]">
                        <img src={mediaPreview} alt="" className="max-h-[150px] max-w-[150px] object-contain" />
                      </div>
                    )}
                    {kind === 'video' && mediaPreview && (
                      <video src={mediaPreview} controls className="max-h-[190px] w-full rounded-lg bg-black object-contain" />
                    )}
                    {kind === 'voice' && mediaPreview && (
                      <audio src={mediaPreview} controls className="w-full" />
                    )}
                    {kind === 'document' && (
                      <div className="flex h-[120px] flex-col items-center justify-center gap-2 text-[var(--text-secondary)]">
                        <FileText size={34} />
                        <span className="max-w-full truncate px-3 text-[12.5px]">{mediaFile.name}</span>
                      </div>
                    )}
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-[12px] text-[var(--text-secondary)]">
                        {mediaFile.name} · {formatBytes(mediaFile.size)}
                      </span>
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => {
                          setMediaFile(null)
                          if (fileInputRef.current) fileInputRef.current.value = ''
                        }}
                        className="shrink-0 text-[12px] text-[var(--danger)] hover:underline disabled:opacity-50"
                      >
                        移除
                      </button>
                    </div>
                  </div>
                )}
                {(kind === 'image' || kind === 'video' || kind === 'document') && (
                  <div className="mt-3">
                    <div className={FIELD_LABEL_CLS}>附带说明（可选）</div>
                    <input
                      value={caption}
                      onChange={(e) => setCaption(e.target.value)}
                      disabled={sending}
                      placeholder="添加说明文字…"
                      className={INPUT_CLS}
                    />
                  </div>
                )}
              </div>
            )}

            {kind === 'contact' && (
              <div>
                <div className="mb-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCardMode('manual')}
                    disabled={sending}
                    className={cn(
                      'rounded-lg border px-3.5 py-1.5 text-[12.5px] transition disabled:opacity-60',
                      cardMode === 'manual'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-2)]'
                        : 'border-[var(--border-color)] bg-[var(--bg-input)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]',
                    )}
                  >
                    手动填写
                  </button>
                  <button
                    type="button"
                    onClick={() => setCardMode('pick')}
                    disabled={sending}
                    className={cn(
                      'rounded-lg border px-3.5 py-1.5 text-[12.5px] transition disabled:opacity-60',
                      cardMode === 'pick'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-2)]'
                        : 'border-[var(--border-color)] bg-[var(--bg-input)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]',
                    )}
                  >
                    从联系人选择
                  </button>
                </div>
                {cardMode === 'manual' ? (
                  <>
                    <div className={FIELD_LABEL_CLS}>名片姓名</div>
                    <input
                      value={cardName}
                      onChange={(e) => setCardName(e.target.value)}
                      disabled={sending}
                      placeholder="输入好友姓名"
                      className={INPUT_CLS}
                    />
                    <div className={`${FIELD_LABEL_CLS} mt-3`}>手机号</div>
                    <input
                      value={cardPhone}
                      onChange={(e) => setCardPhone(e.target.value)}
                      disabled={sending}
                      placeholder="含国家区号，例如 8613800000000"
                      className={INPUT_CLS}
                    />
                  </>
                ) : (
                  <>
                    <div className="relative">
                      <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
                      <input
                        value={cardSearch}
                        onChange={(e) => setCardSearch(e.target.value)}
                        disabled={sending}
                        placeholder="搜索联系人"
                        className={`${INPUT_CLS} pl-9`}
                      />
                    </div>
                    {selectedContactCards.length > 0 && (
                      <div className="mt-2 text-[12px] text-[var(--text-secondary)]">
                        已选 {selectedContactCards.length} 位联系人：
                        <span className="text-[var(--text-primary)]">{selectedContactCards.map((c) => c.name).join('、')}</span>
                      </div>
                    )}
                    <div className="scroll-thin mt-2 max-h-[220px] overflow-y-auto rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 p-1.5">
                      {cardContacts.length === 0 ? (
                        <div className="px-3 py-6 text-center text-[12px] text-[var(--text-secondary)]">没有匹配的联系人</div>
                      ) : (
                        <ul className="space-y-0.5">
                          {cardContacts.map((r) => {
                            const active = pickedCards.has(r.jid)
                            return (
                              <li key={r.jid}>
                                <button
                                  type="button"
                                  onClick={() => toggleCard(r.jid)}
                                  disabled={sending}
                                  className={cn(
                                    'flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition disabled:opacity-60',
                                    active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]',
                                  )}
                                >
                                  <span
                                    className={cn(
                                      'flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded border',
                                      active ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border-strong)]',
                                    )}
                                  >
                                    {active && <Check size={12} strokeWidth={3} />}
                                  </span>
                                  <Avatar jid={r.jid} name={r.name} url={r.avatar} size={30} />
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13px] leading-tight">{r.name}</span>
                                    <span className="block truncate text-[11.5px] leading-tight text-[var(--text-secondary)]">
                                      {r.phone ? formatPhone(r.phone) : ''}
                                    </span>
                                  </span>
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {kind === 'location' && (
              <div className="space-y-3">
                <div>
                  <div className={FIELD_LABEL_CLS}>位置名称</div>
                  <input value={locName} onChange={(e) => setLocName(e.target.value)} disabled={sending} placeholder="例如：公司 / 门店名称" className={INPUT_CLS} />
                </div>
                <div>
                  <div className={FIELD_LABEL_CLS}>地址（可选）</div>
                  <input value={locAddress} onChange={(e) => setLocAddress(e.target.value)} disabled={sending} placeholder="详细地址" className={INPUT_CLS} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className={FIELD_LABEL_CLS}>纬度</div>
                    <input value={locLat} onChange={(e) => setLocLat(e.target.value)} disabled={sending} placeholder="例如 3.1390" className={INPUT_CLS} />
                  </div>
                  <div>
                    <div className={FIELD_LABEL_CLS}>经度</div>
                    <input value={locLng} onChange={(e) => setLocLng(e.target.value)} disabled={sending} placeholder="例如 101.6869" className={INPUT_CLS} />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={useCurrentLocation}
                  disabled={locating || sending}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12.5px] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  {locating ? <Loader2 size={13} className="animate-spin" /> : <MapPin size={13} />} 使用当前位置
                </button>
              </div>
            )}

            {kind === 'poll' && (
              <div className="space-y-3">
                <div>
                  <div className={FIELD_LABEL_CLS}>投票问题</div>
                  <input value={pollName} onChange={(e) => setPollName(e.target.value)} disabled={sending} placeholder="输入投票问题" className={INPUT_CLS} />
                </div>
                <div>
                  <div className={FIELD_LABEL_CLS}>投票选项（每行一个，至少两个）</div>
                  <textarea
                    value={pollOptions}
                    onChange={(e) => setPollOptions(e.target.value)}
                    disabled={sending}
                    spellCheck={false}
                    placeholder={'选项一\n选项二\n选项三'}
                    className="scroll-thin h-[150px] w-full resize-y rounded-lg border border-[var(--border-color)] bg-[var(--bg-input)] p-3 text-[13.5px] leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60 disabled:opacity-60"
                  />
                  <div className="mt-1 text-[11.5px] text-[var(--text-muted)]">已解析 {pollOptionList.length} 个选项</div>
                </div>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="checkbox" checked={pollMulti} onChange={(e) => setPollMulti(e.target.checked)} disabled={sending} />
                  允许多选
                </label>
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
