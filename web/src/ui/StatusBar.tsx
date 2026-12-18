import React, { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useUi } from '../state/store'
import { fetchVersionInfo, formatBuildTime, type VersionInfo } from '../state/version'
import { cn } from './common'
import { accountStatusInfo } from './accountStatus'

function SignalBars({ level, tone }: { level: number; tone: 'ok' | 'warn' | 'bad' }) {
  const active = tone === 'ok' ? 'bg-[#10b981]' : tone === 'warn' ? 'bg-amber-400' : 'bg-red-500'
  return (
    <span className="inline-flex items-end gap-[2px]" aria-hidden>
      {[4, 6, 8, 11].map((h, i) => (
        <span
          key={i}
          className={cn('w-[3px] rounded-sm transition-colors', i < level ? active : 'bg-[var(--border-strong)] opacity-60')}
          style={{ height: h }}
        />
      ))}
    </span>
  )
}

/** Footer status bar: network signal / connection state + web version & build time. */
export function AppStatusBar() {
  const conn = useUi((s) => s.conn)
  const view = useUi((s) => s.view)
  const activeAccountId = useUi((s) => s.activeAccountId)
  const accountList = useUi((s) => s.accounts)
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine)
  const [loaded, setLoaded] = useState<VersionInfo | null>(null)
  const [server, setServer] = useState<VersionInfo | null>(null)

  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])

  useEffect(() => {
    let alive = true
    const load = async () => {
      const info = await fetchVersionInfo()
      if (!alive) return
      setServer(info)
      setLoaded((prev) => prev ?? info)
    }
    void load()
    const timer = setInterval(() => void load(), 30000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  // On the account-manager view there is no active chat client, so derive the
  // signal from the account list instead of the idle placeholder connection.
  const inChats = view === 'chats' && !!activeAccountId
  const connectedCount = accountList.filter((a) => a.status === 'connected' && !a.loggedOut).length
  const connectingAccount = accountList.find((a) => a.status === 'connecting' || a.status === 'loading')
  const erroredAccount = accountList.find((a) => a.status === 'error')
  const effectiveStatus: typeof conn.status = inChats
    ? conn.status
    : connectedCount > 0
      ? 'connected'
      : connectingAccount
        ? 'connecting'
        : erroredAccount
          ? 'error'
          : accountList.some((a) => !a.loggedOut)
            ? 'idle'
            : 'logged_out'
  const effectiveCloseInfo = inChats ? conn.closeInfo : connectingAccount?.closeInfo || (erroredAccount?.error ? { reason: erroredAccount.error, attempt: 1 } : null)
  const status = effectiveStatus
  const connected = status === 'connected'
  const connecting = status === 'connecting' || status === 'loading' || status === 'pairing' || status === 'qr'
  const level = !online ? 0 : connected ? 4 : connecting ? 2 : 1
  const tone: 'ok' | 'warn' | 'bad' = !online || (!connected && !connecting) ? 'bad' : connected ? 'ok' : 'warn'
  const onlineCount = connectedCount
  const label = !online
    ? '设备离线'
    : connected
      ? onlineCount > 1
        ? `网络正常 · ${onlineCount} 在线`
        : '网络正常'
      : connecting
        ? !inChats && connectingAccount
          ? accountStatusInfo(connectingAccount).label
          : effectiveCloseInfo
            ? (effectiveCloseInfo as any).code === 440
              ? '被顶号 · 重连中…'
              : '已掉线 · 重连中…'
            : '连接中…'
        : status === 'logged_out'
          ? '未登录'
          : status === 'error'
            ? erroredAccount
              ? accountStatusInfo(erroredAccount).label
              : '已掉线'
            : '未连接'
  const detail = !online
    ? '浏览器当前处于离线状态'
    : connected
      ? `WhatsApp 连接正常${onlineCount ? `（${onlineCount} 个账号在线）` : ''}`
      : effectiveCloseInfo
        ? `${effectiveCloseInfo.reason}（第 ${effectiveCloseInfo.attempt} 次重试）`
        : label

  const updateAvailable = !!(server && loaded && server.build !== loaded.build)
  const buildText = loaded ? formatBuildTime(loaded.build) : ''

  return (
    <div className="mt-1 flex items-center justify-between gap-2 border-t border-[var(--border-color)] px-1 pt-2 text-[10.5px]">
      <span className="flex min-w-0 items-center gap-1.5" title={detail}>
        <SignalBars level={level} tone={tone} />
        <span
          className={cn(
            'truncate font-medium',
            tone === 'ok' ? 'text-[#10b981]' : tone === 'warn' ? 'text-amber-500' : 'text-red-500',
            tone === 'warn' && 'animate-pulse',
          )}
        >
          {label}
        </span>
      </span>
      <span
        className="flex shrink-0 items-center gap-1 text-[var(--text-muted)]"
        title={`网页版本 v${loaded?.version || '—'}（构建 ${buildText || '—'}）\n构建时间会随代码更新变化，刷新后看到最新构建时间即说明已加载最新版`}
      >
        <span className="font-mono text-[10px]">v{loaded?.version || '—'}</span>
        {buildText && <span className="font-mono text-[10px] opacity-80">· {buildText}</span>}
        {updateAvailable && (
          <button
            type="button"
            onClick={() => location.reload()}
            className="ml-0.5 inline-flex items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-2)] hover:brightness-110"
            title="检测到新版本，点击刷新页面"
          >
            <RefreshCw size={9} /> 更新
          </button>
        )}
      </span>
    </div>
  )
}
