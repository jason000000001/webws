import type { AccountView } from '../protocol/accounts'

export type AccountStatusTone = 'ok' | 'warn' | 'info' | 'muted' | 'error'

type AccountProblem = 'banned' | 'risk' | 'auth' | 'version' | 'replaced' | 'init' | 'offline'

function classifyProblem(a: AccountView): AccountProblem {
  const code = a.closeInfo?.code
  const text = `${a.error || ''} ${a.closeInfo?.reason || ''}`
  if (code === 403 || /封号|封禁|禁止访问|(?:\D|^)403(?:\D|$)/.test(text)) return 'banned'
  if (
    code === 402 ||
    code === 429 ||
    code === 463 ||
    /风控|限流|官方限制|限制登录|rate.?over|reachout/i.test(text)
  ) {
    return 'risk'
  }
  if (code === 405 || /版本过低|version/i.test(text)) return 'version'
  if (code === 401 || /登录已失效|未授权|Unauthorized/i.test(text)) return 'auth'
  if (code === 440 || /替换|顶号/.test(text)) return 'replaced'
  if (/初始化失败|加载失败|认证存储/.test(text)) return 'init'
  return 'offline'
}

export function accountStatusInfo(a: AccountView): { label: string; tone: AccountStatusTone; dot: string } {
  if (a.loggedOut || a.status === 'logged_out') {
    return { label: '已退出登录', tone: 'muted', dot: 'bg-[var(--text-muted)]' }
  }
  switch (a.status) {
    case 'connected':
      return { label: a.syncing ? '已连接 · 同步中' : '已连接', tone: 'ok', dot: 'bg-[#10b981]' }
    case 'connecting': {
      if (!a.closeInfo) return { label: '正在连接…', tone: 'warn', dot: 'bg-amber-400 animate-pulse' }
      let label = '已掉线 · 重连中…'
      const p = classifyProblem(a)
      if (p === 'risk') label = '风控限制 · 重连中…'
      else if (p === 'replaced') label = '被顶号 · 重连中…'
      else if (p === 'auth') label = '登录失效 · 重连中…'
      else if (p === 'version') label = '版本过低 · 重连中…'
      return { label, tone: p === 'risk' ? 'error' : 'warn', dot: p === 'risk' ? 'bg-red-500' : 'bg-amber-400 animate-pulse' }
    }
    case 'qr':
      return { label: '等待扫码', tone: 'info', dot: 'bg-sky-400 animate-pulse' }
    case 'pairing':
      return { label: '等待输入配对码', tone: 'info', dot: 'bg-sky-400 animate-pulse' }
    case 'loading':
      return { label: '正在启动…', tone: 'warn', dot: 'bg-amber-400 animate-pulse' }
    case 'error': {
      const p = classifyProblem(a)
      if (p === 'banned') return { label: '已封号', tone: 'error', dot: 'bg-red-500' }
      if (p === 'risk') return { label: '风控限制', tone: 'error', dot: 'bg-red-500' }
      if (p === 'version') return { label: '版本过低', tone: 'error', dot: 'bg-red-500' }
      if (p === 'auth') return { label: '登录失效', tone: 'error', dot: 'bg-red-500' }
      if (p === 'replaced') return { label: '被顶号', tone: 'error', dot: 'bg-red-500' }
      if (p === 'init') return { label: '启动失败', tone: 'error', dot: 'bg-red-500' }
      return { label: '已掉线', tone: 'error', dot: 'bg-red-500' }
    }
    default:
      return { label: '未连接', tone: 'muted', dot: 'bg-[var(--text-muted)]' }
  }
}

export const toneText: Record<string, string> = {
  ok: 'text-[#10b981]',
  warn: 'text-amber-500',
  info: 'text-sky-500',
  muted: 'text-[var(--text-secondary)]',
  error: 'text-[var(--danger)]',
}

export type AccountCategory = 'online' | 'connecting' | 'offline' | 'banned'

/** Coarse status bucket used by the account summary counters in the left rail. */
export function accountCategory(a: AccountView): AccountCategory {
  const info = accountStatusInfo(a)
  if (a.closeInfo?.code === 403 || info.label === '已封号') return 'banned'
  if (a.status === 'connected') return 'online'
  if (a.status === 'connecting' || a.status === 'loading' || a.status === 'qr' || a.status === 'pairing') return 'connecting'
  return 'offline'
}
