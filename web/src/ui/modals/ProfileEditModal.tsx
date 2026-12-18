import React, { useEffect, useRef, useState } from 'react'
import { Camera, Loader2, Check, WifiOff } from 'lucide-react'
import { useUi } from '../../state/store'
import { accounts } from '../../protocol/accounts'
import { formatPhone } from '../../protocol/normalize'
import { Avatar, Modal, cn } from '../common'
import { accountNickname, accountTitle } from '../AccountManager'
import { AvatarEditorModal } from './AvatarEditorModal'

/** Edit profile (nickname / avatar / about) of a specific account, opened from the rail profile card. */
export function ProfileEditModal({ accountId }: { accountId: string }) {
  const setModal = useUi((s) => s.setModal)
  const toast = useUi((s) => s.toast)
  const account = useUi((s) => s.accounts.find((a) => a.id === accountId))
  const client = accounts.getClient(accountId)
  const snap = client?.getSnapshot()
  const me = snap?.me || null

  const looksLikePhone = (s?: string) => !!s && /^[+\d][\d\s-]*$/.test(s.trim())
  const rawMeName = me?.name && me.name !== '~' ? me.name : ''
  const accRealName = account?.name && !looksLikePhone(account.name) ? account.name : ''
  const realName = rawMeName || accRealName

  const [name, setName] = useState(realName)
  const [about, setAbout] = useState(me?.status || '')
  const [remarkInput, setRemarkInput] = useState(account?.remark || '')
  const [savingName, setSavingName] = useState(false)
  const [savingAbout, setSavingAbout] = useState(false)
  const [savingRemark, setSavingRemark] = useState(false)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [avatarFile, setAvatarFile] = useState<File | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const connected = account?.status === 'connected' && !!client
  const remarkText = String(account?.remark || '').trim()
  const displayName = realName
    ? remarkText
      ? `${realName}（${remarkText}）`
      : realName
    : account
      ? accountTitle(account)
      : '未设置昵称'
  const avatarUrl = account?.avatar ?? me?.avatar ?? undefined

  // keep the input in sync with synced profile name changes (e.g. pushName arrives from app state)
  useEffect(() => {
    setName(realName)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, realName])

  useEffect(() => {
    setRemarkInput(account?.remark || '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, account?.remark])

  const saveRemark = async () => {
    if (!account) return
    setSavingRemark(true)
    try {
      await accounts.setAccountRemark(accountId, remarkInput)
      useUi.getState().refreshAccounts()
      toast(remarkInput.trim() ? '账号备注已更新' : '已清除账号备注', 'success')
    } catch (err: any) {
      toast(err?.message || '保存备注失败', 'error')
    } finally {
      setSavingRemark(false)
    }
  }

  const saveName = async () => {
    const v = name.trim()
    if (!v) {
      toast('昵称不能为空', 'error')
      return
    }
    if (!client) return
    setSavingName(true)
    try {
      await client.updateMyName(v)
      toast('昵称已更新', 'success')
    } catch (err: any) {
      toast(err?.message || '更新昵称失败', 'error')
    } finally {
      setSavingName(false)
    }
  }

  const saveAbout = async () => {
    if (!client) return
    setSavingAbout(true)
    try {
      await client.updateMyStatus(about.trim())
      toast('个性签名已更新', 'success')
    } catch (err: any) {
      toast(err?.message || '更新签名失败', 'error')
    } finally {
      setSavingAbout(false)
    }
  }

  const onPickAvatar = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f || !client) return
    // Open the avatar editor first; upload only after the user confirms.
    setAvatarFile(f)
  }

  const removeAvatar = async () => {
    if (!client) return
    if (!confirm('移除头像？')) return
    setAvatarBusy(true)
    try {
      await client.removeMyAvatar()
      toast('已移除头像', 'success')
    } catch (err: any) {
      toast(err?.message || '移除头像失败', 'error')
    } finally {
      setAvatarBusy(false)
    }
  }

  return (
    <>
    <Modal title="修改资料" onClose={() => setModal(null)} width="max-w-[440px]">
      <div className="space-y-5 p-5">
        {!connected && (
          <div className="flex items-center gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-500">
            <WifiOff size={15} /> 账号当前离线，连接后才能保存资料修改
          </div>
        )}

        <div className="flex items-center gap-4">
          <div className="relative shrink-0">
            <Avatar jid={account?.jid || accountId} name={realName || (account ? accountNickname(account) : '')} url={avatarUrl} size={76} />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={avatarBusy || !connected}
              className="absolute -bottom-1 -right-1 flex h-7 w-7 items-center justify-center rounded-full border-2 border-[var(--bg-modal)] bg-[var(--accent)] text-white hover:brightness-110 disabled:opacity-50"
              title="更换头像"
            >
              {avatarBusy ? <Loader2 size={13} className="animate-spin" /> : <Camera size={13} />}
            </button>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onPickAvatar(e)} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[16px] font-semibold">{displayName}</div>
            <div className="mt-0.5 truncate text-[12.5px] text-[var(--text-secondary)]">
              {account?.phone && formatPhone(account.phone) !== displayName ? formatPhone(account.phone) : account?.jid || ''}
            </div>
            <button
              type="button"
              onClick={() => void removeAvatar()}
              disabled={avatarBusy || !connected || !avatarUrl}
              className="mt-1.5 text-[12.5px] text-[var(--accent-2)] hover:underline disabled:opacity-40"
            >
              移除头像
            </button>
          </div>
        </div>

        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-[12px] text-[var(--text-secondary)]">昵称</span>
            <div className="flex gap-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="未设置昵称，输入新的昵称"
                className="min-w-0 flex-1 rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              <button
                type="button"
                disabled={!connected || savingName || !name.trim() || name.trim() === realName}
                onClick={() => void saveName()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
              >
                {savingName ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} 保存
              </button>
            </div>
          </label>
          <label className="block">
            <span className="mb-1 flex items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
              <span>账号备注（仅本地显示）</span>
              <span className="text-[11px] text-[var(--text-muted)]">备注后显示为「昵称（备注）」</span>
            </span>
            <div className="flex gap-2">
              <input
                value={remarkInput}
                maxLength={60}
                onChange={(e) => setRemarkInput(e.target.value)}
                placeholder="例如：客服1号 / 马来西亚设备"
                className="min-w-0 flex-1 rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              <button
                type="button"
                disabled={savingRemark || remarkInput.trim() === (account?.remark || '')}
                onClick={() => void saveRemark()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
              >
                {savingRemark ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} 保存
              </button>
            </div>
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] text-[var(--text-secondary)]">个性签名</span>
            <div className="flex gap-2">
              <input
                value={about}
                onChange={(e) => setAbout(e.target.value)}
                placeholder="介绍一下自己…"
                className="min-w-0 flex-1 rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              <button
                type="button"
                disabled={!connected || savingAbout}
                onClick={() => void saveAbout()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
              >
                {savingAbout ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} 保存
              </button>
            </div>
          </label>
        </div>

        <div className="space-y-1 rounded-xl bg-[var(--bg-header)] px-3 py-2.5 text-[12px] text-[var(--text-secondary)]">
          <div className="flex items-center justify-between gap-3">
            <span>账号 ID</span>
            <span className="truncate font-mono text-[11px] text-[var(--text-muted)]" title={account?.jid || ''}>
              {account?.jid || '—'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span>状态</span>
            <span className={cn(connected ? 'text-[#10b981]' : 'text-amber-500')}>{connected ? '已连接' : '未连接'}</span>
          </div>
        </div>
      </div>
    </Modal>
    {avatarFile && client && (
      <AvatarEditorModal
        file={avatarFile}
        title="编辑账号头像"
        onCancel={() => setAvatarFile(null)}
        onApply={async (blob) => {
          try {
            await client.updateMyAvatar(blob)
            toast('头像已更新', 'success')
            setAvatarFile(null)
          } catch (err: any) {
            toast(err?.message || '更新头像失败', 'error')
          }
        }}
      />
    )}
    </>
  )
}
