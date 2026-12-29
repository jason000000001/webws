import React, { useEffect, useState } from 'react'
import { Moon, Sun, Volume2,
  Phone, Bell, Trash2, Info, LogOut } from 'lucide-react'
import { useUi } from '../../state/store'
import { getCachedAuthUser, logoutBackend } from '../../state/backend'
import {
  getNotificationSupport,
  playBeep,
  requestNotificationPermission,
  showDesktopNotification,
} from '../../state/notify'
import { Modal, Toggle, cn } from '../common'
import { resetTourDone, startTour } from '../../state/tour'

export function SettingsModal() {
  const theme = useUi((s) => s.theme)
  const soundEnabled = useUi((s) => s.soundEnabled)
  const notifyEnabled = useUi((s) => s.notifyEnabled)
  const setModal = useUi((s) => s.setModal)
  const clearMediaCache = useUi((s) => s.clearMediaCache)
  const setTheme = useUi((s) => s.setTheme)
  const setSoundEnabled = useUi((s) => s.setSoundEnabled)
  const setNotifyEnabled = useUi((s) => s.setNotifyEnabled)
  const phoneIdentityCalls = useUi((s) => s.phoneIdentityCalls)
  const setPhoneIdentityCalls = useUi((s) => s.setPhoneIdentityCalls)
  const toast = useUi((s) => s.toast)

  const [notifyInfo, setNotifyInfo] = useState(() => getNotificationSupport())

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
    <Modal title="设置" onClose={() => setModal(null)} width="max-w-xl">
      <div className="space-y-6 p-5">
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
                <Phone size={18} className="text-[var(--text-secondary)]" />
                <div>
                  <div className="text-sm">允许协议号通话</div>
                  <div className="text-[12px] text-[var(--text-secondary)]">以手机身份登录的导入账号拨打/接听语音视频通话。实测有封号风险，默认关闭；扫码登录的账号不受影响。</div>
                </div>
              </div>
              <Toggle checked={phoneIdentityCalls} onChange={setPhoneIdentityCalls} />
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

        {/* System account */}
        <section>
          <h3 className="mb-3 text-[13px] font-medium uppercase tracking-wide text-[var(--text-secondary)]">系统账号</h3>
          <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--bg-panel)] px-4 py-3">
            <div className="min-w-0">
              <div className="truncate text-sm">{getCachedAuthUser()?.userName || getCachedAuthUser()?.account || '已登录'}</div>
              <div className="text-[12px] text-[var(--text-secondary)]">系统登录凭证保存在本机，退出后需重新登录</div>
            </div>
            <button
              type="button"
              onClick={() => {
                if (!confirm('退出当前系统登录？')) return
                void logoutBackend().finally(() => location.reload())
              }}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--danger)]/50 px-3 py-1.5 text-[12.5px] text-[var(--danger)] hover:bg-red-500/10"
            >
              <LogOut size={14} /> 退出登录
            </button>
          </div>
        </section>

        {/* System data */}
        <section>
          <h3 className="mb-3 text-[13px] font-medium tracking-wide text-[var(--text-secondary)]">数据与缓存</h3>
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
          </div>
        </section>
      </div>
    </Modal>
  )
}
