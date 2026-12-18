import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Info, Sparkles, X } from 'lucide-react'
import { accounts } from '../protocol/accounts'
import { useUi } from '../state/store'
import { isTourDone, markTourDone, TOUR_START_EVENT } from '../state/tour'
import { cn } from './common'

interface TourStep {
  id: string
  title: string
  body: string
  bullets?: string[]
  /** CSS selector of the element to spotlight. */
  target?: string
  /** Prepare the UI (switch view/select account) before the step is shown. */
  prepare?: () => Promise<void> | void
  final?: boolean
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

const ensureAccountsView = async () => {
  const st = useUi.getState()
  if (st.view !== 'accounts') {
    try {
      st.backToAccounts()
    } catch {
      // ignore
    }
    await sleep(120)
  }
  const cur = useUi.getState()
  const list = cur.accounts || []
  if (list.length) {
    const selected = list.find((a) => a.id === cur.selectedAccountId) || list[0]
    if (selected) cur.selectAccount(selected.id)
  }
  await sleep(200)
}

const ensureChatsView = async () => {
  const st = useUi.getState()
  if (st.view === 'chats' && st.activeAccountId) return
  const list = accounts.listViews()
  const pick =
    list.find((a) => a.status === 'connected' && accounts.getClient(a.id)) ||
    list.find((a) => !a.loggedOut && a.status !== 'logged_out' && accounts.getClient(a.id))
  if (!pick) return
  try {
    await st.openAccountChats(pick.id)
  } catch {
    // ignore
  }
  await sleep(350)
}

const TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    title: '欢迎使用 WebWS 多账号工作台',
    body: '这是一个纯浏览器运行的 WhatsApp 网页客户端：无需后端，直接在浏览器内通过 WhatsApp 官方多设备协议连接。',
    bullets: [
      '每个账号拥有独立的加密密钥、聊天、联系人与媒体存储',
      '下面用几分钟带你了解添加账号、切换/删除账号、菜单与常用功能',
      '随时可以点击右上角跳过，之后可在 设置 → 新手引导 中重新查看',
    ],
  },
  {
    id: 'add-account',
    target: '[data-tour="add-account"]',
    title: '第一步：添加 WhatsApp 账号',
    body: '点击左侧或账号页的「添加账号」按钮，开始关联一个新的账号（设备）。',
    bullets: [
      '使用手机 WhatsApp 扫描二维码，或在弹窗中选择手机号配对码',
      '配对成功后会出现在左侧账号列表，并开始同步聊天与联系人',
      '可以同时添加多个账号，互不影响、同时保持在线',
    ],
  },
  {
    id: 'account-list',
    target: '[data-tour="account-list"]',
    prepare: ensureAccountsView,
    title: '第二步：切换账号',
    body: '左侧账号栏会显示已添加账号的头像、昵称（备注）以及在线状态。',
    bullets: [
      '点击任意已登录账号，即可切换到该账号的聊天工作区',
      '未登录/已退出账号会标记状态，点击可重新扫码登录',
      '鼠标悬停账号卡片可查看完整资料，并修改资料/进入聊天/重新扫码',
    ],
  },
  {
    id: 'account-remark',
    target: '[data-tour="account-remark"]',
    prepare: ensureAccountsView,
    title: '账号昵称、备注与资料',
    body: '在账号详情中可以直接查看昵称并编辑本地备注；设置备注后会显示为「昵称（备注）」，方便区分不同设备或客服坐席。',
    bullets: [
      '点击「编辑」或「编辑备注」即可修改备注，仅保存在本地浏览器',
      '悬停左侧账号卡片可打开「修改资料」，修改昵称、头像、个性签名',
      '账号菜单中还支持导出账号为 txt 文件，用于备份或导入到其他浏览器',
    ],
  },
  {
    id: 'account-delete',
    target: '[data-tour="account-delete"]',
    prepare: ensureAccountsView,
    title: '第三步：删除账号',
    body: '在账号详情底部点击「删除账号」，会解除设备关联并删除该账号在本浏览器中的全部本地数据。',
    bullets: [
      '删除前会再次弹窗确认，删除后本地聊天记录、联系人、媒体不可恢复',
      '如果只是临时停用，可选择「退出登录」保留账号记录以便重新扫码',
      '删除前建议先使用「导出账号」备份登录凭据与联系人',
    ],
  },
  {
    id: 'menu',
    target: '[data-tour="chat-menu"]',
    prepare: ensureChatsView,
    title: '第四步：使用菜单功能',
    body: '聊天列表右上角「⋮」菜单集中了主要功能入口：',
    bullets: [
      '新建聊天、新建群组、加入群组、新建自定义分组',
      '批量管理会话（批量已读、静音、拉黑、归档、分组、删除）',
      '统计面板、批量添加联系人、批量群发',
      '设置（资料/主题/提示音/桌面通知/翻译/新手引导）与退出当前账号',
    ],
  },
  {
    id: 'filters',
    target: '[data-tour="filters"]',
    prepare: ensureChatsView,
    title: '会话筛选、分组与批量操作',
    body: '会话列表顶部支持按「全部 / 未读 / 群组 / 联系人 / 陌生人」快速筛选；每个筛选项旁有 ? 说明。',
    bullets: [
      '右键任意会话可：编辑备注、置顶、静音、归档、拉黑、移入/移出分组、新建分组',
      '点击右上角勾选图标进入批量管理，对多个会话执行批量已读、静音、拉黑、删除等操作',
      '自定义分组可折叠/展开，右键分组标题可重命名或删除分组',
    ],
  },
  {
    id: 'stats',
    target: '[data-tour="stats-btn"]',
    prepare: ensureChatsView,
    title: '统计面板',
    body: '点击图表图标打开独立统计面板，按日/周/月查看新增来访与圈粉统计（仅统计非群聊），数据按账号独立保存。',
  },
  {
    id: 'finish',
    final: true,
    title: '引导完成 🎉',
    body: '你已经了解了如何添加账号、切换账号、编辑备注、删除账号，以及菜单、筛选、批量管理和统计面板等功能。',
    bullets: [
      '点击下方按钮确认已学会，下次打开页面将不再自动弹出引导',
      '之后可在 设置 → 新手引导 中随时重新查看本教程',
    ],
  },
]

interface Rect {
  left: number
  top: number
  width: number
  height: number
}

function findVisibleTarget(selector: string): HTMLElement | null {
  try {
    const list = Array.from(document.querySelectorAll(selector)) as HTMLElement[]
    for (const el of list) {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) {
        const cs = getComputedStyle(el)
        if (cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0') return el
      }
    }
  } catch {
    // ignore
  }
  return null
}

function rectOf(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect()
  const pad = 6
  return {
    left: Math.max(4, r.left - pad),
    top: Math.max(4, r.top - pad),
    width: Math.min(window.innerWidth - 8, r.width + pad * 2),
    height: Math.min(window.innerHeight - 8, r.height + pad * 2),
  }
}

export function GuidedTour() {
  const [active, setActive] = useState(false)
  const [stepIdx, setStepIdx] = useState(0)
  const [rect, setRect] = useState<Rect | null>(null)
  const [ready, setReady] = useState(false)
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 720,
  }))
  const cardRef = useRef<HTMLDivElement>(null)
  const [cardH, setCardH] = useState(260)
  const step = TOUR_STEPS[Math.min(stepIdx, TOUR_STEPS.length - 1)]

  const finish = useCallback(() => {
    markTourDone()
    setActive(false)
    setRect(null)
    setReady(false)
  }, [])

  // Auto-start once on page load for first-time users.
  useEffect(() => {
    if (isTourDone()) return
    const t = setTimeout(() => {
      if (!isTourDone()) setActive(true)
    }, 650)
    return () => clearTimeout(t)
  }, [])

  // Manual restart from Settings.
  useEffect(() => {
    const onStart = () => {
      setStepIdx(0)
      setRect(null)
      setActive(true)
    }
    window.addEventListener(TOUR_START_EVENT, onStart)
    return () => window.removeEventListener(TOUR_START_EVENT, onStart)
  }, [])

  // Escape skips the tour.
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, finish])

  // Resolve/prepare the highlighted target for the current step.
  useEffect(() => {
    if (!active) return
    let cancelled = false
    setReady(false)
    setRect(null)
    const run = async () => {
      try {
        await step.prepare?.()
      } catch {
        // ignore prepare failures
      }
      if (cancelled) return
      if (!step.target) {
        setReady(true)
        return
      }
      for (let i = 0; i < 16; i++) {
        if (cancelled) return
        const el = findVisibleTarget(step.target)
        if (el) {
          setRect(rectOf(el))
          setReady(true)
          return
        }
        await sleep(100)
      }
      if (!cancelled) setReady(true)
    }
    void run()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, stepIdx])

  // Keep spotlight aligned on resize/scroll.
  useEffect(() => {
    if (!active) return
    const update = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight })
      if (step.target) {
        const el = findVisibleTarget(step.target)
        if (el) setRect(rectOf(el))
      }
    }
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [active, step.target])

  // Measure card height for accurate positioning.
  useEffect(() => {
    if (!active || !ready) return
    const el = cardRef.current
    if (el) setCardH(el.getBoundingClientRect().height || 260)
  }, [active, ready, stepIdx, viewport])

  const cardPos = useMemo(() => {
    const vw = viewport.w
    const vh = viewport.h
    const cardW = Math.min(370, vw - 24)
    const margin = 12
    const h = Math.min(cardH || 260, vh - margin * 2)
    if (!rect) {
      return {
        width: cardW,
        left: Math.max(margin, (vw - cardW) / 2),
        top: Math.max(margin, (vh - h) / 2),
      }
    }
    let left: number
    let top: number
    const rightSpace = vw - (rect.left + rect.width) - margin * 2
    if (rect.height > 210 && rightSpace >= cardW) {
      left = rect.left + rect.width + margin * 2
      top = Math.min(Math.max(rect.top + 12, margin), Math.max(margin, vh - h - margin))
    } else {
      left = Math.min(Math.max(rect.left + rect.width / 2 - cardW / 2, margin), Math.max(margin, vw - cardW - margin))
      const below = rect.top + rect.height + 14
      const above = rect.top - 14 - h
      if (below + h <= vh - margin) top = below
      else if (above >= margin) top = above
      else top = Math.min(Math.max(vh - h - margin, margin), vh - h - margin)
    }
    return { width: cardW, left, top }
  }, [rect, viewport, cardH])

  if (!active) return null
  const isFinal = !!step.final
  const stepLabelIdx = stepIdx + 1
  const total = TOUR_STEPS.length

  return (
    <div className="pointer-events-none fixed inset-0 z-[150]" aria-live="polite">
      {/* dim backdrop with spotlight cutout */}
      {rect ? (
        <svg className="pointer-events-none fixed inset-0 h-full w-full" width={viewport.w} height={viewport.h}>
          <defs>
            <mask id="webws-tour-mask">
              <rect x="0" y="0" width={viewport.w} height={viewport.h} fill="white" />
              <rect x={rect.left} y={rect.top} width={rect.width} height={rect.height} rx="14" fill="black" />
            </mask>
          </defs>
          <rect x="0" y="0" width={viewport.w} height={viewport.h} fill="rgba(0,0,0,0.66)" mask="url(#webws-tour-mask)" />
        </svg>
      ) : (
        <div className="pointer-events-none fixed inset-0 bg-black/65" />
      )}
      {/* block clicks on underlying page */}
      <div className="pointer-events-auto fixed inset-0" />

      {/* spotlight ring */}
      {rect && (
        <>
          <div
            className="pointer-events-none fixed z-[151] rounded-[14px] border-2 border-[var(--accent-2)] shadow-[0_0_0_4px_rgba(0,168,132,0.25)] transition-all duration-150"
            style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
          />
          {!ready && <div className="pointer-events-none fixed inset-0 z-[151] animate-pulse bg-black/20" />}
        </>
      )}

      {
        <div
          ref={cardRef}
          role="dialog"
          aria-modal="true"
          aria-label="新手引导"
          className="pointer-events-auto fixed z-[155] overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-modal)] p-4 text-[var(--text-primary)] shadow-2xl transition-all"
          style={{ left: cardPos.left, top: cardPos.top, width: cardPos.width, maxHeight: viewport.h - 24 }}
        >
          <div className="mb-2 flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-2)]">
                {isFinal ? <Sparkles size={16} /> : <Info size={16} />}
              </span>
              <div className="min-w-0">
                <div className="text-[15px] font-semibold leading-snug">{step.title}</div>
                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  新手引导 · 第 {stepLabelIdx} / {total} 步
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={finish}
              title="跳过引导（之后可在 设置 → 新手引导 重新查看）"
              aria-label="跳过引导"
              className="shrink-0 rounded-full p-1 text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X size={17} />
            </button>
          </div>

          {/* progress dots */}
          <div className="mb-3 flex items-center gap-1.5">
            {TOUR_STEPS.map((_, i) => (
              <span
                key={i}
                className={cn(
                  'h-1.5 rounded-full transition-all',
                  i === stepIdx ? 'w-5 bg-[var(--accent)]' : i < stepIdx ? 'w-2 bg-[var(--accent)]/50' : 'w-2 bg-[var(--border-strong)]',
                )}
              />
            ))}
          </div>

          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text-primary)]">{step.body}</p>

          {step.bullets && step.bullets.length > 0 && (
            <ul className="mt-2.5 space-y-1.5 rounded-xl bg-[var(--bg-input)]/45 p-2.5">
              {step.bullets.map((b, i) => (
                <li key={i} className="flex items-start gap-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  <span className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-2)]" />
                  <span>{b}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-4 flex items-center justify-between gap-2">
            {stepIdx > 0 ? (
              <button
                type="button"
                disabled={!ready}
                onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                className="inline-flex h-9 items-center gap-1 rounded-lg border border-[var(--border-strong)] px-3 text-[12.5px] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                <ChevronLeft size={15} /> 上一步
              </button>
            ) : (
              <span />
            )}

            {isFinal ? (
              <button
                type="button"
                disabled={!ready}
                onClick={finish}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 text-[12.5px] font-medium text-white shadow-sm transition hover:brightness-110 disabled:opacity-60"
              >
                <Check size={15} /> 我已学会，下次不再弹出
              </button>
            ) : (
              <button
                type="button"
                disabled={!ready}
                onClick={() => setStepIdx((i) => Math.min(TOUR_STEPS.length - 1, i + 1))}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 text-[12.5px] font-medium text-white shadow-sm transition hover:brightness-110 disabled:opacity-60"
              >
                下一步 <ChevronRight size={15} />
              </button>
            )}
          </div>

          {isFinal && (
            <div className="mt-2 text-center text-[11px] text-[var(--text-muted)]">
              之后可在「设置 → 新手引导」中随时重新查看
            </div>
          )}
        </div>
      }
    </div>
  )
}
