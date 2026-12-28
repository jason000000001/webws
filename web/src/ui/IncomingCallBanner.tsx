import React, { useEffect } from 'react'
import { Phone, PhoneOff, Video } from 'lucide-react'
import { useUi } from '../state/store'
import { accounts } from '../protocol/accounts'
import { contactDisplayName } from '../protocol/db'
import { formatPhone, jidUser, jidPlaceholderLabel } from '../protocol/normalize'
import { Avatar } from './common'
import { accountTitle } from './AccountManager'

/** Floating banner for an incoming voice/video call with an active reject/hang-up action. */
export function IncomingCallBanner() {
  const call = useUi((s) => s.incomingCall)
  const dismissIncomingCall = useUi((s) => s.dismissIncomingCall)
  const rejectIncomingCall = useUi((s) => s.rejectIncomingCall)
  // subscribe to account list so nickname/remark changes render live
  useUi((s) => s.accounts)

  useEffect(() => {
    if (!call) return
    const id = call.id
    const timer = setTimeout(() => dismissIncomingCall(id), 70000)
    return () => clearTimeout(timer)
  }, [call?.id, call?.startedAt, dismissIncomingCall])

  if (!call) return null

  const client = accounts.getClient(call.accountId)
  const rec = accounts.getRecord(call.accountId)
  const jid = call.chatJid || call.callerPn || call.from || ''
  let chat = jid ? client?.db.getChat(jid) : undefined
  if (!chat && call.callerPn) chat = client?.db.getChat(call.callerPn)
  const contact =
    (jid ? client?.db.getContact(jid) : undefined) ||
    (call.callerPn ? client?.db.getContact(call.callerPn) : undefined) ||
    (call.from ? client?.db.getContact(call.from) : undefined)
  const rawName = String(chat?.name || (contact ? contactDisplayName(contact) : '') || '').trim()
  const phone =
    chat?.phone ||
    contact?.phone ||
    (call.callerPn ? jidUser(call.callerPn) : '') ||
    (jid && !jid.endsWith('@lid') ? jidUser(jid) : '')
  const name = rawName && rawName !== '~' ? rawName : phone ? formatPhone(phone) : jid ? jidPlaceholderLabel(jid) : '未知号码'
  const accLabel = rec ? accountTitle(rec) : ''
  const avatarUrl = chat?.avatar || contact?.avatar || undefined

  return (
    <div
      role="dialog"
      aria-label={call.isVideo ? '视频来电' : '语音来电'}
      className="fixed left-1/2 top-5 z-[80] w-[min(430px,calc(100vw-28px))] -translate-x-1/2"
    >
      <div className="flex items-center gap-3 rounded-2xl border border-[#25d366]/35 bg-[#1f2c33] p-3.5 text-white shadow-2xl ring-1 ring-black/30">
        <div className="relative shrink-0">
          <Avatar jid={jid || call.accountId} name={name} url={avatarUrl} size={46} />
          <span className="absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-[#1f2c33] bg-[#25d366] text-white">
            {call.isVideo ? <Video size={11} /> : <Phone size={11} />}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[#25d366]">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#25d366]" />
            {call.isGroup ? '群组' : ''}
            {call.isVideo ? '视频来电' : '语音来电'}
            {accLabel ? <span className="truncate font-normal text-white/55"> · {accLabel}</span> : null}
          </div>
          <div className="mt-0.5 truncate text-[14.5px] font-semibold leading-tight">{name}</div>
          {phone && formatPhone(phone) !== name && (
            <div className="mt-0.5 truncate text-[11.5px] leading-tight text-white/60">{formatPhone(phone)}</div>
          )}
        </div>
        <button
          type="button"
          onClick={() => void rejectIncomingCall(call.id)}
          title="挂断并拒绝来电"
          aria-label="挂断来电"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-red-500 text-white shadow-md transition hover:brightness-110 active:scale-95"
        >
          <PhoneOff size={19} />
        </button>
      </div>
    </div>
  )
}
