import React, { useEffect, useRef, useState } from 'react'
import { Camera, Loader2, Check, LogOut, Moon, Sun, Volume2, Bell, Trash2, ShieldCheck, Smartphone, Info } from 'lucide-react'
import { useUi } from '../../state/store'
import {
  getNotificationSupport,
  playBeep,
  requestNotificationPermission,
  showDesktopNotification,
} from '../../state/notify'
import { wa } from '../../protocol/client'
import { formatPhone } from '../../protocol/normalize'
import { Avatar, Modal, Toggle, cn } from '../common'
import { resetTourDone, startTour } from '../../state/tour'
import { AvatarEditorModal } from './AvatarEditorModal'

export function SettingsModal() {
  const me = useUi((s) => s.me)
  const conn = useUi((s) => s.conn)
  const theme = useUi((s) => s.theme)
  const soundEnabled = useUi((s) => s.soundEnabled)
  const notifyEnabled = useUi((s) => s.notifyEnabled)
  const setModal = useUi((s) => s.setModal)
  const clearMediaCache = useUi((s) => s.clearMediaCache)
  const logoutActiveAccount = useUi((s) => s.logoutAccount)
  const activeAccountId = useUi((s) => s.activeAccountId)
  const setTheme = useUi((s) => s.setTheme)
  const setSoundEnabled = useUi((s) => s.setSoundEnabled)
  const setNotifyEnabled = useUi((s) => s.setNotifyEnabled)
  const toast = useUi((s) => s.toast)

  const [name, setName] = useState(me?.name || '')
  const [status, setStatus] = useState(me?.status || '')
  const [savingName, setSavingName] = useState(false)
  const [savingStatus, setSavingStatus] = useState(false)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [avatarFile, setAvatarFile] = useState<File | null>(null)
  const [notifyInfo, setNotifyInfo] = useState(() => getNotificationSupport())
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const refresh = () => setNotifyInfo(getNotificationSupport())
    refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  useEffect(() => {
    setName(me?.name || '')
    setStatus(me?.status || '')
  }, [me?.name, me?.status])

  const saveName = async () => {
    const v = name.trim()
    if (!v) {
      toast('昵称不能为空', 'error')
      return
    }
    setSavingName(true)
    try {
      await wa.updateMyName(v)
      toast('昵称已更新', 'success')
    } catch (err: any) {
      toast(err?.message || '更新昵称失败', 'error')
    } finally {
      setSavingName(false)
    }
  }

  const saveStatus = async () => {
    setSavingStatus(true)
    try {
      await wa.updateMyStatus(status.trim())
      toast('个性签名已更新', 'success')
    } catch (err: any) {
      toast(err?.message || '更新签名失败', 'error')
    } finally {
      setSavingStatus(false)
    }
  }

  const onPickAvatar = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    // Open the avatar editor first; upload only after the user confirms.
    setAvatarFile(f)
  }

  const removeAvatar = async () => {
    if (!confirm('移除头像？')) return
    setAvatarBusy(true)
    try {
      await wa.removeMyAvatar()
      toast('已移除头像', 'success')
    } catch (err: any) {
      toast(err?.message || '移除头像失败', 'error')
    } finally {
      setAvatarBusy(false)
    }
  }

  const toggleNotify = async (v: boolean) => {
    setNotifyEnabled(v)
    if (!v) {
      setNotifyInfo(getNotificationSupport())
      return
    }
    const info = getNotificationSupport()
    if (!info.supported) {
      setNotifyInfo(info)
      toast(info.reason || '当前环境不支持桌面通知', 'error')
      return
    }
    const perm = await requestNotificationPermission()
    setNotifyInfo(getNotificationSupport())
    if (perm === 'granted') toast('桌面通知已开启', 'success')
    else if (perm === 'denied') toast('浏览器已禁止桌面通知，请在站点设置中允许通知后重试', 'error')
    else toast('未获得通知权限，可稍后再次开启并允许', 'info')
  }

  const testNotify = async () => {
    const info = getNotificationSupport()
    if (!info.supported) {
      toast(info.reason || '当前环境不支持桌面通知', 'error')
      return
    }
    let perm = Notification.permission
    if (perm === 'default') perm = await requestNotificationPermission()
    setNotifyInfo(getNotificationSupport())
    if (perm !== 'granted') {
      toast(perm === 'denied' ? '浏览器已禁止桌面通知，请在站点设置中允许通知' : '未授予通知权限', 'error')
      return
    }
    if (!useUi.getState().notifyEnabled) setNotifyEnabled(true)
    const ok = showDesktopNotification({
      title: 'WebWS 桌面通知测试',
      body: '桌面通知工作正常，收到新消息时会这样提醒你。',
      tag: 'webws-notify-test',
    })
    if (!ok) toast('系统通知发送失败，请检查系统通知设置', 'error')
  }

  const notifyDesc = (() => {
    if (!notifyInfo.supported) {
      return `页面在后台时弹出系统通知（${notifyInfo.reason || '当前环境不支持'}）`
    }
    if (notifyInfo.permission === 'denied') {
      return '页面在后台时弹出系统通知（已被浏览器禁止，请在站点设置中允许通知后刷新页面）'
    }
    if (notifyInfo.permission === 'default') {
      return '页面在后台或未查看该会话时弹出系统通知（尚未授权，开启或点击「测试」时会请求权限）'
    }
    return '页面在后台或未查看该会话时弹出系统通知'
  })()

  return (
    <>
    <Modal title="设置" onClose={() => setModal(null)} width="max-w-xl">
      <div className="space-y-6 p-5">
        {/* Profile */}
        <section>
          <h3 className="mb-3 text-[13px] font-medium uppercase tracking-wide text-[var(--text-secondary)]">个人资料</h3>
          <div className="flex items-start gap-5">
            <div className="relative shrink-0">
              <Avatar jid={me?.jid} name={me?.name} url={me?.avatar} size={96} />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={avatarBusy}
                className="absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full border-2 border-[var(--bg-modal)] bg-[var(--accent)] text-white hover:brightness-110"
                title="更换头像"
              >
                {avatarBusy ? <Loader2 size={15} className="animate-spin" /> : <Camera size={15} />}
              </button>
              <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onPickAvatar(e)} />
            </div>
            <div className="min-w-0 flex-1 space-y-3">
              <div className="text-[15px] font-medium">{me?.name || '未设置昵称'}</div>
              <div className="text-[13px] text-[var(--text-secondary)]">{me?.phone ? formatPhone(me.phone) : ''}</div>
              <button type="button" onClick={() => void removeAvatar()} disabled={avatarBusy || !me?.avatar} className="text-[13px] text-[var(--accent-2)] hover:underline disabled:opacity-40">
                移除头像
              </button>
            </div>
          </div>

          <div className="mt-4 space-y-3">
            <label className="block">
              <span className="mb-1 block text-[12px] text-[var(--text-secondary)]">昵称</span>
              <div className="flex gap-2">
                <input value={name} onChange={(e) => setName(e.target.value)} className="min-w-0 flex-1 rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)]" />
                <button
                  type="button"
                  disabled={savingName || name.trim() === (me?.name || '')}
                  onClick={() => void saveName()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
                >
                  {savingName ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} 保存
                </button>
              </div>
            </label>
            <label className="block">
              <span className="mb-1 block text-[12px] text-[var(--text-secondary)]">个性签名</span>
              <div className="flex gap-2">
                <input value={status} onChange={(e) => setStatus(e.target.value)} placeholder="介绍一下自己…" className="min-w-0 flex-1 rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]" />
                <button
                  type="button"
                  disabled={savingStatus}
                  onClick={() => void saveStatus()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
                >
                  {savingStatus ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} 保存
                </button>
              </div>
            </label>
          </div>
        </section>

        {/* Preferences */}
        <section>
          <h3 className="mb-3 text-[13px] font-medium uppercase tracking-wide text-[var(--text-secondary)]">偏好设置</h3>
          <div className="space-y-1 rounded-xl bg-[var(--bg-panel)] p-2">
            <div className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5">
              <div className="flex items-center gap-3">
                {theme === 'dark' ? <Moon size={18} className="text-[var(--text-secondary)]" /> : <Sun size={18} className="text-[var(--text-secondary)]" />}
                <div>
                  <div className="text-sm">界面主题</div>
                  <div className="text-[12px] text-[var(--text-secondary)]">选择深色或浅色外观</div>
                </div>
              </div>
              <div className="flex gap-1 rounded-full bg-[var(--bg-input)] p-1">
                {(['dark', 'light'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTheme(t)}
                    className={cn('rounded-full px-3 py-1 text-[12px]', theme === t ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-secondary)]')}
                  >
                    {t === 'dark' ? '深色' : '浅色'}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5">
              <div className="flex items-center gap-3">
                <Volume2 size={18} className="text-[var(--text-secondary)]" />
                <div>
                  <div className="text-sm">消息提示音</div>
                  <div className="text-[12px] text-[var(--text-secondary)]">收到新消息时播放提示音（静音会话不响）</div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => playBeep()}
                  title="试听提示音"
                  className="rounded-md border border-[var(--border-strong)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  试听
                </button>
                <Toggle checked={soundEnabled} onChange={setSoundEnabled} />
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5">
              <div className="flex items-center gap-3">
                <Info size={18} className="text-[var(--text-secondary)]" />
                <div>
                  <div className="text-sm">新手引导</div>
                  <div className="text-[12px] text-[var(--text-secondary)]">重新查看添加账号、切换/删除账号与菜单功能教学</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setModal(null)
                  resetTourDone()
                  startTour()
                }}
                className="shrink-0 rounded-full border border-[var(--border-strong)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent-2)] transition hover:bg-[var(--bg-hover)]"
              >
                重新查看
              </button>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5">
              <div className="flex items-center gap-3">
                <Bell size={18} className="text-[var(--text-secondary)]" />
                <div>
                  <div className="text-sm">桌面通知</div>
                  <div className="text-[12px] leading-relaxed text-[var(--text-secondary)]">{notifyDesc}</div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void testNotify()}
                  title="发送一条测试系统通知"
                  className="rounded-md border border-[var(--border-strong)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  测试
                </button>
                <Toggle checked={notifyEnabled} onChange={(v) => void toggleNotify(v)} />
              </div>
            </div>
          </div>
        </section>

        {/* Data & session */}
        <section>
          <h3 className="mb-3 text-[13px] font-medium uppercase tracking-wide text-[var(--text-secondary)]">数据与账号</h3>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--bg-panel)] px-4 py-3">
              <div>
                <div className="text-sm">本地媒体缓存</div>
                <div className="text-[12px] text-[var(--text-secondary)]">已下载的图片、视频、语音和文档保存在 IndexedDB 中</div>
              </div>
              <button
                type="button"
                onClick={() => void clearMediaCache()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-strong)] px-3 py-1.5 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                <Trash2 size={14} /> 清除
              </button>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--bg-panel)] px-4 py-3">
              <div>
                <div className="text-sm">退出登录</div>
                <div className="text-[12px] text-[var(--text-secondary)]">解除此浏览器的设备关联并清除本地聊天记录</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (confirm('退出当前 WhatsApp 账号？本地聊天数据将被清除，可稍后在账号管理中重新扫码登录。')) {
                    setModal(null)
                    if (activeAccountId) void logoutActiveAccount(activeAccountId)
                  }
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--danger)]/50 px-3 py-1.5 text-[12.5px] text-[var(--danger)] hover:bg-red-500/10"
              >
                <LogOut size={14} /> 退出登录
              </button>
            </div>
          </div>
        </section>

        {/* About */}
        <section>
          <h3 className="mb-3 text-[13px] font-medium uppercase tracking-wide text-[var(--text-secondary)]">关于</h3>
          <div className="space-y-2 rounded-xl bg-[var(--bg-panel)] p-4 text-[12.5px] text-[var(--text-secondary)]">
            <div className="flex items-center gap-2 text-[var(--text-primary)]">
              <ShieldCheck size={16} className="text-[var(--accent-2)]" />
              <span className="font-medium">WebWS · 纯浏览器 WhatsApp 网页客户端</span>
            </div>
            <p className="leading-relaxed">
              本页面不依赖任何后端服务：直接在浏览器中运行 WhatsApp Web 多设备协议（Noise 握手、Signal 端到端加密、Sender Key 群组加密，均为 WASM 实现），通过 WSS 连接 WhatsApp 官方服务器。账号凭证与聊天记录仅保存在本机浏览器的 IndexedDB 中。
            </p>
            <div className="flex items-center gap-2">
              <Smartphone size={14} /> 连接状态：{conn.status === 'connected' ? '已连接' : conn.status}
            </div>
            <div className="flex items-center gap-2">
              <Info size={14} /> 协议库：Baileys 7.2.3 · 界面：React + Vite + Tailwind
            </div>
          </div>
        </section>
      </div>
    </Modal>
    {avatarFile && (
      <AvatarEditorModal
        file={avatarFile}
        title="编辑账号头像"
        onCancel={() => setAvatarFile(null)}
        onApply={async (blob) => {
          try {
            await wa.updateMyAvatar(blob)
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
