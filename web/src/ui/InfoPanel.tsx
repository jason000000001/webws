import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  X,
  BellOff,
  Bell,
  Ban,
  Eraser,
  Trash2,
  Pencil,
  Check,
  UserPlus,
  LogOut,
  Link2,
  Copy,
  RefreshCw,
  MoreVertical,
  Loader2,
  ShieldCheck,
  Image as ImageIcon,
  UserMinus,
  Crown,
  Users,
  UserCheck,
  Camera,
  Phone,
  Video,
} from 'lucide-react'
import { useActiveChat, useUi } from '../state/store'
import { db, contactDisplayName, chatDisplayName } from '../protocol/db'
import { wa } from '../protocol/client'
import { formatPhone, jidIsGroup, jidNormalize, jidUser, jidPlaceholderLabel, peerPhoneLabel } from '../protocol/normalize'
import { callsSupported, useCall } from '../state/calls'
import { formatBytes } from '../protocol/media'
import type { ChatDTO, ContactDTO, GroupDTO, GroupParticipantDTO, MessageDTO } from '../protocol/types'
import { Avatar, IconBtn, Modal, Spinner, Toggle, cn, copyText, formatFullTime } from './common'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { AvatarEditorModal } from './modals/AvatarEditorModal'
import { ContactProfileModal } from './modals/ContactProfileModal'
import { accountUidFromMe, contactIdFromJid, fetchContactProfile, type ContactProfile } from '../state/backend'

export function InfoPanel() {
  const chat = useActiveChat()
  const infoPanel = useUi((s) => s.infoPanel)
  const setInfoPanel = useUi((s) => s.setInfoPanel)
  if (!infoPanel || !chat) return null
  const isGroup = jidIsGroup(chat.jid)
  return (
    <aside className="absolute right-0 top-0 z-30 flex h-full w-[380px] max-w-full flex-col border-l border-[var(--border-color)] bg-[var(--bg-panel)] shadow-2xl md:relative md:z-auto md:shadow-none">
      <div className="flex h-[60px] shrink-0 items-center gap-3 bg-[var(--bg-header)] px-4">
        <IconBtn title="关闭" onClick={() => setInfoPanel(false)}>
          <X size={20} />
        </IconBtn>
        <h2 className="text-[16px] font-medium">{isGroup ? '群组信息' : chat.type === 'newsletter' ? '频道信息' : '联系人信息'}</h2>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {isGroup ? <GroupInfo chat={chat} /> : <ContactInfo chat={chat} />}
      </div>
    </aside>
  )
}

// ---------------------------------------------------------------------------
// Contact info
// ---------------------------------------------------------------------------

function ContactInfo({ chat }: { chat: ChatDTO }) {
  const me = useUi((s) => s.me)
  const contacts = useUi((s) => s.contacts)
  const blocked = useUi((s) => s.blocked)
  const messages = useUi((s) => s.messages)
  const setForwardMessage = useUi((s) => s.setForwardMessage)
  const openMediaViewer = useUi((s) => s.openMediaViewer)
  const jumpToMessage = useUi((s) => s.jumpToMessage)
  const selectChat = useUi((s) => s.selectChat)
  const toast = useUi((s) => s.toast)
  const setModal = useUi((s) => s.setModal)
  const activeAccountId = useUi((s) => s.activeAccountId)
  const startCall = useCall((s) => s.startCall)
  const [loading, setLoading] = useState(false)
  const [adding, setAdding] = useState(false)
  const [localAbout, setLocalAbout] = useState<string | undefined>(chat.about)
  const [profile, setProfile] = useState<ContactProfile | null>(null)
  const [profileLoading, setProfileLoading] = useState(false)
  const [profileEditOpen, setProfileEditOpen] = useState(false)

  const contact = useMemo(() => contacts.find((c) => c.jid === chat.jid) || db.getContact(chat.jid), [contacts, chat.jid])
  const savedContact = db.getContact(chat.jid)
  const isStranger = chat.type === 'dm' && !String(savedContact?.name || '').trim()
  const isBlocked = blocked.includes(chat.jid) || !!chat.blocked
  const muted = !!chat.mutedUntil && chat.mutedUntil > Date.now()
  const name = chatDisplayName(chat)
  const phone = contact?.phone || chat.phone || (chat.jid.endsWith('@s.whatsapp.net') ? jidUser(chat.jid) : '')
  const about = localAbout ?? contact?.status ?? chat.about ?? ''

  const uid = useMemo(() => accountUidFromMe(me), [me])
  const contactId = useMemo(() => contactIdFromJid(chat.jid, phone), [chat.jid, phone])
  const isDirectChat = chat.type === 'dm'

  useEffect(() => {
    let cancelled = false
    if (!uid || !contactId || !isDirectChat) {
      setProfile(null)
      return
    }
    setProfileLoading(true)
    fetchContactProfile(uid, contactId)
      .then((p) => {
        if (!cancelled) setProfile(p)
      })
      .catch(() => {
        if (!cancelled) setProfile(null)
      })
      .finally(() => {
        if (!cancelled) setProfileLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [uid, contactId, isDirectChat, chat.jid])

  const hasCustomInfo =
    !!profile &&
    (!!profile.Remark?.NickName ||
      typeof profile.Remark?.Age === 'number' ||
      !!profile.Remark?.Gender ||
      !!profile.Remark?.Region ||
      !!profile.Remark?.Note ||
      Object.keys(profile.Remark?.Extra || {}).length > 0 ||
      (profile.Groups?.length || 0) > 0)

  const saveLocalRemarkName = async (saved: ContactProfile) => {
    setProfile(saved)
    setProfileEditOpen(false)
    toast('联系人自定义信息已保存', 'success')
    const remarkNick = String(saved.Remark?.NickName || '').trim()
    if (remarkNick && remarkNick !== String(db.getContact(chat.jid)?.name || '')) {
      try {
        await db.upsertContact({
          jid: chat.jid,
          phone: contact?.phone || phone || undefined,
          ...(contact?.lid ? { lid: contact.lid } : {}),
          name: remarkNick,
        })
        await db.updateChat(chat.jid, { name: remarkNick })
        await useUi.getState().refreshChats()
      } catch {
        // local name sync is best effort
      }
    }
  }

  const addAsContact = async () => {
    if (adding) return
    setAdding(true)
    try {
      const res = await wa.addContact(chat.jid, name)
      await useUi.getState().refreshChats()
      toast(res.existed ? '该联系人已存在' : `已添加联系人：${res.name}`, 'success')
    } catch (err: any) {
      toast(err?.message || '添加联系人失败', 'error')
    } finally {
      setAdding(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    setLocalAbout(chat.about)
    setLoading(true)
    wa.fetchContactInfo(chat.jid)
      .then((res) => {
        if (!cancelled && res.status !== undefined) setLocalAbout(res.status)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [chat.jid])

  const mediaMsgs = useMemo(() => messages.filter((m) => m.content.media && !m.deleted).slice(-40).reverse(), [messages])

  const run = async (fn: () => Promise<any>) => {
    try {
      await fn()
    } catch (err: any) {
      toast(err?.message || String(err), 'error')
    }
  }

  return (
    <>
    <div className="pb-8">
      <div className="flex flex-col items-center border-b border-[var(--border-color)] px-6 py-7">
        <Avatar
          jid={chat.jid}
          name={name}
          url={chat.avatar}
          size={132}
          title="点击查看大图"
          onClick={() => setModal({ type: 'avatar', jid: chat.jid, name, url: chat.avatar, phone })}
        />
        <div className="mt-4 max-w-full break-words text-center text-[20px] font-medium">{name}</div>
        {phone && <div className="mt-1 text-[14px] text-[var(--text-secondary)]">{formatPhone(phone)}</div>}
        {chat.type === 'newsletter' && <div className="mt-1 text-[12px] text-[var(--text-muted)]">频道</div>}
        {isBlocked && <div className="mt-2 rounded-full bg-red-500/15 px-3 py-1 text-xs text-[var(--danger)]">已屏蔽此联系人</div>}
      </div>

      {chat.type !== 'newsletter' && callsSupported() && (
        <div className="grid grid-cols-2 gap-2 border-b border-[var(--border-color)] px-4 py-3">
          <button
            type="button"
            onClick={() => { if (activeAccountId) void startCall(activeAccountId, chat.jid, false) }}
            className="flex items-center justify-center gap-2 rounded-lg bg-[var(--bg-input)] py-2 text-[13px] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
          >
            <Phone size={16} className="text-[var(--accent-2)]" />
            语音通话
          </button>
          <button
            type="button"
            onClick={() => { if (activeAccountId) void startCall(activeAccountId, chat.jid, true) }}
            className="flex items-center justify-center gap-2 rounded-lg bg-[var(--bg-input)] py-2 text-[13px] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
          >
            <Video size={16} className="text-[var(--accent-2)]" />
            视频通话
          </button>
        </div>
      )}

      {(about || loading) && (
        <div className="border-b border-[var(--border-color)] px-5 py-4">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[12px] text-[var(--text-secondary)]">关于</span>
            {loading && <Loader2 size={13} className="animate-spin text-[var(--text-muted)]" />}
          </div>
          <div className="whitespace-pre-wrap break-words text-[14px]">{about || '—'}</div>
        </div>
      )}

      {isDirectChat && (
        <div className="border-b border-[var(--border-color)] px-5 py-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[12px] text-[var(--text-secondary)]">自定义信息</span>
            <div className="flex items-center gap-2">
              {profileLoading && <Loader2 size={13} className="animate-spin text-[var(--text-muted)]" />}
              <button
                type="button"
                onClick={() => {
                  if (!uid || !contactId) {
                    toast('缺少账号或联系人标识，请登录系统账号后重试', 'error')
                    return
                  }
                  setProfileEditOpen(true)
                }}
                className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--accent-2)] hover:underline"
              >
                <Pencil size={12} /> {hasCustomInfo ? '编辑' : '添加'}
              </button>
            </div>
          </div>
          {hasCustomInfo && profile ? (
            <div className="space-y-1.5">
              {[
                ['备注昵称', profile.Remark?.NickName],
                ['年龄', typeof profile.Remark?.Age === 'number' ? String(profile.Remark.Age) : ''],
                ['性别', profile.Remark?.Gender],
                ['区域', profile.Remark?.Region],
                ['标记', (profile.Groups || []).join('、')],
              ]
                .filter(([, v]) => String(v || '').trim())
                .map(([label, value]) => (
                  <div key={String(label)} className="flex gap-3 text-[13px]">
                    <span className="w-[58px] shrink-0 text-[var(--text-secondary)]">{label}</span>
                    <span className="min-w-0 break-words text-[var(--text-primary)]">{String(value)}</span>
                  </div>
                ))}
              {profile.Remark?.Note && (
                <div className="pt-1">
                  <div className="mb-1 text-[12px] text-[var(--text-secondary)]">备注内容</div>
                  <div className="whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-header)] px-3 py-2 text-[13px] leading-relaxed text-[var(--text-primary)]">
                    {profile.Remark.Note}
                  </div>
                </div>
              )}
              {Object.keys(profile.Remark?.Extra || {}).length > 0 && (
                <div className="pt-1">
                  <div className="mb-1 text-[12px] text-[var(--text-secondary)]">扩展信息</div>
                  <div className="space-y-1 rounded-lg bg-[var(--bg-header)] px-3 py-2">
                    {Object.entries(profile.Remark?.Extra || {}).map(([k, v]) => (
                      <div key={k} className="flex gap-3 text-[13px]">
                        <span className="w-[78px] shrink-0 truncate text-[var(--text-secondary)]">{k}</span>
                        <span className="min-w-0 break-words text-[var(--text-primary)]">{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (!uid || !contactId) {
                  toast('缺少账号或联系人标识，请登录系统账号后重试', 'error')
                  return
                }
                setProfileEditOpen(true)
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--border-strong)] px-3 py-2.5 text-[12.5px] text-[var(--text-secondary)] transition hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Pencil size={13} />
              {profileLoading ? '加载中…' : '添加备注、年龄、地区、标签等自定义信息'}
            </button>
          )}
        </div>
      )}

      <div className={cn('grid gap-2 border-b border-[var(--border-color)] px-4 py-4', isStranger ? 'grid-cols-4' : 'grid-cols-3')}>
        {isStranger && (
          <button
            type="button"
            onClick={() => void addAsContact()}
            disabled={adding}
            title="添加为联系人"
            className="flex flex-col items-center gap-1.5 rounded-lg py-2.5 text-[12px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-60"
          >
            {adding ? (
              <Loader2 size={20} className="animate-spin" />
            ) : (
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-header)] text-[var(--text-primary)]">
                <UserPlus size={18} />
              </span>
            )}
            <span>{adding ? '添加中…' : '添加'}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => void run(() => (muted ? wa.chatModify(chat.jid, 'unmute') : wa.muteChat(chat.jid, 8 * 3600 * 1000)))}
          className="flex flex-col items-center gap-1.5 rounded-lg py-2.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          {muted ? <Bell size={20} className="text-[var(--accent-2)]" /> : <BellOff size={20} />}
          {muted ? '取消静音' : '静音 8 小时'}
        </button>
        <button
          type="button"
          onClick={() => {
            const next = !isBlocked
            if (next && !confirm(`屏蔽「${name}」？`)) return
            void run(() => wa.blockContact(chat.jid, next))
          }}
          className="flex flex-col items-center gap-1.5 rounded-lg py-2.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          <Ban size={20} className={isBlocked ? 'text-[var(--danger)]' : ''} />
          {isBlocked ? '取消屏蔽' : '屏蔽'}
        </button>
        <button
          type="button"
          onClick={() => {
            if (confirm('清空此聊天的消息？')) void run(() => wa.chatModify(chat.jid, 'clear'))
          }}
          className="flex flex-col items-center gap-1.5 rounded-lg py-2.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          <Eraser size={20} />
          清空聊天
        </button>
      </div>

      {mediaMsgs.length > 0 && (
        <div className="border-b border-[var(--border-color)] px-5 py-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-[13px] text-[var(--text-secondary)]">媒体、链接和文档</span>
            <span className="text-[12px] text-[var(--text-muted)]">{mediaMsgs.length}</span>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {mediaMsgs.slice(0, 16).map((m) => (
              <button
                key={m.id}
                type="button"
                className="relative aspect-square overflow-hidden rounded-md bg-[var(--bg-header)]"
                onClick={() => {
                  if (['image', 'video', 'sticker'].includes(m.content.type)) openMediaViewer(m)
                  else jumpToMessage(m.msgId)
                }}
                title={m.text || m.content.media?.fileName || m.content.type}
              >
                {m.content.media?.thumb ? (
                  <img src={m.content.media.thumb} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="flex h-full w-full items-center justify-center text-[var(--text-secondary)]">
                    {m.content.type === 'document' ? <span className="text-[11px]">📄</span> : <ImageIcon size={18} />}
                  </span>
                )}
                {m.content.type === 'video' && <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1 text-[10px] text-white">▶</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center justify-center gap-1.5 px-5 py-5 text-[12px] text-[var(--text-muted)]">
        <ShieldCheck size={14} /> 消息和通话均经过端到端加密
      </div>
    </div>
    {profileEditOpen && uid && contactId && (
      <ContactProfileModal
        uid={uid}
        contactId={contactId}
        initial={profile}
        defaultNickName={contact?.notify || name}
        defaultRemarkName={contact?.name || ''}
        defaultPhone={contact?.phone || phone}
        onClose={() => setProfileEditOpen(false)}
        onSaved={(saved) => void saveLocalRemarkName(saved)}
      />
    )}
    </>
  )
}

// ---------------------------------------------------------------------------
// Group info
// ---------------------------------------------------------------------------

function GroupInfo({ chat }: { chat: ChatDTO }) {
  const me = useUi((s) => s.me)
  const groups = useUi((s) => s.groups)
  const selectChat = useUi((s) => s.selectChat)
  const toast = useUi((s) => s.toast)
  const setModal = useUi((s) => s.setModal)
  const [loading, setLoading] = useState(false)
  const [editingSubject, setEditingSubject] = useState(false)
  const [subjectDraft, setSubjectDraft] = useState('')
  const [editingDesc, setEditingDesc] = useState(false)
  const [descDraft, setDescDraft] = useState('')
  const [inviteCode, setInviteCode] = useState<string | undefined>(undefined)
  const [inviteLoading, setInviteLoading] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [memberMenu, setMemberMenu] = useState<{ x: number; y: number; p: GroupParticipantDTO } | null>(null)
  const [busy, setBusy] = useState(false)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [groupAvatarFile, setGroupAvatarFile] = useState<File | null>(null)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const [metaError, setMetaError] = useState<string | null>(null)

  const group: GroupDTO | undefined = groups[chat.jid] || db.getGroup(chat.jid)

  const friendlyErr = (err: any) => {
    const raw = String(err?.message || err || '')
    if (/forbidden/i.test(raw)) return '没有权限执行此操作（此群可能已被封禁/限制，或需要群管理员权限）'
    return raw || '操作失败'
  }

  const refresh = async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const g = await wa.recheckGroup(chat.jid)
      if (!g) setMetaError('无法获取群信息：此群聊可能已被封禁或限制发言，或你已不在该群组中')
      else if (g.sendForbidden && !g.announce) setMetaError('无法获取群信息：此群聊已被封禁或限制发言，或你已不在该群组中')
      else setMetaError(null)
    } catch (err: any) {
      setMetaError(String(err?.message || '获取群组信息失败'))
    } finally {
      if (!silent) setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
    const existing = db.getGroup(chat.jid)
    if (existing?.joinApproval) void wa.fetchGroupJoinRequests(chat.jid).catch(() => {})
    setInviteCode(undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.jid])

  useEffect(() => {
    if (group?.inviteCode) setInviteCode(group.inviteCode)
  }, [group?.inviteCode])

  const run = async (fn: () => Promise<any>, okMsg?: string) => {
    setBusy(true)
    try {
      await fn()
      if (okMsg) toast(okMsg, 'success')
    } catch (err: any) {
      toast(friendlyErr(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  const myJid = me?.jid
  const myLid = me?.lid
  const meParticipant = group?.participants.find((p) => p.jid === myJid || p.jid === myLid || p.lid === myLid || p.phone === me?.phone)
  const amAdmin = meParticipant?.admin === 'admin' || meParticipant?.admin === 'superadmin' || !!group?.owner && (group.owner === myJid || (!!myLid && group.owner === myLid))
  // Only group owner/admins may modify group title, announcement/description and avatar.
  const canEditInfo = !!group && amAdmin

  const onPickGroupAvatar = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    // Open the avatar editor first; upload only after the user confirms.
    setGroupAvatarFile(f)
  }

  const sortedParticipants = useMemo(() => {
    if (!group) return []
    const rank = (p: GroupParticipantDTO) => (p.admin === 'superadmin' ? 0 : p.admin === 'admin' ? 1 : 2)
    return group.participants.slice().sort((a, b) => rank(a) - rank(b))
  }, [group])

  const pName = (p: GroupParticipantDTO) => {
    const c = db.getContact(p.jid) || (p.lid ? db.getContact(p.lid) : undefined)
    return c?.name || c?.username || c?.verifiedName || p.name || p.notify || contactDisplayName(c) || (p.phone ? '' : p.phone || '') || peerPhoneLabel(p.phone, p.lid || p.jid) || jidPlaceholderLabel(p.jid)
  }

  const copyInvite = async () => {
    if (!inviteCode) return
    try {
      await copyText(`https://chat.whatsapp.com/${inviteCode}`)
      toast('邀请链接已复制', 'success')
    } catch {
      toast('复制失败', 'error')
    }
  }

  const loadInvite = async () => {
    setInviteLoading(true)
    try {
      const code = await wa.getGroupInviteCode(chat.jid)
      setInviteCode(code)
    } catch (err: any) {
      toast(err?.message || '获取邀请链接失败', 'error')
    } finally {
      setInviteLoading(false)
    }
  }

  const leaveGroup = () => {
    if (!confirm(`退出群组「${group?.subject || chat.name}」？`)) return
    void run(async () => {
      await wa.leaveGroup(chat.jid)
    }, '已退出群组')
  }

  if (!group) {
    return (
      <div className="flex h-40 items-center justify-center gap-2 text-sm text-[var(--text-secondary)]">
        {loading ? (
          <>
            <Spinner size={16} /> 正在加载群组信息…
          </>
        ) : (
          <button type="button" className="text-[var(--accent-2)] hover:underline" onClick={() => void refresh()}>
            点击加载群组信息
          </button>
        )}
      </div>
    )
  }

  const ephemeral = group.ephemeral || 0
  const joinRequests = group.joinRequests || []
  const joinRequestLabel = (r: (typeof joinRequests)[number]) => {
    const c = db.getContact(r.jid) || (r.lid ? db.getContact(r.lid) : undefined) || (r.phone ? db.getContact(`${r.phone}@s.whatsapp.net`) : undefined)
    return (
      r.name ||
      r.notify ||
      (c ? contactDisplayName(c) : '') ||
      (r.phone ? formatPhone(r.phone) : jidPlaceholderLabel(r.lid || r.jid))
    )
  }
  const joinRequestMethodText = (r: (typeof joinRequests)[number]) => {
    if (r.method === 'invite_link') return '通过邀请链接申请'
    if (r.method === 'linked_group_join') return '通过关联群组申请'
    if (r.method === 'non_admin_add') return '由群成员邀请加入'
    return '申请加入群聊'
  }
  const handleJoinRequest = (r: (typeof joinRequests)[number], action: 'approve' | 'reject') => {
    const label = joinRequestLabel(r)
    void run(
      () => wa.updateGroupJoinRequests(chat.jid, [r.jid], action),
      action === 'approve' ? `已批准 ${label} 加入群组` : `已拒绝 ${label} 的加入请求`,
    )
  }

  const memberMenuItems = (p: GroupParticipantDTO): MenuItem[] => {
    const items: MenuItem[] = []
    const isSelf = p.jid === myJid || p.jid === myLid
    if (!isSelf) {
      if (p.admin === 'admin') {
        items.push({ label: '取消管理员', icon: <UserMinus size={16} />, onClick: () => void run(() => wa.updateGroupParticipants(chat.jid, [p.jid], 'demote')) })
      } else if (p.admin !== 'superadmin') {
        items.push({ label: '设为管理员', icon: <Crown size={16} />, onClick: () => void run(() => wa.updateGroupParticipants(chat.jid, [p.jid], 'promote')) })
      }
      items.push({ label: '移出群组', icon: <UserMinus size={16} />, danger: true, onClick: () => void run(() => wa.updateGroupParticipants(chat.jid, [p.jid], 'remove')) })
    } else {
      items.push({ label: '退出发送', icon: <LogOut size={16} />, onClick: leaveGroup, danger: true })
    }
    return items
  }

  return (
    <>
    <div className="pb-8">
      {(metaError || (group.sendForbidden && !group.announce)) && (
        <div className="mx-4 mt-4 flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2.5 text-[12.5px] leading-relaxed text-amber-500">
          <Ban size={15} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1">
            <b className="font-medium">此群聊已被封禁或限制发言</b>
            <span className="block text-[11.5px] text-amber-500/80">
              {group.participants.length === 0
                ? '无法获取群成员信息（群可能已被封禁，或你已不在该群组中），暂时无法发送消息。'
                : '暂时无法发送消息，待群限制解除后可恢复正常。'}
            </span>
          </span>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            className="shrink-0 rounded-full border border-amber-500/40 px-2.5 py-1 text-[11.5px] text-amber-500 hover:bg-amber-500/10 disabled:opacity-50"
          >
            重新检测
          </button>
        </div>
      )}
      {/* Header */}
      <div className="flex flex-col items-center border-b border-[var(--border-color)] px-6 py-7">
        <div className="relative">
          <Avatar
            jid={chat.jid}
            name={group.subject}
            url={chat.avatar}
            size={132}
            group
            title="点击查看大图"
            onClick={() => setModal({ type: 'avatar', jid: chat.jid, name: group.subject, url: chat.avatar })}
          />
          {canEditInfo && (
            <>
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                disabled={avatarBusy}
                title="更换群头像"
                aria-label="更换群头像"
                className="absolute -bottom-1 -right-1 flex h-9 w-9 items-center justify-center rounded-full border-2 border-[var(--bg-panel)] bg-[var(--accent)] text-white shadow-md transition hover:brightness-110 disabled:opacity-50"
              >
                {avatarBusy ? <Loader2 size={16} className="animate-spin" /> : <Camera size={16} />}
              </button>
              <input ref={avatarInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onPickGroupAvatar(e)} />
            </>
          )}
        </div>
        {(canEditInfo || chat.avatar) && (
          <div className="mt-2.5 flex items-center gap-3 text-[12px]">
            {canEditInfo && (
              <button
                type="button"
                disabled={avatarBusy}
                onClick={() => avatarInputRef.current?.click()}
                className="text-[var(--accent-2)] hover:underline disabled:opacity-50"
              >
                更换群头像
              </button>
            )}
            {canEditInfo && chat.avatar && (
              <button
                type="button"
                disabled={avatarBusy || busy}
                onClick={() => void run(() => wa.removeGroupAvatar(chat.jid), '群头像已移除')}
                className="text-[var(--text-secondary)] hover:underline disabled:opacity-50"
              >
                移除群头像
              </button>
            )}
          </div>
        )}
        {editingSubject ? (
          <div className="mt-4 flex w-full items-center gap-2">
            <input
              autoFocus
              value={subjectDraft}
              onChange={(e) => setSubjectDraft(e.target.value)}
              className="min-w-0 flex-1 rounded-lg bg-[var(--bg-input)] px-3 py-2 text-center text-[16px] text-[var(--text-primary)]"
            />
            <IconBtn
              title="保存群标题"
              disabled={busy || !subjectDraft.trim() || subjectDraft.trim() === (group.subject || '')}
              onClick={() =>
                void run(async () => {
                  await wa.updateGroupSettings(chat.jid, { subject: subjectDraft.trim() })
                  setEditingSubject(false)
                }, '群标题已更新')
              }
            >
              <Check size={18} />
            </IconBtn>
            <IconBtn title="取消" onClick={() => setEditingSubject(false)}>
              <X size={18} />
            </IconBtn>
          </div>
        ) : (
          <div className="mt-4 flex max-w-full items-center gap-2">
            <span className="max-w-full break-words text-center text-[20px] font-medium">{group.subject || chat.name}</span>
            {canEditInfo && (
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11.5px] text-[var(--accent-2)] transition hover:bg-[var(--bg-hover)]"
                title="修改群标题"
                onClick={() => {
                  setSubjectDraft(group.subject || '')
                  setEditingSubject(true)
                }}
              >
                <Pencil size={13} /> 修改
              </button>
            )}
          </div>
        )}
        <div className="mt-1 flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
          <Users size={14} /> 群组 · {group.participants.length} 位成员{group.isCommunity ? ' · 社区' : ''}
        </div>
        {group.createdAt && <div className="mt-1 text-[11.5px] text-[var(--text-muted)]">创建于 {formatFullTime(group.createdAt)}</div>}
        {meParticipant?.admin && <div className="mt-2 rounded-full bg-[var(--accent-soft)] px-3 py-0.5 text-[11.5px] text-[var(--accent-2)]">{meParticipant.admin === 'superadmin' ? '群主' : '管理员'}</div>}
      </div>

      {/* Group description / announcement */}
      <div className="border-b border-[var(--border-color)] px-5 py-4">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-[12px] text-[var(--text-secondary)]">群公告（群组描述）</span>
          {!editingDesc && canEditInfo && (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11.5px] text-[var(--accent-2)] transition hover:bg-[var(--bg-hover)]"
              title="编辑群公告"
              onClick={() => {
                setDescDraft(group.description || '')
                setEditingDesc(true)
              }}
            >
              <Pencil size={12} /> 编辑群公告
            </button>
          )}
        </div>
        {editingDesc ? (
          <div>
            <textarea
              autoFocus
              value={descDraft}
              onChange={(e) => setDescDraft(e.target.value)}
              rows={4}
              placeholder="输入群公告内容…"
              className="w-full resize-none rounded-lg bg-[var(--bg-input)] px-3 py-2 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-muted)]">群公告会展示给所有群成员</span>
              <div className="flex gap-2">
                <button type="button" className="rounded-full px-3 py-1.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]" onClick={() => setEditingDesc(false)}>
                  取消
                </button>
                <button
                  type="button"
                  disabled={busy || descDraft.trim() === (group.description || '')}
                  className="rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-white disabled:opacity-60"
                  onClick={() =>
                    void run(async () => {
                      await wa.updateGroupSettings(chat.jid, { description: descDraft.trim() })
                      setEditingDesc(false)
                    }, '群公告已更新')
                  }
                >
                  保存
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className={cn('whitespace-pre-wrap break-words text-[14px] leading-relaxed', !group.description && 'italic text-[var(--text-muted)]')}>
              {group.description || '暂无群公告'}
            </div>
            {!canEditInfo && <div className="mt-1.5 text-[11px] text-[var(--text-muted)]">仅群主和管理员可以修改群标题、群公告和群头像</div>}
          </>
        )}
      </div>

      {/* Pending join-approval requests (when "需要管理员批准后加入" is enabled) */}
      {group.joinApproval && (
        <div className="border-b border-[var(--border-color)] px-5 py-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
              <UserCheck size={14} /> 待批准请求
              <span
                className={cn(
                  'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-semibold leading-none',
                  joinRequests.length ? 'bg-[var(--accent)] text-white' : 'bg-[var(--bg-hover)] text-[var(--text-secondary)]',
                )}
              >
                {joinRequests.length}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {amAdmin && joinRequests.length > 1 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => wa.updateGroupJoinRequests(chat.jid, joinRequests.map((r) => r.jid), 'approve'),
                      '已批准全部加入请求',
                    )
                  }
                  className="rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-2)] hover:brightness-110 disabled:opacity-50"
                >
                  全部批准
                </button>
              )}
              <button
                type="button"
                title="刷新待批准请求"
                aria-label="刷新待批准请求"
                onClick={() => void wa.fetchGroupJoinRequests(chat.jid).catch(() => {})}
                className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                <RefreshCw size={13} />
              </button>
            </div>
          </div>
          {joinRequests.length === 0 ? (
            <div className="rounded-xl bg-[var(--bg-input)]/40 px-3 py-3 text-center text-[12px] text-[var(--text-secondary)]">
              暂无待批准的加入请求
            </div>
          ) : (
            <ul className="space-y-1.5">
              {joinRequests.map((r) => {
                const label = joinRequestLabel(r)
                const contact = db.getContact(r.jid) || (r.lid ? db.getContact(r.lid) : undefined) || (r.phone ? db.getContact(`${r.phone}@s.whatsapp.net`) : undefined)
                const phoneText = r.phone
                  ? formatPhone(r.phone)
                  : r.jid.endsWith('@s.whatsapp.net')
                    ? formatPhone(jidUser(r.jid))
                    : ''
                return (
                  <li
                    key={r.jid}
                    className="flex items-center gap-2.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/40 px-2.5 py-2"
                  >
                    <Avatar jid={r.jid} name={label} url={contact?.avatar} size={38} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">{label}</div>
                      <div className="truncate text-[11.5px] text-[var(--text-secondary)]">
                        {joinRequestMethodText(r)}
                        {phoneText ? ` · ${phoneText}` : ''}
                      </div>
                    </div>
                    {amAdmin ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleJoinRequest(r, 'approve')}
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-[11.5px] font-medium text-white hover:brightness-110 disabled:opacity-50"
                        >
                          <Check size={12} /> 批准
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleJoinRequest(r, 'reject')}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--danger)]/50 px-2.5 text-[11.5px] font-medium text-[var(--danger)] hover:bg-[var(--danger)]/10 disabled:opacity-50"
                        >
                          <X size={12} /> 拒绝
                        </button>
                      </div>
                    ) : (
                      <span className="shrink-0 text-[11px] text-[var(--text-muted)]">等待管理员审批</span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      {/* Settings */}
      <div className="border-b border-[var(--border-color)] px-5 py-2">
        <div className="py-2 text-[12px] text-[var(--text-secondary)]">群组设置</div>
        <SettingRow
          label="仅管理员可发送消息"
          hint="开启后普通成员只能阅读"
          checked={group.announce}
          disabled={busy}
          onChange={(v) => void run(() => wa.updateGroupSettings(chat.jid, { announce: v }))}
        />
        <SettingRow
          label="仅管理员可编辑群信息"
          hint="限制修改群名称、图标和描述"
          checked={group.restrict}
          disabled={busy}
          onChange={(v) => void run(() => wa.updateGroupSettings(chat.jid, { locked: v }))}
        />
        <SettingRow
          label="需要管理员批准后加入"
          hint="通过邀请链接加入的成员需审核"
          checked={group.joinApproval}
          disabled={busy}
          onChange={(v) => void run(() => wa.updateGroupSettings(chat.jid, { approval: v }))}
        />
        <SettingRow
          label="允许所有成员添加成员"
          checked={group.memberAddMode}
          disabled={busy}
          onChange={(v) => void run(() => wa.updateGroupSettings(chat.jid, { memberAddMode: v }))}
        />
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-color)] py-3 last:border-0">
          <div className="min-w-0">
            <div className="text-[14px]">消失消息</div>
            <div className="text-[12px] text-[var(--text-secondary)]">新消息会在设定时间后自动消失</div>
          </div>
          <select
            value={ephemeral}
            disabled={busy}
            onChange={(e) => void run(() => wa.updateGroupSettings(chat.jid, { ephemeral: Number(e.target.value) }))}
            className="shrink-0 rounded-lg bg-[var(--bg-input)] px-2.5 py-1.5 text-[13px] text-[var(--text-primary)]"
          >
            <option value={0}>关闭</option>
            <option value={86400}>24 小时</option>
            <option value={604800}>7 天</option>
            <option value={7776000}>90 天</option>
          </select>
        </div>
      </div>

      {/* Invite link */}
      <div className="border-b border-[var(--border-color)] px-5 py-4">
        <div className="mb-2 flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
          <Link2 size={14} /> 邀请链接
        </div>
        {inviteCode ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2 rounded-lg bg-[var(--bg-input)] px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--text-primary)]">https://chat.whatsapp.com/{inviteCode}</span>
              <button type="button" onClick={() => void copyInvite()} className="shrink-0 rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]" title="复制">
                <Copy size={15} />
              </button>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(async () => setInviteCode(await wa.revokeGroupInvite(chat.jid)), '已重置邀请链接')}
              className="inline-flex items-center gap-1.5 text-[13px] text-[var(--accent-2)] hover:underline disabled:opacity-60"
            >
              <RefreshCw size={13} /> 重置邀请链接
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void loadInvite()}
            disabled={inviteLoading}
            className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-4 py-1.5 text-[13px] text-[var(--accent-2)] hover:bg-[var(--bg-hover)] disabled:opacity-60"
          >
            {inviteLoading ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />} 获取邀请链接
          </button>
        )}
      </div>

      {/* Participants */}
      <div className="border-b border-[var(--border-color)] px-5 py-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[13px] text-[var(--text-secondary)]">{group.participants.length} 位成员</span>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-3 py-1 text-[13px] text-[var(--accent-2)] hover:brightness-110"
          >
            <UserPlus size={14} /> 添加成员
          </button>
        </div>
        <ul className="space-y-0.5">
          {sortedParticipants.map((p) => {
            const isSelf = p.jid === myJid || p.jid === myLid || p.lid === myLid
            const label = isSelf ? '你' : pName(p)
            const phone = p.phone || (p.jid.endsWith('@s.whatsapp.net') ? jidUser(p.jid) : '')
            const contact = db.getContact(p.jid) || (p.lid ? db.getContact(p.lid) : undefined)
            const avatar = contact?.avatar
            return (
              <li key={p.jid + (p.lid || '')} className="flex items-center gap-3 rounded-lg px-1 py-2 hover:bg-[var(--bg-hover)]">
                <Avatar jid={p.jid} name={label} url={avatar} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium">
                    {label} {isSelf && <span className="font-normal text-[var(--text-muted)]">（你）</span>}
                  </div>
                  <div className="truncate text-[12px] text-[var(--text-secondary)]">{phone ? formatPhone(phone) : ''}</div>
                </div>
                {p.admin && (
                  <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] text-[var(--accent-2)]">
                    {p.admin === 'superadmin' ? '群主' : '管理员'}
                  </span>
                )}
                <button
                  type="button"
                  className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-active)]"
                  onClick={(e) => {
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                    setMemberMenu({ x: r.right - 190, y: r.bottom + 4, p })
                  }}
                  aria-label="成员操作"
                >
                  <MoreVertical size={16} />
                </button>
              </li>
            )
          })}
        </ul>
      </div>

      {/* Danger zone */}
      <div className="px-5 py-5">
        <button
          type="button"
          onClick={leaveGroup}
          className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-4 py-2 text-[14px] text-[var(--danger)] hover:bg-[var(--bg-hover)]"
        >
          <LogOut size={16} /> 退出群组
        </button>
      </div>

      {memberMenu && <ContextMenu x={memberMenu.x} y={memberMenu.y} items={memberMenuItems(memberMenu.p)} onClose={() => setMemberMenu(null)} />}

      {addOpen && (
        <AddMembersModal
          chatJid={chat.jid}
          existing={group.participants}
          onClose={() => setAddOpen(false)}
          onAdd={async (jids) => {
            await run(async () => {
              await wa.updateGroupParticipants(chat.jid, jids, 'add')
              setAddOpen(false)
            }, '已添加成员')
          }}
        />
      )}
    </div>
    {groupAvatarFile && (
      <AvatarEditorModal
        file={groupAvatarFile}
        title="编辑群头像"
        onCancel={() => setGroupAvatarFile(null)}
        onApply={async (blob) => {
          try {
            await wa.updateGroupAvatar(chat.jid, blob)
            toast('群头像已更新', 'success')
            setGroupAvatarFile(null)
          } catch (err: any) {
            toast(friendlyErr(err), 'error')
          }
        }}
      />
    )}
    </>
  )
}

function SettingRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string
  hint?: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-[var(--border-color)] py-3 last:border-0">
      <div className="min-w-0">
        <div className="text-[14px]">{label}</div>
        {hint && <div className="text-[12px] text-[var(--text-secondary)]">{hint}</div>}
      </div>
      <Toggle checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  )
}

function AddMembersModal({
  chatJid,
  existing,
  onClose,
  onAdd,
}: {
  chatJid: string
  existing: GroupParticipantDTO[]
  onClose: () => void
  onAdd: (jids: string[]) => Promise<void>
}) {
  const contacts = useUi((s) => s.contacts)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [submitting, setSubmitting] = useState(false)

  const existingSet = useMemo(() => {
    const s = new Set<string>()
    for (const p of existing) {
      s.add(p.jid)
      if (p.lid) s.add(p.lid)
    }
    return s
  }, [existing])

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase()
    return contacts
      .filter((c) => c.jid.endsWith('@s.whatsapp.net') && !existingSet.has(c.jid) && !(c.lid && existingSet.has(c.lid)) && c.jid !== chatJid)
      .filter((c) => {
        if (!q) return true
        const name = contactDisplayName(c).toLowerCase()
        return name.includes(q) || (c.phone || '').includes(q)
      })
      .slice(0, 200)
  }, [contacts, existingSet, query, chatJid])

  const toggle = (jid: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(jid)) next.delete(jid)
      else next.add(jid)
      return next
    })
  }

  return (
    <Modal
      title={`添加成员（已选 ${selected.size}）`}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-full px-4 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
            取消
          </button>
          <button
            type="button"
            disabled={!selected.size || submitting}
            onClick={async () => {
              setSubmitting(true)
              try {
                await onAdd([...selected])
              } finally {
                setSubmitting(false)
              }
            }}
            className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {submitting && <Loader2 size={15} className="animate-spin" />} 添加
          </button>
        </div>
      }
    >
      <div className="p-4">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索联系人"
          className="mb-3 w-full rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />
        {candidates.length === 0 ? (
          <div className="py-8 text-center text-sm text-[var(--text-secondary)]">没有可添加的联系人</div>
        ) : (
          <ul className="space-y-0.5">
            {candidates.map((c) => {
              const checked = selected.has(c.jid)
              return (
                <li key={c.jid}>
                  <button type="button" onClick={() => toggle(c.jid)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-[var(--bg-hover)]">
                    <span
                      className={cn(
                        'flex h-5 w-5 shrink-0 items-center justify-center rounded border',
                        checked ? 'border-[var(--accent-2)] bg-[var(--accent-2)] text-[#111b21]' : 'border-[var(--border-strong)]',
                      )}
                    >
                      {checked && <Check size={13} strokeWidth={3} />}
                    </span>
                    <Avatar jid={c.jid} name={contactDisplayName(c)} url={c.avatar} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px]">{contactDisplayName(c)}</span>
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
