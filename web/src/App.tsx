import React, { Profiler, useEffect, useMemo, useState } from 'react'
import { Lock, MessageSquare, MonitorSmartphone, RefreshCw } from 'lucide-react'
import { useUi } from './state/store'
import { clearAuthStorage, verifyStoredSession } from './state/backend'
import { startSessionSocket, stopSessionSocket } from './state/sessionSocket'
import { recordRender } from './state/hangWatch'
import { LoginPage } from './ui/LoginPage'
import { takeOverTab } from './state/tabLock'
import { wa } from './protocol/client'
import { accounts } from './protocol/accounts'
import { AccountRail } from './ui/Rail'
import { ChatListColumn } from './ui/Sidebar'
import { AccountsListColumn, AccountsMain } from './ui/AccountManager'
import { ChatView } from './ui/chat/ChatView'
import { InfoPanel } from './ui/InfoPanel'
import { NewChatModal } from './ui/modals/NewChatModal'
import { NewGroupModal } from './ui/modals/NewGroupModal'
import { JoinGroupModal } from './ui/modals/JoinGroupModal'
import { ForwardModal } from './ui/modals/ForwardModal'
import { SettingsModal } from './ui/modals/SettingsModal'
import { MediaViewer } from './ui/modals/MediaViewer'
import { StatusComposer, StatusViewer } from './ui/modals/Status'
import { AddAccountModal } from './ui/modals/AddAccountModal'
import { ImportAccountModal } from './ui/modals/ImportAccountModal'
import { ProfileEditModal } from './ui/modals/ProfileEditModal'
import { BatchContactsModal } from './ui/modals/BatchContactsModal'
import { BroadcastModal } from './ui/modals/BroadcastModal'
import { StatsModal } from './ui/modals/StatsModal'
import { ReadListModal } from './ui/modals/ReadListModal'
import { AvatarViewer } from './ui/modals/AvatarViewer'
import { GuidedTour } from './ui/GuidedTour'
import { IncomingCallBanner } from './ui/IncomingCallBanner'
import { Spinner, Toasts, cn } from './ui/common'

export function App() {
  const [authState, setAuthState] = useState<'checking' | 'login' | 'authed'>('checking')
  const [authNotice, setAuthNotice] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const check = async () => {
      try {
        const res = await verifyStoredSession()
        if (!alive) return
        if (res.user || res.offline) setAuthState('authed')
        else setAuthState('login')
      } catch {
        if (alive) setAuthState('login')
      }
    }
    void check()
    const onExpired = (ev: Event) => {
      const detail = (ev as CustomEvent | undefined)?.detail
      clearAuthStorage()
      // Reset the workspace back to the account list and release all active
      // WhatsApp clients so another browser that logged in can take over.
      try {
        useUi.getState().backToAccounts()
      } catch {
        // ignore
      }
      try {
        accounts.releaseAll()
      } catch {
        // ignore
      }
      setAuthNotice(String(detail?.message || '登录已过期，请重新登录'))
      setAuthState('login')
    }
    window.addEventListener('webws:auth-expired', onExpired)
    return () => {
      alive = false
      window.removeEventListener('webws:auth-expired', onExpired)
    }
  }, [])

  useEffect(() => {
    if (authState !== 'authed') return
    startSessionSocket()
    return () => stopSessionSocket()
  }, [authState])

  if (authState === 'checking') {
    return (
      <div className="login-shell flex h-full w-full flex-col items-center justify-center gap-4 text-white/60">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[#25d366]/15 text-[#7ef0b4]">
          <Spinner size={26} />
        </div>
        <div className="text-sm tracking-wide">正在验证登录状态…</div>
      </div>
    )
  }

  if (authState === 'login') {
    return (
      <LoginPage
        initialError={authNotice}
        onSuccess={() => {
          setAuthNotice(null)
          setAuthState('authed')
        }}
      />
    )
  }

  return <Workspace />
}

function Workspace() {
  const booted = useUi((s) => s.booted)
  const tabRole = useUi((s) => s.tabRole)
  const view = useUi((s) => s.view)
  const activeAccountId = useUi((s) => s.activeAccountId)
  const theme = useUi((s) => s.theme)
  const activeChatJid = useUi((s) => s.activeChatJid)
  const accountList = useUi((s) => s.accounts)
  const modal = useUi((s) => s.modal)

  useEffect(() => {
    void useUi.getState().bootstrap()
    const syncDevices = () => {
      if (document.visibilityState === 'visible') void accounts.restoreFromBackend(true)
    }
    window.addEventListener('focus', syncDevices)
    document.addEventListener('visibilitychange', syncDevices)
    return () => {
      window.removeEventListener('focus', syncDevices)
      document.removeEventListener('visibilitychange', syncDevices)
    }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  const unread = useMemo(() => accountList.reduce((sum, a) => sum + (a.unread || 0), 0), [accountList])
  useEffect(() => {
    document.title = unread > 0 ? `(${unread > 99 ? '99+' : unread}) WhatsApp 多账号管理` : 'WhatsApp 多账号管理 · WebWS'
  }, [unread])

  // Official WhatsApp behavior: only mark the open chat read while the page is
  // visible & focused; hidden/background windows keep incoming messages unread
  // until the user returns to the chat.
  useEffect(() => {
    const markOpenChatRead = () => {
      const s = useUi.getState()
      if (s.view === 'chats' && s.activeChatJid && s.conn.status === 'connected') {
        void wa.markRead(s.activeChatJid)
      }
    }
    const onFocus = () => {
      const s = useUi.getState()
      if (document.visibilityState === 'visible') markOpenChatRead()
      if (s.view === 'chats') void wa.sendPresence('available')
    }
    const onBlur = () => {
      if (useUi.getState().view === 'chats') void wa.sendPresence('unavailable')
    }
    const onVisibility = () => {
      const s = useUi.getState()
      if (document.visibilityState === 'hidden') {
        if (s.view === 'chats') void wa.sendPresence('unavailable')
        return
      }
      markOpenChatRead()
      if (s.view === 'chats') {
        void wa.sendPresence('available')
        void useUi.getState().refreshChats()
      }
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  if (!booted) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-[var(--bg-app)] text-[var(--text-secondary)]">
        <Spinner size={30} className="text-[var(--accent-2)]" />
        <div className="text-sm">正在启动 WebWS…</div>
      </div>
    )
  }

  if (tabRole === 'follower') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-[var(--bg-app)] px-6 text-center">
        <div className="flex max-w-md flex-col items-center rounded-3xl border border-[var(--border-color)] bg-[var(--bg-panel)] px-8 py-10 shadow-lg">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-2)]">
            <MonitorSmartphone size={30} />
          </div>
          <h1 className="mt-5 text-[19px] font-semibold tracking-tight">WhatsApp 正在另一个标签页中连接</h1>
          <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
            同一个账号不能在多个标签页同时保持连接，否则会被服务器互相踢下线。当前页面处于待机状态；关闭另一个标签页后这里会自动接管，也可以点击下方按钮立即切换。
          </p>
          <button
            type="button"
            onClick={() => takeOverTab()}
            className="mt-6 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-6 py-2.5 text-[14px] font-medium text-white shadow-sm hover:brightness-110"
          >
            <RefreshCw size={15} /> 在此标签页连接
          </button>
        </div>
      </div>
    )
  }

  const inChats = view === 'chats' && !!activeAccountId
  const showChatOnMobile = inChats && !!activeChatJid

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-[var(--bg-app)]">
      <Section id="rail">
        <AccountRail />
      </Section>

      {/* list column: chats list or accounts list */}
      <div
        className={cn(
          'h-full min-h-0 shrink-0 flex-col border-r border-[var(--border-color)] bg-[var(--bg-panel)] md:flex md:w-[380px] lg:w-[400px]',
          showChatOnMobile ? 'hidden md:flex' : 'flex w-full md:w-[380px] lg:w-[400px]',
        )}
      >
        <Section id="list">{inChats ? <ChatListColumn /> : <AccountsListColumn />}</Section>
      </div>

      {/* main area */}
      <main className={cn('relative min-h-0 min-w-0 flex-1', showChatOnMobile ? 'flex' : 'hidden md:flex')}>
        <Section id="main">
          {inChats ? (
            activeChatJid ? (
              <ChatView />
            ) : (
              <EmptyChatPlaceholder />
            )
          ) : (
            <AccountsMain />
          )}
        </Section>
      </main>

      <Section id="info">
        <InfoPanel />
      </Section>

      <Section id="overlays">
        {modal?.type === 'newChat' && <NewChatModal />}
        {modal?.type === 'newGroup' && <NewGroupModal />}
        {modal?.type === 'joinGroup' && <JoinGroupModal />}
        {modal?.type === 'settings' && <SettingsModal />}
        {modal?.type === 'statusComposer' && <StatusComposer initialFile={modal.file} />}
        {modal?.type === 'addAccount' && <AddAccountModal accountId={modal.accountId} />}
        {modal?.type === 'importAccount' && <ImportAccountModal />}
        {modal?.type === 'profileEdit' && <ProfileEditModal accountId={modal.accountId} />}
        {modal?.type === 'batchContacts' && <BatchContactsModal />}
        {modal?.type === 'broadcast' && <BroadcastModal />}
        {modal?.type === 'stats' && <StatsModal />}
        {modal?.type === 'readList' && <ReadListModal chatJid={modal.chatJid} msgId={modal.msgId} />}

        <GuidedTour />
        <IncomingCallBanner />

        <ForwardModal />
        <MediaViewer />
        <AvatarViewer />
        <StatusViewer />
        <Toasts />
      </Section>
    </div>
  )
}

/** React Profiler wrapper so a slow commit can be attributed to a screen section (hang diagnostics). */
function Section({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <Profiler id={id} onRender={(id: string, phase, actual, base) => recordRender(id, phase, actual, base)}>
      {children}
    </Profiler>
  )
}

function EmptyChatPlaceholder() {
  return (
    <div className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden bg-[var(--bg-panel)] text-center">
      <div className="pointer-events-none absolute inset-0 opacity-70" style={{ backgroundImage: 'var(--chat-pattern)', backgroundSize: '260px 260px' }} />
      <div className="relative flex flex-col items-center px-8">
        <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-[var(--bg-header)] text-[var(--accent-2)]">
          <MessageSquare size={38} />
        </div>
        <h2 className="mt-5 text-[22px] font-semibold tracking-tight">选择一个会话开始聊天</h2>
        <p className="mt-2 max-w-sm text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
          从左侧「最近消息」中选择一个会话，或点击右上角「+」发起新聊天。切换账号可使用最左侧的「账号」入口。
        </p>
        <div className="mt-6 flex max-w-md items-start gap-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
          <Lock size={13} className="mt-0.5 shrink-0" />
          <span>消息经过端到端加密，数据仅保存在本机浏览器；请勿清理浏览器缓存，否则账号数据会丢失</span>
        </div>
      </div>
    </div>
  )
}
