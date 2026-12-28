import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Smile,
  Paperclip,
  Send,
  Mic,
  X,
  Image as ImageIcon,
  FileText,
  Sticker,
  MapPin,
  Contact,
  BarChart3,
  Trash2,
  Plus,
  Loader2,
  Reply,
  Pencil,
  Megaphone,
  Lock,
  Music,
  Film,
  Ban,
  Search,
  Check,
  Globe,
  Languages,
} from 'lucide-react'
import { useUi } from '../../state/store'
import { wa } from '../../protocol/client'
import { db } from '../../protocol/db'
import { formatPhone, jidUser, jidPlaceholderLabel, peerPhoneLabel } from '../../protocol/normalize'
import type { ChatDTO, MessageDTO } from '../../protocol/types'
import type { GroupSendRestriction } from '../../protocol/groupPermissions'
import {
  blobToStickerDataUrl,
  dataUrlToBlob,
  loadRecentStickers,
  removeRecentSticker,
  saveRecentSticker,
} from '../../state/stickers'
import { Avatar, IconBtn, Modal, cn, formatClock } from '../common'
import { ContextMenu, type MenuItem } from '../ContextMenu'
import { GiphyPanel, type GiphyItem } from './GiphyPanel'
import { translateText } from '../../state/translate'
import { TranslateSettingsModal } from '../modals/TranslateSettingsModal'

// per-chat drafts survive chat switches
const drafts = new Map<string, string>()

// tiny event bus so ChatView's drag&drop can hand files to the composer
type FilesHandler = (files: File[]) => void
const filesHandlers = new Set<FilesHandler>()
export function emitComposerFiles(files: File[]) {
  for (const h of filesHandlers) h(files)
}

const EMOJI_CATEGORIES: Array<{ name: string; emojis: string[] }> = [
  {
    name: '常用',
    emojis: ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😗', '😚', '😋', '😛', '😜', '🤪', '🤨', '🧐', '🤓', '😎', '🥳', '😏', '😒', '😞', '😔', '😟', '😕', '🙁', '😣', '😖', '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '😡', '🤬', '🤯', '😳', '🥵', '🥶', '😱', '😨', '😰', '😥', '😓', '🤗', '🤔', '🤭', '🤫', '🤥', '😶', '😐', '😑', '😬', '🙄', '😯', '😦', '😧', '😮', '😲', '🥱', '😴', '🤤', '😪', '😵', '🤐', '🥴', '🤢', '🤮', '🤧', '😷', '🤒', '🤕', '🤑', '🤠', '😈', '👿', '👹', '👺', '🤡', '💩', '👻', '💀', '👽', '🤖', '🎃', '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾'],
  },
  {
    name: '手势',
    emojis: ['👋', '🤚', '🖐️', '✋', '🖖', '👌', '🤌', '🤏', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '🖕', '👇', '☝️', '👍', '👎', '✊', '👊', '🤛', '🤜', '👏', '🙌', '👐', '🤲', '🤝', '🙏', '✍️', '💅', '🤳', '💪', '🦾', '🦵', '🦶', '👂', '🦻', '👃', '🧠', '🦷', '🦴', '👀', '👁️', '👅', '👄', '💋', '🩸'],
  },
  {
    name: '心与符号',
    emojis: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝', '💟', '☮️', '✝️', '☪️', '🕉️', '☸️', '✡️', '🔯', '🕎', '☯️', '☦️', '🛐', '⛎', '♈', '♉', '♊', '♋', '♌', '♍', '♎', '♏', '♐', '♑', '♒', '♓', '🆔', '⚛️', '🉑', '☢️', '☣️', '📴', '📳', '🈶', '🈚', '🈸', '🈺', '🈷️', '✴️', '🆚', '💮', '🉐', '㊙️', '㊗️', '🈴', '🈵', '🈹', '🈲', '🅰️', '🅱️', '🆎', '🆑', '🅾️', '🆘', '❌', '⭕', '🛑', '⛔', '📛', '🚫', '💯', '💢', '♨️', '🚷', '🚯', '🚳', '🚱', '🔞', '📵', '🚭', '❗', '❕', '❓', '❔', '‼️', '⁉️', '🔅', '🔆', '〽️', '⚠️', '🚸', '🔱', '⚜️', '🔰', '♻️', '✅', '🈯', '💹', '❇️', '✳️', '❎', '🌐', '💠', 'Ⓜ️', '🌀', '💤', '🏧', '🚾', '♿', '🅿️', '🈳', '🈂️', '🛂', '🛃', '🛄', '🛅'],
  },
  {
    name: '活动与物品',
    emojis: ['⚽', '🏀', '🏈', '⚾', '🥎', '🎾', '🏐', '🏉', '🥏', '🎱', '🪀', '🏓', '🏸', '🏒', '🏑', '🥍', '🏏', '🥅', '⛳', '🪁', '🏹', '🎣', '🤿', '🥊', '🥋', '🎽', '🛹', '🛷', '⛸️', '🥌', '🎿', '⛷️', '🏂', '🪂', '🏋️', '🤼', '🤸', '⛹️', '🤺', '🤾', '🏌️', '🏇', '🧘', '🏄', '🏊', '🤽', '🚣', '🧗', '🚵', '🚴', '🏆', '🥇', '🥈', '🥉', '🏅', '🎖️', '🏵️', '🎗️', '🎫', '🎟️', '🎪', '🤹', '🎭', '🩰', '🎨', '🎬', '🎤', '🎧', '🎼', '🎹', '🥁', '🎷', '🎺', '🎸', '🪕', '🎻', '🎲', '♟️', '🎯', '🎳', '🎮', '🎰', '🧩', '🎁', '🎉', '🎊', '🎈', '🎂', '🍰', '🧁', '🍾', '🍷', '🍸', '🍹', '🍺', '🍻', '🥂', '🥃', '☕', '🍵', '🧋', '🥤', '🍎', '🍌', '🍉', '🍇', '🍓', '🫐', '🍒', '🍑', '🥭', '🍍', '🥥', '🥝', '🍅', '🥑', '🍆', '🥔', '🥕', '🌽', '🌶️', '🥒', '🥬', '🥦', '🍄', '🧄', '🧅', '🥜', '🌰', '🍞', '🥐', '🥖', '🥨', '🧀', '🍳', '🥞', '🧇', '🥓', '🍔', '🍟', '🍕', '🌭', '🥪', '🌮', '🌯', '🍜', '🍝', '🍣', '🍱', '🍤', '🍙', '🍚', '🍥', '🥟', '🍦', '🍩', '🍪', '🎂', '🍫', '🍬', '🍭', '🍮', '🍯'],
  },
  {
    name: '物件与自然',
    emojis: ['⌚', '📱', '💻', '⌨️', '🖥️', '🖨️', '🖱️', '🖲️', '🕹️', '🗜️', '💽', '💾', '💿', '📀', '📼', '📷', '📸', '📹', '🎥', '📽️', '🎞️', '📞', '☎️', '📟', '📠', '📺', '📻', '🎙️', '🎚️', '🎛️', '🧭', '⏱️', '⏲️', '⏰', '🕰️', '⌛', '⏳', '📡', '🔋', '🔌', '💡', '🔦', '🕯️', '🪔', '🧯', '🛢️', '💸', '💵', '💴', '💶', '💷', '💰', '💳', '💎', '⚖️', '🧰', '🔧', '🔨', '⚒️', '🛠️', '⛏️', '🔩', '⚙️', '🧱', '⛓️', '🧲', '🔫', '💣', '🧨', '🪓', '🔪', '🗡️', '⚔️', '🛡️', '🚬', '⚰️', '⚱️', '🏺', '🔮', '📿', '🧿', '💈', '⚗️', '🔭', '🔬', '🕳️', '🩹', '💊', '💉', '🩸', '🧬', '🦠', '🧫', '🧪', '🌡️', '🧹', '🧺', '🧻', '🚽', '🚰', '🚿', '🛁', '🛀', '🧼', '🪒', '🧴', '🧷', '🧵', '🧶', '🧳', '🌍', '🌎', '🌏', '🌐', '🗺️', '🗾', '🧭', '🏔️', '⛰️', '🌋', '🗻', '🏕️', '🏖️', '🏜️', '🏝️', '🏞️', '🏟️', '🏛️', '🏗️', '🧱', '🏘️', '🏚️', '🏠', '🏡', '🏢', '🏣', '🏤', '🏥', '🏦', '🏨', '🏩', '🏪', '🏫', '🏬', '🏭', '🏯', '🏰', '💒', '🗼', '🗽', '⛪', '🕌', '🛕', '🕍', '⛩️', '🕋', '⛲', '⛺', '🌁', '🌃', '🏙️', '🌄', '🌅', '🌆', '🌇', '🌉', '♨️', '🎠', '🎡', '🎢', '💈', '🎪', '🚂', '🚃', '🚄', '🚅', '🚆', '🚇', '🚈', '🚉', '🚊', '🚝', '🚞', '🚋', '🚌', '🚍', '🚎', '🚐', '🚑', '🚒', '🚓', '🚔', '🚕', '🚖', '🚗', '🚘', '🚙', '🚚', '🚛', '🚜', '🏎️', '🏍️', '🛵', '🛺', '🚲', '🛴', '🚨', '🚔', '🚍', '🚘', '🚖', '✈️', '🛩️', '🛫', '🛬', '🪂', '💺', '🚁', '🚟', '🚠', '🚡', '🛰️', '🚀', '🛸', '🌠', '🌌', '🌑', '🌒', '🌓', '🌔', '🌕', '🌖', '🌗', '🌘', '🌙', '🌚', '🌛', '🌜', '☀️', '🌝', '🌞', '⭐', '🌟', '💫', '✨', '☄️', '💥', '🔥', '🌪️', '🌈', '☔', '💧', '🌊', '❄️', '☃️', '⛄', '🌬️', '💨', '🌫️', '🌡️', '☀️', '🌤️', '⛅', '🌥️', '☁️', '🌦️', '🌧️', '⛈️', '🌩️', '🌨️', '🌪️', '🌫️', '🌸', '💮', '🏵️', '🌹', '🥀', '🌺', '🌻', '🌼', '🌷', '🌱', '🌲', '🌳', '🌴', '🌵', '🌾', '🌿', '☘️', '🍀', '🍁', '🍂', '🍃', '🍇', '🍈', '🍉', '🍊', '🍋', '🍌', '🍍', '🥭', '🍎', '🍏', '🍐', '🍑', '🍒', '🍓', '🫐', '🥝', '🍅', '🫒', '🥥'],
  },
]

type PreviewKind = 'image' | 'video' | 'document' | 'audio'

interface PreviewItem {
  file: File
  kind: PreviewKind
  url: string
}

interface Rect {
  x: number
  y: number
}

export function Composer({ chat, isGroup, restricted }: { chat: ChatDTO; isGroup: boolean; restricted?: GroupSendRestriction }) {
  const conn = useUi((s) => s.conn)
  const me = useUi((s) => s.me)
  const replyTo = useUi((s) => s.replyTo)
  const editing = useUi((s) => s.editing)
  const replyToMessage = useUi((s) => s.replyToMessage)
  const editMessageStart = useUi((s) => s.editMessageStart)
  const toast = useUi((s) => s.toast)
  const selectChat = useUi((s) => s.selectChat)

  const connected = conn.status === 'connected'
  const accountId = useUi((s) => s.activeAccountId) || ''
  const draftKey = `${accountId}:${chat.jid}`
  const getDraft = () => drafts.get(draftKey) || ''
  const putDraft = (v: string) => {
    if (v) drafts.set(draftKey, v)
    else drafts.delete(draftKey)
  }
  const [text, setTextState] = useState(() => drafts.get(draftKey) || '')
  const setText = (v: string) => {
    setTextState(v)
    putDraft(v)
  }
  const [pickerTab, setPickerTab] = useState<'emoji' | 'gif' | 'sticker' | null>(null)
  const [emojiCat, setEmojiCat] = useState(0)
  const [recentStickers, setRecentStickers] = useState<string[]>(() => loadRecentStickers())
  const [attachAt, setAttachAt] = useState<Rect | null>(null)
  const [sending, setSending] = useState(false)
  const [previews, setPreviews] = useState<PreviewItem[]>([])
  const [previewCaption, setPreviewCaption] = useState('')
  const [previewSending, setPreviewSending] = useState(false)
  const [locModal, setLocModal] = useState<{ name: string; address: string; lat: string; lng: string; locating?: boolean } | null>(null)
  const [contactModal, setContactModal] = useState<{ name: string; phone: string } | null>(null)
  const [contactTab, setContactTab] = useState<'list' | 'manual'>('list')
  const [contactQuery, setContactQuery] = useState('')
  const [contactSelected, setContactSelected] = useState<string[]>([])
  const storeContacts = useUi((s) => s.contacts)
  const [pollModal, setPollModal] = useState<{ name: string; options: string[]; multiple: boolean; count: number } | null>(null)
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)

  // ---- translation preview / pre-send translation ----
  const translateSettings = useUi((s) => s.translateSettings)
  const translateSettingsKey = `${translateSettings?.autoTranslateOutgoing === true}|${translateSettings?.from || ''}|${translateSettings?.to || ''}|${(translateSettings?.enabledProviders || []).join(',')}`
  const [showTranslateSettings, setShowTranslateSettings] = useState(false)
  const [translatedText, setTranslatedText] = useState('')
  const [translating, setTranslating] = useState(false)
  const [translateError, setTranslateError] = useState('')
  const translatingRef = useRef(false)
  const translatedTextRef = useRef('')
  const translateErrorRef = useRef('')
  const lastTranslatedSourceRef = useRef('')
  const translateSeqRef = useRef(0)
  const translateTimerRef = useRef<any>(null)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const imgVideoInputRef = useRef<HTMLInputElement>(null)
  const docInputRef = useRef<HTMLInputElement>(null)
  const audioInputRef = useRef<HTMLInputElement>(null)
  const stickerInputRef = useRef<HTMLInputElement>(null)
  const typingTimerRef = useRef<any>(null)
  const typingSentRef = useRef(false)
  const lastTypingSentRef = useRef(0)
  const draftBeforeEditRef = useRef<string>('')

  // recording
  const [recording, setRecording] = useState(false)
  const [recSeconds, setRecSeconds] = useState(0)
  const recRef = useRef<{ recorder: MediaRecorder; stream: MediaStream; chunks: Blob[]; cancelled: boolean; timer: any; startedAt: number } | null>(null)

  // restore draft / editing state when chat changes
  useEffect(() => {
    const d = drafts.get(draftKey) || ''
    setTextState(d)
    setPickerTab(null)
    setAttachAt(null)
    setMentionQuery(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.jid, accountId])

  // when editing starts, load message text into the composer
  useEffect(() => {
    if (editing) {
      draftBeforeEditRef.current = drafts.get(draftKey) || ''
      setTextState(editing.content.text || editing.text || '')
      textareaRef.current?.focus()
    } else {
      setTextState(drafts.get(draftKey) || '')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.msgId])

  // autosize textarea
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(140, el.scrollHeight) + 'px'
  }, [text])

  // drag&drop files from ChatView
  useEffect(() => {
    const handler = (files: File[]) => addFiles(files)
    filesHandlers.add(handler)
    return () => {
      filesHandlers.delete(handler)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.jid])

  useEffect(() => {
    return () => {
      // stop recording on unmount
      const r = recRef.current
      if (r) {
        r.cancelled = true
        try {
          r.recorder.stop()
        } catch {
          // ignore
        }
        r.stream.getTracks().forEach((t) => t.stop())
        clearInterval(r.timer)
        recRef.current = null
      }
    }
  }, [])

  // ---- typing presence ----
  const signalTyping = (value: string) => {
    if (!connected || !value.trim()) return
    const now = Date.now()
    if (!typingSentRef.current || now - lastTypingSentRef.current > 2500) {
      typingSentRef.current = true
      lastTypingSentRef.current = now
      void wa.sendTyping(chat.jid, 'composing')
    }
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current)
    typingTimerRef.current = setTimeout(() => {
      typingSentRef.current = false
      void wa.sendTyping(chat.jid, 'paused')
    }, 2200)
  }

  // ---- mentions (groups) ----
  const group = isGroup ? db.getGroup(chat.jid) : undefined
  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null || !group) return []
    const q = mentionQuery.toLowerCase()
    return group.participants
      .filter((p) => p.jid !== me?.jid && p.jid !== me?.lid)
      .map((p) => {
        const contact = db.getContact(p.jid) || db.getContact(p.lid || '')
        const name = p.name || p.notify || contact?.name || contact?.notify || peerPhoneLabel(p.phone, p.jid)
        const num = p.phone || (p.jid.endsWith('@s.whatsapp.net') ? jidUser(p.jid) : '')
        return { jid: p.jid, name, num }
      })
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.num.includes(q))
      .slice(0, 8)
  }, [mentionQuery, group, me?.jid, me?.lid])

  const onTextChange = (v: string) => {
    setText(v)
    signalTyping(v)
    if (isGroup) {
      const m = /@([^\s@]*)$/.exec(v)
      if (m) setMentionQuery(m[1])
      else setMentionQuery(null)
    }
  }

  const insertMention = (c: { jid: string; name: string; num: string }) => {
    const el = textareaRef.current
    const token = c.num ? `@${c.num}` : `@${c.name}`
    const cur = text
    if (el) {
      const pos = el.selectionStart ?? cur.length
      const before = cur.slice(0, pos)
      const m = /@([^\s@]*)$/.exec(before)
      const start = m ? pos - m[0].length : pos
      const next = cur.slice(0, start) + token + ' ' + cur.slice(pos)
      setText(next)
      requestAnimationFrame(() => {
        el.focus()
        const p = start + token.length + 1
        el.setSelectionRange(p, p)
      })
    } else {
      setText(cur + token + ' ')
    }
    setMentionQuery(null)
  }

  const computeMentions = (value: string): string[] | undefined => {
    if (!isGroup || !group) return undefined
    const nums = new Set<string>()
    const re = /@(\d{5,})/g
    let m: RegExpExecArray | null
    let count = 0
    while ((m = re.exec(value)) && count < 50) {
      nums.add(m[1])
      count++
    }
    if (!nums.size) return undefined
    const list: string[] = []
    for (const num of nums) {
      const p = group.participants.find((x) => (x.phone && x.phone === num) || jidUser(x.jid) === num)
      list.push(p?.jid || `${num}@s.whatsapp.net`)
    }
    return list
  }

  // ---- translation (input preview + pre-send replacement) ----
  const runTranslate = async (sourceText: string): Promise<string> => {
    const cfg = useUi.getState().translateSettings
    if (!cfg || cfg.autoTranslateOutgoing !== true) return ''
    const seq = ++translateSeqRef.current
    translatingRef.current = true
    setTranslating(true)
    setTranslateError('')
    translateErrorRef.current = ''
    try {
      const r = await translateText({
        from: cfg.from || 'auto',
        to: cfg.to || 'en',
        content: sourceText,
        enabledProviders: cfg.enabledProviders,
      })
      if (seq !== translateSeqRef.current || useUi.getState().translateSettings.autoTranslateOutgoing !== true) return ''
      const out = r || ''
      translatedTextRef.current = out
      lastTranslatedSourceRef.current = sourceText
      setTranslatedText(out)
      return out
    } catch (e: any) {
      if (seq !== translateSeqRef.current) return ''
      const msg = e?.message || String(e)
      translateErrorRef.current = msg
      translatedTextRef.current = ''
      setTranslateError(msg)
      setTranslatedText('')
      return ''
    } finally {
      if (seq === translateSeqRef.current) {
        translatingRef.current = false
        setTranslating(false)
      }
    }
  }

  const clearTranslatePreview = () => {
    translateSeqRef.current++
    if (translateTimerRef.current) {
      clearTimeout(translateTimerRef.current)
      translateTimerRef.current = null
    }
    translatingRef.current = false
    translatedTextRef.current = ''
    translateErrorRef.current = ''
    setTranslatedText('')
    setTranslateError('')
    setTranslating(false)
    lastTranslatedSourceRef.current = text
  }

  // Settings changed: drop in-flight preview responses and reset the preview.
  useEffect(() => {
    translateSeqRef.current++
    if (translateTimerRef.current) {
      clearTimeout(translateTimerRef.current)
      translateTimerRef.current = null
    }
    translatingRef.current = false
    translatedTextRef.current = ''
    translateErrorRef.current = ''
    lastTranslatedSourceRef.current = ''
    setTranslatedText('')
    setTranslateError('')
    setTranslating(false)
  }, [translateSettingsKey])

  // Debounced input translation preview (~400ms after typing stops).
  useEffect(() => {
    const cfg = useUi.getState().translateSettings
    if (editing || !cfg || cfg.autoTranslateOutgoing !== true || !text.trim()) {
      if (translateTimerRef.current) {
        clearTimeout(translateTimerRef.current)
        translateTimerRef.current = null
      }
      translateSeqRef.current++
      translatingRef.current = false
      translatedTextRef.current = ''
      translateErrorRef.current = ''
      lastTranslatedSourceRef.current = ''
      setTranslatedText('')
      setTranslateError('')
      setTranslating(false)
      return
    }
    if (text === lastTranslatedSourceRef.current) return
    if (translateTimerRef.current) clearTimeout(translateTimerRef.current)
    translateTimerRef.current = setTimeout(() => {
      translateTimerRef.current = null
      void runTranslate(text)
    }, 400)
    return () => {
      if (translateTimerRef.current) {
        clearTimeout(translateTimerRef.current)
        translateTimerRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, translateSettingsKey, editing?.msgId])

  const resetTranslatePreviewState = () => {
    translateSeqRef.current++
    if (translateTimerRef.current) {
      clearTimeout(translateTimerRef.current)
      translateTimerRef.current = null
    }
    translatingRef.current = false
    translatedTextRef.current = ''
    translateErrorRef.current = ''
    lastTranslatedSourceRef.current = ''
    setTranslatedText('')
    setTranslateError('')
    setTranslating(false)
  }

  // ---- send / edit ----
  const send = async () => {
    const value = text.trim()
    if (!value || sending) return
    setSending(true)
    try {
      if (editing) {
        await wa.editMessage(chat.jid, editing.msgId, value)
        editMessageStart(null)
        setText(draftBeforeEditRef.current)
        putDraft(draftBeforeEditRef.current)
      } else {
        let outgoingText = value
        const cfg = useUi.getState().translateSettings
        if (cfg && cfg.autoTranslateOutgoing === true) {
          // (a) debounce timer still pending → run immediately
          if (translateTimerRef.current) {
            clearTimeout(translateTimerRef.current)
            translateTimerRef.current = null
            await runTranslate(value)
          } else if (translatingRef.current) {
            // (b) request in flight → wait up to 8s
            const waitStart = Date.now()
            while (translatingRef.current && Date.now() - waitStart < 8000) {
              await new Promise((r) => setTimeout(r, 50))
            }
          } else if (!translatedTextRef.current || lastTranslatedSourceRef.current.trim() !== value) {
            // (c) no matching cached translation → translate now
            await runTranslate(value)
          }
          if (translatedTextRef.current) {
            outgoingText = translatedTextRef.current
          } else if (translateErrorRef.current) {
            // (d) failure fallback: let the user choose to send the original text
            const ok = confirm(`翻译失败: ${translateErrorRef.current}\n是否以原文发送?`)
            if (!ok) return
          }
        }
        resetTranslatePreviewState()
        const mentions = computeMentions(outgoingText)
        await wa.sendText(chat.jid, outgoingText, { replyTo: replyTo || undefined, mentions })
        replyToMessage(null)
        setText('')
        setMentionQuery(null)
      }
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current)
      typingSentRef.current = false
      void wa.sendTyping(chat.jid, 'paused')
    } catch (err: any) {
      toast(`发送失败: ${err?.message || err}`, 'error')
    } finally {
      setSending(false)
      textareaRef.current?.focus()
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !(e.nativeEvent as any).isComposing) {
      e.preventDefault()
      void send()
    }
    if (e.key === 'Escape') {
      if (replyTo) replyToMessage(null)
      if (editing) {
        editMessageStart(null)
        setText(draftBeforeEditRef.current)
      }
    }
  }

  const insertEmoji = (emoji: string) => {
    const el = textareaRef.current
    const cur = text
    if (el) {
      const start = el.selectionStart ?? cur.length
      const end = el.selectionEnd ?? cur.length
      const next = cur.slice(0, start) + emoji + cur.slice(end)
      setText(next)
      signalTyping(next)
      requestAnimationFrame(() => {
        el.focus()
        const p = start + emoji.length
        el.setSelectionRange(p, p)
      })
    } else {
      setText(cur + emoji)
    }
  }

  // ---- files ----
  const addFiles = (files: File[]) => {
    if (!files.length) return
    if (restricted) {
      toast(restricted.reason === 'announce' ? '只有群管理员可以发送消息' : '你已不在该群组中，无法发送消息', 'info')
      return
    }
    const items: PreviewItem[] = []
    for (const f of files) {
      if (f.type.startsWith('image/')) items.push({ file: f, kind: 'image', url: URL.createObjectURL(f) })
      else if (f.type.startsWith('video/')) items.push({ file: f, kind: 'video', url: URL.createObjectURL(f) })
      else if (f.type.startsWith('audio/')) items.push({ file: f, kind: 'audio', url: URL.createObjectURL(f) })
      else items.push({ file: f, kind: 'document', url: '' })
    }
    setPreviews((prev) => [...prev, ...items])
  }

  const closePreview = () => {
    setPreviews([])
    setPreviewCaption('')
  }

  const sendPreview = async () => {
    const item = previews[0]
    if (!item || previewSending) return
    setPreviewSending(true)
    try {
      await wa.sendMedia(chat.jid, item.file, item.kind, { caption: previewCaption.trim() || undefined, fileName: item.file.name, replyTo: replyTo || undefined })
      if (item.url) URL.revokeObjectURL(item.url)
      setPreviewCaption('')
      setPreviews((prev) => prev.slice(1))
      replyToMessage(null)
    } catch (err: any) {
      toast(`发送失败: ${err?.message || err}`, 'error')
    } finally {
      setPreviewSending(false)
    }
  }

  const onPickSticker = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    for (const f of files) {
      try {
        await wa.sendMedia(chat.jid, f, 'sticker')
        try {
          const dataUrl = await blobToStickerDataUrl(f)
          saveRecentSticker(dataUrl)
          setRecentStickers(loadRecentStickers())
        } catch {
          // ignore saving failure
        }
      } catch (err: any) {
        toast(`贴纸发送失败: ${err?.message || err}`, 'error')
      }
    }
  }

  const sendStickerUrl = async (dataUrl: string) => {
    if (!connected) {
      toast('正在连接… 恢复连接后即可发送消息', 'info')
      return
    }
    try {
      const blob = await dataUrlToBlob(dataUrl)
      const file = new File([blob], 'sticker.webp', { type: blob.type || 'image/webp' })
      await wa.sendMedia(chat.jid, file, 'sticker', { replyTo: replyTo || undefined })
      replyToMessage(null)
      setPickerTab(null)
    } catch (err: any) {
      toast(`贴纸发送失败: ${err?.message || err}`, 'error')
    }
  }

  const fetchGiphyBlob = async (url: string): Promise<Blob> => {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`资源下载失败 (${res.status})`)
    return await res.blob()
  }

  const sendGiphySticker = async (item: GiphyItem) => {
    if (!connected) {
      toast('正在连接… 恢复连接后即可发送消息', 'info')
      return
    }
    const img = item.images || {}
    const url =
      img.fixed_width?.webp ||
      img.fixed_width_small?.webp ||
      img.original?.webp ||
      img.fixed_width?.url ||
      img.original?.url ||
      item.url
    try {
      if (!url) throw new Error('贴纸地址无效')
      const blob = await fetchGiphyBlob(url)
      const type = blob.type || 'image/webp'
      const file = new File([blob], 'sticker.webp', { type })
      await wa.sendMedia(chat.jid, file, 'sticker', { replyTo: replyTo || undefined })
      replyToMessage(null)
      setPickerTab(null)
    } catch (err: any) {
      toast(`贴纸发送失败: ${err?.message || err}`, 'error')
      throw err
    }
  }

  const sendGiphyGif = async (item: GiphyItem) => {
    if (!connected) {
      toast('正在连接… 恢复连接后即可发送消息', 'info')
      return
    }
    const img = item.images || {}
    const mp4 = img.original?.mp4 || img.fixed_width?.mp4 || img.downsized_medium?.mp4 || img.downsized?.mp4 || img.looping?.mp4
    const fallback = img.original?.url || img.fixed_width?.url || item.url
    try {
      if (mp4) {
        const blob = await fetchGiphyBlob(mp4)
        const file = new File([blob], 'giphy.mp4', { type: 'video/mp4' })
        await wa.sendMedia(chat.jid, file, 'video', { gif: true, replyTo: replyTo || undefined })
      } else if (fallback) {
        const blob = await fetchGiphyBlob(fallback)
        const isWebp = (blob.type || '').includes('webp') || fallback.includes('.webp')
        const file = new File([blob], isWebp ? 'giphy.webp' : 'giphy.gif', { type: blob.type || (isWebp ? 'image/webp' : 'image/gif') })
        if (isWebp) await wa.sendMedia(chat.jid, file, 'sticker', { replyTo: replyTo || undefined })
        else await wa.sendMedia(chat.jid, file, 'image', { replyTo: replyTo || undefined })
      } else {
        throw new Error('GIF 地址无效')
      }
      replyToMessage(null)
      setPickerTab(null)
    } catch (err: any) {
      toast(`GIF 发送失败: ${err?.message || err}`, 'error')
      throw err
    }
  }

  const onPaste = (e: React.ClipboardEvent) => {
    const files: File[] = []
    for (const item of Array.from(e.clipboardData?.items || [])) {
      if (item.kind === 'file') {
        const f = item.getAsFile()
        if (f) files.push(f)
      }
    }
    if (files.length) {
      e.preventDefault()
      addFiles(files)
    }
  }

  // ---- voice recording ----
  const startRecording = async () => {
    if (!connected) return
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast('当前浏览器不支持录音', 'error')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const candidates = ['audio/ogg; codecs=opus', 'audio/webm; codecs=opus', 'audio/webm', 'audio/mp4']
      const mime = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || ''
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      const chunks: Blob[] = []
      const state = {
        recorder,
        stream,
        chunks,
        cancelled: false,
        startedAt: Date.now(),
        timer: 0 as any,
      }
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size) chunks.push(ev.data)
      }
      recorder.onstop = async () => {
        clearInterval(state.timer)
        stream.getTracks().forEach((t) => t.stop())
        recRef.current = null
        setRecording(false)
        if (state.cancelled) return
        const blob = new Blob(chunks, { type: mime || 'audio/webm' })
        try {
          await wa.sendMedia(chat.jid, blob, 'ptt')
        } catch (err: any) {
          toast(`语音发送失败: ${err?.message || err}`, 'error')
        }
      }
      recRef.current = state
      recorder.start(250)
      setRecording(true)
      setRecSeconds(0)
      void wa.sendTyping(chat.jid, 'recording')
      state.timer = setInterval(() => setRecSeconds(Math.floor((Date.now() - state.startedAt) / 1000)), 250)
    } catch (err: any) {
      toast(`无法访问麦克风: ${err?.message || err}`, 'error')
    }
  }

  const stopRecording = (cancel: boolean) => {
    const r = recRef.current
    if (!r) return
    r.cancelled = cancel
    try {
      r.recorder.stop()
    } catch {
      // ignore
    }
    void wa.sendTyping(chat.jid, 'paused')
  }

  // ---- location / contact / poll ----
  const sendLocation = async () => {
    if (!locModal) return
    const lat = Number(locModal.lat)
    const lng = Number(locModal.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      toast('请输入有效的经纬度', 'error')
      return
    }
    try {
      await wa.sendLocation(chat.jid, { lat, lng, name: locModal.name.trim() || undefined, address: locModal.address.trim() || undefined })
      setLocModal(null)
    } catch (err: any) {
      toast(err?.message || '位置发送失败', 'error')
    }
  }

  const locateMe = () => {
    if (!navigator.geolocation) {
      toast('浏览器不支持定位', 'error')
      return
    }
    setLocModal((m) => (m ? { ...m, locating: true } : m))
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocModal((m) => (m ? { ...m, lat: pos.coords.latitude.toFixed(6), lng: pos.coords.longitude.toFixed(6), locating: false } : m))
      },
      (err) => {
        toast(`定位失败: ${err.message}`, 'error')
        setLocModal((m) => (m ? { ...m, locating: false } : m))
      },
      { enableHighAccuracy: true, timeout: 10000 },
    )
  }

  const sendContact = async () => {
    if (!contactModal) return
    const name = contactModal.name.trim()
    const phone = contactModal.phone.replace(/\D/g, '')
    if (!name || !phone) {
      toast('请填写姓名和手机号', 'error')
      return
    }
    try {
      await wa.sendContacts(chat.jid, [{ name, phone }])
      setContactModal(null)
    } catch (err: any) {
      toast(err?.message || '联系人发送失败', 'error')
    }
  }

  // ---- contact picker (select from own address book) ----
  const openContactPicker = () => {
    setContactTab('list')
    setContactQuery('')
    setContactSelected([])
    setContactModal({ name: '', phone: '' })
  }

  const contactChoices = useMemo(() => {
    const map = new Map<string, { key: string; jid: string; name: string; phone: string; avatar?: string | null }>()
    const selfJids = new Set([me?.jid, me?.lid].filter(Boolean) as string[])
    const selfPhone = String(me?.phone || '').replace(/\D/g, '')
    const add = (c: any) => {
      const jid = String(c?.jid || '')
      if (!jid || jid.endsWith('@g.us')) return
      if (selfJids.has(jid)) return
      const phone = String(c.phone || (jid.endsWith('@s.whatsapp.net') ? jidUser(jid) : '')).replace(/\D/g, '')
      if (!phone) return
      if (selfPhone && phone === selfPhone) return
      const name = String(c.name || c.notify || c.username || formatPhone(phone) || jidPlaceholderLabel(jid)).trim()
      if (!name) return
      if (map.has(jid)) return
      map.set(jid, { key: jid, jid, name, phone, avatar: c.avatar || undefined })
    }
    for (const c of storeContacts) add(c)
    for (const c of db.allContacts()) add(c)
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  }, [storeContacts, me?.jid, me?.lid, me?.phone])

  const contactFiltered = useMemo(() => {
    const q = contactQuery.trim().toLowerCase()
    const qd = q.replace(/\D/g, '')
    const list = !q
      ? contactChoices
      : contactChoices.filter((c) => c.name.toLowerCase().includes(q) || (qd.length > 0 && c.phone.includes(qd)))
    return list.slice(0, 300)
  }, [contactChoices, contactQuery])

  const toggleContact = (key: string) => {
    setContactSelected((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]))
  }

  const sendSelectedContacts = async () => {
    const chosen = contactChoices.filter((c) => contactSelected.includes(c.key))
    if (!chosen.length) {
      toast('请至少选择一个联系人', 'info')
      return
    }
    try {
      await wa.sendContacts(
        chat.jid,
        chosen.map((c) => ({ name: c.name, phone: c.phone })),
      )
      setContactModal(null)
    } catch (err: any) {
      toast(err?.message || '联系人发送失败', 'error')
    }
  }

  const sendPoll = async () => {
    if (!pollModal) return
    const name = pollModal.name.trim()
    const options = pollModal.options.map((o) => o.trim()).filter(Boolean)
    if (!name || options.length < 2) {
      toast('请填写投票问题和至少两个选项', 'error')
      return
    }
    try {
      await wa.sendPoll(chat.jid, { name, options, selectableCount: pollModal.multiple ? Math.max(1, pollModal.count) : 1 })
      setPollModal(null)
    } catch (err: any) {
      toast(err?.message || '投票发送失败', 'error')
    }
  }

  const attachItems: MenuItem[] = [
    { label: '图片和视频', icon: <ImageIcon size={16} />, onClick: () => imgVideoInputRef.current?.click() },
    { label: '文档 / 文件', icon: <FileText size={16} />, onClick: () => docInputRef.current?.click() },
    { label: '音频', icon: <Music size={16} />, onClick: () => audioInputRef.current?.click() },
    { label: '贴纸', icon: <Sticker size={16} />, onClick: () => stickerInputRef.current?.click() },
    { label: 'GIF 动图', icon: <Film size={16} />, onClick: () => setPickerTab('gif') },
    { divider: true },
    { label: '位置', icon: <MapPin size={16} />, onClick: () => setLocModal({ name: '', address: '', lat: '31.2304', lng: '121.4737' }) },
    { label: '联系人', icon: <Contact size={16} />, onClick: openContactPicker },
    { label: '投票', icon: <BarChart3 size={16} />, onClick: () => setPollModal({ name: '', options: ['', ''], multiple: false, count: 1 }) },
  ]

  // Group restrictions: announce-only groups (admins only) or no longer a participant
  if (restricted) {
    return (
      <div className="relative shrink-0 bg-[var(--bg-header)] px-3 py-2">
        <div className="mx-auto flex max-w-[1100px] items-center justify-center gap-2 rounded-lg bg-[var(--bg-panel)] px-4 py-3 text-[13px] text-[var(--text-secondary)]">
          {restricted.reason === 'announce' ? (
            <>
              <Megaphone size={16} className="shrink-0 text-[var(--accent-2)]" />
              <span>
                <b className="font-medium text-[var(--text-primary)]">只有群管理员可以发送消息</b>
                <span className="ml-1 text-[var(--text-muted)]">（此群已开启「仅管理员可发言」）</span>
              </span>
            </>
          ) : restricted.reason === 'forbidden' ? (
            <>
              <Ban size={15} className="shrink-0 text-red-400" />
              <span>
                <b className="font-medium text-[var(--text-primary)]">此群聊已被封禁或限制发言</b>
                <span className="ml-1 text-[var(--text-muted)]">暂时无法发送消息</span>
              </span>
              <button
                type="button"
                onClick={() => void wa.recheckGroup(chat.jid).catch(() => {})}
                className="ml-1 shrink-0 rounded-full border border-[var(--border-strong)] px-3 py-1 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                重新检测
              </button>
            </>
          ) : (
            <>
              <Lock size={15} className="shrink-0 text-[var(--text-secondary)]" />
              <span>你已不在该群组中，无法发送消息</span>
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="relative shrink-0 bg-[var(--bg-header)] px-3 py-2">
      {/* reply / edit preview */}
      {(replyTo || editing) && (
        <div className="mx-auto mb-1.5 flex max-w-[1100px] items-center gap-2 overflow-hidden rounded-lg bg-[var(--bg-panel)] px-3 py-2">
          <span className="w-[3px] self-stretch rounded-full bg-[var(--accent-2)]" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--accent-2)]">
              {editing ? <Pencil size={12} /> : <Reply size={12} />}
              {editing ? '编辑消息' : `回复 ${replyTo?.fromMe ? '自己' : db.getContact(replyTo?.fromJid)?.name || replyTo?.senderName || jidPlaceholderLabel(replyTo?.fromJid || '') || '消息'}`}
            </div>
            <div className="truncate text-[13px] text-[var(--text-secondary)]">
              {(editing || replyTo)?.text || (editing || replyTo)?.content.media?.fileName || '📎 媒体消息'}
            </div>
          </div>
          <button
            type="button"
            className="rounded-full p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            onClick={() => {
              if (editing) {
                editMessageStart(null)
                setText(draftBeforeEditRef.current)
              } else {
                replyToMessage(null)
              }
            }}
            aria-label="取消"
          >
            <X size={18} />
          </button>
        </div>
      )}

      {/* input translation preview (enabled translation only) */}
      {!editing && translateSettings?.autoTranslateOutgoing === true && (translating || translatedText || translateError) && (
        <div className="mx-auto mb-1.5 flex max-w-[1100px] items-start gap-2 rounded-lg border border-[var(--accent)]/25 bg-[var(--bg-panel)] px-3 py-2">
          <Globe size={15} className="mt-0.5 shrink-0 text-[var(--accent-2)]" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
              <span className="font-medium text-[var(--accent-2)]">翻译预览</span>
              <span className="rounded bg-[var(--bg-input)] px-1.5 py-0.5 text-[10.5px]">
                {translateSettings.from} → {translateSettings.to}
              </span>
            </div>
            {translating ? (
              <div className="mt-0.5 text-[12.5px] italic text-[var(--text-secondary)]">翻译中...</div>
            ) : translateError ? (
              <div className="mt-0.5 break-words text-[12.5px] text-[var(--danger)]">✗ {translateError}</div>
            ) : (
              <div className="mt-0.5 whitespace-pre-wrap break-words text-[13px] leading-[18px] text-[var(--text-primary)]">
                {translatedText}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={clearTranslatePreview}
            title="清除翻译预览（发送时仍会使用译文）"
            className="rounded-full p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            aria-label="清除翻译预览"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* unified emoji / GIF / sticker picker */}
      {pickerTab && (
        <div className="absolute bottom-full left-3 z-30 mb-2 flex h-[440px] max-h-[min(70vh,440px)] w-[380px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl border border-[var(--border-color)] bg-[var(--bg-dropdown)] shadow-2xl">
          <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-color)] p-2">
            <div className="flex flex-1 items-center gap-1 rounded-full bg-[var(--bg-input)] p-1">
              {(['emoji', 'gif', 'sticker'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setPickerTab(t)
                    if (t === 'sticker') setRecentStickers(loadRecentStickers())
                  }}
                  className={cn(
                    'flex-1 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors',
                    pickerTab === t ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {t === 'emoji' ? '表情' : t === 'gif' ? 'GIF' : '贴纸'}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setPickerTab(null)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              title="关闭"
            >
              <X size={17} />
            </button>
          </div>

          {pickerTab === 'emoji' && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="scroll-thin flex shrink-0 overflow-x-auto border-b border-[var(--border-color)]">
                {EMOJI_CATEGORIES.map((c, i) => (
                  <button
                    key={c.name}
                    type="button"
                    onClick={() => setEmojiCat(i)}
                    className={cn(
                      'shrink-0 px-3 py-2 text-[12px] transition-colors',
                      emojiCat === i ? 'border-b-2 border-[var(--accent-2)] text-[var(--accent-2)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                    )}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
              <div className="scroll-thin grid min-h-0 flex-1 grid-cols-8 content-start gap-0.5 overflow-y-auto p-2">
                {EMOJI_CATEGORIES[emojiCat].emojis.map((e, i) => (
                  <button
                    key={`${e}-${i}`}
                    type="button"
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-xl hover:bg-[var(--bg-hover)]"
                    onClick={() => insertEmoji(e)}
                  >
                    {e}
                  </button>
                ))}
              </div>
            </div>
          )}

          {pickerTab === 'gif' && (
            <div className="min-h-0 flex-1">
              <GiphyPanel kind="gif" disabled={!connected} onPick={(item) => sendGiphyGif(item)} />
            </div>
          )}

          {pickerTab === 'sticker' && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="shrink-0 border-b border-[var(--border-color)] px-3 py-2">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[12px] font-medium text-[var(--text-secondary)]">我的贴纸</span>
                  <button
                    type="button"
                    onClick={() => stickerInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] text-[var(--accent-2)] hover:brightness-110"
                  >
                    <Plus size={11} /> 添加贴纸
                  </button>
                </div>
                {recentStickers.length === 0 ? (
                  <div className="flex items-center gap-2 pb-1 text-[11.5px] text-[var(--text-muted)]">
                    <Sticker size={16} className="shrink-0 opacity-60" />
                    还没有自己的贴纸：点「添加贴纸」上传图片，或在聊天里把收到的贴纸保存下来
                  </div>
                ) : (
                  <div className="scroll-thin flex max-h-[86px] flex-wrap gap-1 overflow-y-auto pb-1">
                    {recentStickers.map((url) => (
                      <div key={url} className="group relative flex h-[60px] w-[60px] items-center justify-center rounded-lg hover:bg-[var(--bg-hover)]">
                        <button type="button" onClick={() => void sendStickerUrl(url)} className="flex h-full w-full items-center justify-center p-1" title="发送贴纸">
                          <img src={url} alt="贴纸" className="max-h-[52px] max-w-[52px] object-contain" draggable={false} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setRecentStickers(removeRecentSticker(url))}
                          className="absolute right-0 top-0 hidden h-4 w-4 items-center justify-center rounded-full bg-black/60 text-white group-hover:flex"
                          title="移除贴纸"
                        >
                          <X size={10} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="min-h-0 flex-1">
                <GiphyPanel kind="sticker" disabled={!connected} onPick={(item) => sendGiphySticker(item)} />
              </div>
            </div>
          )}
        </div>
      )}

      {/* connection warning */}
      {!connected && (
        <div className="mx-auto mb-1.5 max-w-[1100px] text-center text-[12px] text-[var(--text-muted)]">正在连接… 恢复连接后即可发送消息</div>
      )}

      {/* main input row */}
      <div className="mx-auto flex max-w-[1100px] items-end gap-1">
        {recording ? (
          <div className="flex h-[42px] flex-1 items-center gap-3 rounded-lg bg-[var(--bg-input)] px-4">
            <span className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-[var(--danger)]" />
            <span className="font-mono text-[15px] tabular-nums">{formatClock(recSeconds)}</span>
            <span className="flex-1 truncate text-[13px] text-[var(--text-secondary)]">正在录音…</span>
            <button type="button" onClick={() => stopRecording(true)} className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--danger)] hover:bg-[var(--bg-hover)]" title="取消录音">
              <Trash2 size={19} />
            </button>
          </div>
        ) : (
          <>
            <IconBtn
              title={
                translateSettings?.showTranslation === false && translateSettings?.autoTranslateOutgoing !== true
                  ? '翻译设置（已关闭）'
                  : '翻译设置'
              }
              onClick={() => {
                setPickerTab(null)
                setAttachAt(null)
                setShowTranslateSettings(true)
              }}
              active={translateSettings?.showTranslation !== false || translateSettings?.autoTranslateOutgoing === true}
              className="mb-0.5"
            >
              <Globe size={21} />
            </IconBtn>
            {/* quick switch: translate the typed text before sending */}
            <IconBtn
              title={translateSettings?.autoTranslateOutgoing === true ? '发送前自动翻译：已开启（点击关闭）' : '发送前自动翻译：已关闭（点击开启）'}
              onClick={() => useUi.getState().updateTranslateSettings({ autoTranslateOutgoing: translateSettings?.autoTranslateOutgoing !== true })}
              active={translateSettings?.autoTranslateOutgoing === true}
              className="mb-0.5"
            >
              <Languages size={21} />
            </IconBtn>
            <IconBtn
              title="表情"
              onClick={() => {
                setPickerTab((t) => (t === 'emoji' ? null : 'emoji'))
                setAttachAt(null)
              }}
              active={pickerTab === 'emoji'}
              className="mb-0.5"
            >
              <Smile size={22} />
            </IconBtn>
            <IconBtn
              title="贴纸"
              onClick={() => {
                setRecentStickers(loadRecentStickers())
                setPickerTab((t) => (t === 'sticker' ? null : 'sticker'))
                setAttachAt(null)
              }}
              active={pickerTab === 'sticker'}
              className="mb-0.5"
            >
              <Sticker size={21} />
            </IconBtn>
            <IconBtn
              title="附件"
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                setAttachAt({ x: r.left, y: r.top - 6 })
                setPickerTab(null)
              }}
              active={!!attachAt}
              className="mb-0.5"
            >
              <Paperclip size={22} />
            </IconBtn>
            <div className="relative min-w-0 flex-1">
              {/* mention suggestions */}
              {mentionQuery !== null && mentionCandidates.length > 0 && (
                <div className="absolute bottom-full left-0 z-30 mb-2 w-[260px] overflow-hidden rounded-lg border border-[var(--border-color)] bg-[var(--bg-dropdown)] py-1 shadow-2xl">
                  {mentionCandidates.map((c) => (
                    <button
                      key={c.jid}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault()
                        insertMention(c)
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-[var(--bg-hover)]"
                    >
                      <span className="truncate">{c.name}</span>
                      {c.num && <span className="ml-auto text-[11px] text-[var(--text-muted)]">{formatPhone(c.num)}</span>}
                    </button>
                  ))}
                </div>
              )}
              <textarea
                ref={textareaRef}
                value={text}
                onChange={(e) => onTextChange(e.target.value)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                rows={1}
                placeholder="输入消息"
                className="scroll-thin block max-h-[140px] min-h-[42px] w-full resize-none rounded-lg bg-[var(--bg-input)] px-4 py-[10px] text-[14.5px] leading-[22px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
            </div>
          </>
        )}

        {text.trim() || editing ? (
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending || !connected}
            className="mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white transition hover:brightness-110 disabled:opacity-50"
            title="发送 (Enter)"
          >
            {sending ? <Loader2 size={19} className="animate-spin" /> : <Send size={19} />}
          </button>
        ) : recording ? (
          <button
            type="button"
            onClick={() => stopRecording(false)}
            className="mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white hover:brightness-110"
            title="发送语音"
          >
            <Send size={19} />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void startRecording()}
            disabled={!connected}
            className="mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--icon)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
            title="录制语音消息"
          >
            <Mic size={22} />
          </button>
        )}
      </div>

      {/* hidden inputs */}
      <input
        ref={imgVideoInputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        className="hidden"
        onChange={(e) => {
          addFiles(Array.from(e.target.files || []))
          e.target.value = ''
        }}
      />
      <input
        ref={docInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          addFiles(Array.from(e.target.files || []))
          e.target.value = ''
        }}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*"
        multiple
        className="hidden"
        onChange={(e) => {
          addFiles(Array.from(e.target.files || []))
          e.target.value = ''
        }}
      />
      <input ref={stickerInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onPickSticker(e)} />

      {/* attach menu */}
      {attachAt && <ContextMenu x={attachAt.x} y={attachAt.y} items={attachItems} onClose={() => setAttachAt(null)} />}

      {/* translation settings */}
      {showTranslateSettings && <TranslateSettingsModal onClose={() => setShowTranslateSettings(false)} />}

      {/* preview modal */}
      {previews.length > 0 && (
        <Modal
          title={previews.length > 1 ? `发送 ${previews.length} 个项目（预览第 1 个）` : '发送'}
          onClose={closePreview}
          width="max-w-xl"
          footer={
            <div className="flex items-center justify-end gap-2">
              <button type="button" onClick={closePreview} className="rounded-full px-4 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                取消
              </button>
              <button
                type="button"
                onClick={() => void sendPreview()}
                disabled={previewSending}
                className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-white hover:brightness-110 disabled:opacity-60"
              >
                {previewSending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} 发送
              </button>
            </div>
          }
        >
          <div className="flex flex-col items-center gap-3 p-4">
            {previews[0].kind === 'image' && <img src={previews[0].url} alt="" className="max-h-[45vh] max-w-full rounded-lg object-contain" />}
            {previews[0].kind === 'video' && <video src={previews[0].url} controls className="max-h-[45vh] max-w-full rounded-lg" />}
            {previews[0].kind === 'audio' && <audio src={previews[0].url} controls className="w-full" />}
            {previews[0].kind === 'document' && (
              <div className="flex items-center gap-3 rounded-lg bg-[var(--bg-panel)] px-4 py-3">
                <FileText size={28} className="text-[var(--text-secondary)]" />
                <div>
                  <div className="text-sm font-medium">{previews[0].file.name}</div>
                  <div className="text-xs text-[var(--text-muted)]">{previews[0].file.type || '文件'}</div>
                </div>
              </div>
            )}
            {previews[0].kind !== 'document' && (
              <textarea
                value={previewCaption}
                onChange={(e) => setPreviewCaption(e.target.value)}
                placeholder="添加说明文字…"
                rows={2}
                className="w-full resize-none rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
            )}
          </div>
        </Modal>
      )}

      {/* location modal */}
      {locModal && (
        <Modal
          title="发送位置"
          onClose={() => setLocModal(null)}
          footer={
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setLocModal(null)} className="rounded-full px-4 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">取消</button>
              <button type="button" onClick={() => void sendLocation()} className="rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-white">发送</button>
            </div>
          }
        >
          <div className="space-y-3 p-5">
            <button
              type="button"
              onClick={locateMe}
              disabled={locModal.locating}
              className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-4 py-1.5 text-sm text-[var(--accent-2)] disabled:opacity-60"
            >
              {locModal.locating ? <Loader2 size={15} className="animate-spin" /> : <MapPin size={15} />} 获取我的当前位置
            </button>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs text-[var(--text-secondary)]">
                纬度
                <input value={locModal.lat} onChange={(e) => setLocModal({ ...locModal, lat: e.target.value })} className="mt-1 w-full rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)]" />
              </label>
              <label className="block text-xs text-[var(--text-secondary)]">
                经度
                <input value={locModal.lng} onChange={(e) => setLocModal({ ...locModal, lng: e.target.value })} className="mt-1 w-full rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)]" />
              </label>
            </div>
            <label className="block text-xs text-[var(--text-secondary)]">
              名称
              <input value={locModal.name} onChange={(e) => setLocModal({ ...locModal, name: e.target.value })} placeholder="例如：公司" className="mt-1 w-full rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]" />
            </label>
            <label className="block text-xs text-[var(--text-secondary)]">
              地址
              <input value={locModal.address} onChange={(e) => setLocModal({ ...locModal, address: e.target.value })} placeholder="详细地址" className="mt-1 w-full rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]" />
            </label>
          </div>
        </Modal>
      )}

      {/* contact modal */}
      {contactModal && (
        <Modal
          title="发送联系人"
          onClose={() => setContactModal(null)}
          width="max-w-md"
          footer={
            <div className="flex items-center justify-between gap-2">
              {contactTab === 'list' ? (
                <span className="text-xs text-[var(--text-secondary)]">已选 {contactSelected.length} 位联系人</span>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <button type="button" onClick={() => setContactModal(null)} className="rounded-full px-4 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                  取消
                </button>
                <button
                  type="button"
                  disabled={contactTab === 'list' && contactSelected.length === 0}
                  onClick={() => (contactTab === 'list' ? void sendSelectedContacts() : void sendContact())}
                  className="rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  发送
                </button>
              </div>
            </div>
          }
        >
          <div className="p-4">
            <div className="mb-3 flex rounded-full bg-[var(--bg-input)] p-1">
              <button
                type="button"
                onClick={() => setContactTab('list')}
                className={cn('flex-1 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors', contactTab === 'list' ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]')}
              >
                选择联系人
              </button>
              <button
                type="button"
                onClick={() => setContactTab('manual')}
                className={cn('flex-1 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors', contactTab === 'manual' ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]')}
              >
                手动输入
              </button>
            </div>

            {contactTab === 'list' ? (
              <div>
                <div className="relative mb-2">
                  <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
                  <input
                    autoFocus
                    value={contactQuery}
                    onChange={(e) => setContactQuery(e.target.value)}
                    placeholder="搜索联系人"
                    className="h-9 w-full rounded-lg bg-[var(--bg-input)] pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                </div>
                {contactChoices.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[var(--border-strong)] px-4 py-8 text-center text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                    本地还没有同步到联系人
                    <br />
                    可以切换到「手动输入」，或等联系人同步完成后重试
                  </div>
                ) : contactFiltered.length === 0 ? (
                  <div className="py-8 text-center text-[12.5px] text-[var(--text-secondary)]">没有找到匹配的联系人</div>
                ) : (
                  <ul className="scroll-thin max-h-[45vh] space-y-0.5 overflow-y-auto">
                    {contactFiltered.map((c) => {
                      const checked = contactSelected.includes(c.key)
                      return (
                        <li key={c.key}>
                          <button
                            type="button"
                            onClick={() => toggleContact(c.key)}
                            className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-[var(--bg-hover)]"
                          >
                            <span
                              className={cn(
                                'flex h-5 w-5 shrink-0 items-center justify-center rounded border',
                                checked ? 'border-[var(--accent-2)] bg-[var(--accent-2)] text-[#111b21]' : 'border-[var(--border-strong)]',
                              )}
                            >
                              {checked && <Check size={13} strokeWidth={3} />}
                            </span>
                            <Avatar jid={c.jid} name={c.name} url={c.avatar || undefined} size={38} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[14px] text-[var(--text-primary)]">{c.name}</span>
                              <span className="block truncate text-[12px] text-[var(--text-secondary)]">{formatPhone(c.phone)}</span>
                            </span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <label className="block text-xs text-[var(--text-secondary)]">
                  姓名
                  <input
                    autoFocus
                    value={contactModal.name}
                    onChange={(e) => setContactModal({ ...contactModal, name: e.target.value })}
                    className="mt-1 w-full rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)]"
                  />
                </label>
                <label className="block text-xs text-[var(--text-secondary)]">
                  手机号（含国家区号）
                  <input
                    value={contactModal.phone}
                    onChange={(e) => setContactModal({ ...contactModal, phone: e.target.value })}
                    placeholder="8613800138000"
                    className="mt-1 w-full rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                </label>
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* poll modal */}
      {pollModal && (
        <Modal
          title="创建投票"
          onClose={() => setPollModal(null)}
          footer={
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPollModal(null)} className="rounded-full px-4 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">取消</button>
              <button type="button" onClick={() => void sendPoll()} className="rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-white">发送</button>
            </div>
          }
        >
          <div className="space-y-3 p-5">
            <label className="block text-xs text-[var(--text-secondary)]">
              问题
              <input value={pollModal.name} onChange={(e) => setPollModal({ ...pollModal, name: e.target.value })} placeholder="你想问什么？" className="mt-1 w-full rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]" />
            </label>
            <div>
              <div className="mb-1 text-xs text-[var(--text-secondary)]">选项</div>
              <div className="space-y-2">
                {pollModal.options.map((opt, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input
                      value={opt}
                      onChange={(e) => {
                        const next = pollModal.options.slice()
                        next[i] = e.target.value
                        setPollModal({ ...pollModal, options: next })
                      }}
                      placeholder={`选项 ${i + 1}`}
                      className="flex-1 rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                    />
                    {pollModal.options.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setPollModal({ ...pollModal, options: pollModal.options.filter((_, j) => j !== i) })}
                        className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        aria-label="删除选项"
                      >
                        <X size={16} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {pollModal.options.length < 12 && (
                <button
                  type="button"
                  onClick={() => setPollModal({ ...pollModal, options: [...pollModal.options, ''] })}
                  className="mt-2 inline-flex items-center gap-1.5 text-sm text-[var(--accent-2)] hover:underline"
                >
                  <Plus size={15} /> 添加选项
                </button>
              )}
            </div>
            <div className="flex items-center gap-3 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={pollModal.multiple} onChange={(e) => setPollModal({ ...pollModal, multiple: e.target.checked })} className="accent-[var(--accent)]" />
                允许多选
              </label>
              {pollModal.multiple && (
                <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  最多可选
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, pollModal.options.length)}
                    value={pollModal.count}
                    onChange={(e) => setPollModal({ ...pollModal, count: Number(e.target.value) || 1 })}
                    className="w-16 rounded-lg bg-[var(--bg-input)] px-2 py-1 text-sm text-[var(--text-primary)]"
                  />
                </label>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
