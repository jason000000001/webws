import React, { useMemo, useState } from 'react'
import { BarChart3, UserPlus, Users } from 'lucide-react'
import { useUi } from '../../state/store'
import { buildGrowthStatsView, type StatsUnit } from '../../state/stats'
import { Modal, cn } from '../common'

const UNIT_TABS: Array<{ key: StatsUnit; label: string; help: string }> = [
  { key: 'day', label: '日', help: '按天查看最近 31 天的来访/圈粉统计' },
  { key: 'week', label: '周', help: '按周（周一至周日）汇总最近 12 周统计' },
  { key: 'month', label: '月', help: '按月汇总最近 12 个月统计' },
]

export function StatsModal() {
  const stats = useUi((s) => s.growthStats)
  const me = useUi((s) => s.me)
  const [unit, setUnit] = useState<StatsUnit>('day')
  const view = useMemo(() => buildGrowthStatsView(stats, unit), [stats, unit])

  const pct = (v: number) => (view.maxValue > 0 && v > 0 ? Math.max(2, Math.round((v / view.maxValue) * 100)) : 0)

  return (
    <Modal title="统计面板" onClose={() => useUi.getState().setModal(null)} width="max-w-2xl">
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[13px] font-medium">来访 / 圈粉统计</div>
            <div className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
              {me?.name ? `当前账号：${me.name}` : me?.phone ? `当前账号：+${me.phone}` : '当前账号'}
              <span className="ml-2 text-[var(--text-muted)]">仅统计非群会话，按当前账号独立保存在本机</span>
            </div>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-input)] p-1">
            {UNIT_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                title={t.help}
                onClick={() => setUnit(t.key)}
                className={cn(
                  'rounded-md px-3.5 py-1.5 text-[12.5px] font-medium transition-colors',
                  unit === t.key
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* current period summary */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-panel)] p-3">
            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
              <Users size={14} className="text-sky-400" /> {view.currentLabel}来访
            </div>
            <div className="mt-1.5 text-[26px] font-semibold leading-none tabular-nums text-sky-400">{view.current.inbound}</div>
          </div>
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-panel)] p-3">
            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
              <UserPlus size={14} className="text-emerald-400" /> {view.currentLabel}圈粉
            </div>
            <div className="mt-1.5 text-[26px] font-semibold leading-none tabular-nums text-emerald-400">{view.current.outbound}</div>
          </div>
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-panel)] p-3">
            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
              <BarChart3 size={14} className="text-[var(--accent-2)]" /> {view.currentLabel}合计
            </div>
            <div className="mt-1.5 text-[26px] font-semibold leading-none tabular-nums">{view.current.total}</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/40 px-3.5 py-2.5 text-[12px] text-[var(--text-secondary)]">
          <span>
            累计来访 <b className="text-sky-400">{view.allTime.inbound}</b>
            <span className="mx-2 opacity-50">·</span>
            累计圈粉 <b className="text-emerald-400">{view.allTime.outbound}</b>
            <span className="mx-2 opacity-50">·</span>
            累计合计 <b className="text-[var(--text-primary)]">{view.allTime.total}</b>
          </span>
          <span className="flex items-center gap-3 text-[11.5px]">
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-sky-500" /> 来访</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-emerald-500" /> 圈粉</span>
          </span>
        </div>

        {/* breakdown */}
        <div className="overflow-hidden rounded-xl border border-[var(--border-color)]">
          <div className="flex items-center justify-between border-b border-[var(--border-color)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-[12px] text-[var(--text-secondary)]">
            <span>{unit === 'day' ? '最近按日统计' : unit === 'week' ? '最近按周统计' : '最近按月统计'}</span>
            <span>来访 / 圈粉</span>
          </div>
          <div className="scroll-thin max-h-[360px] overflow-y-auto">
            {view.records.length === 0 ? (
              <div className="px-4 py-10 text-center text-[12.5px] text-[var(--text-secondary)]">暂无统计数据</div>
            ) : (
              <ul className="divide-y divide-[var(--border-color)]">
                {view.records.map((r) => (
                  <li
                    key={r.key}
                    className={cn('px-3.5 py-2.5', r.isCurrent && 'bg-[var(--accent-soft)]/60')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">{r.label}</div>
                        {r.sublabel && <div className="truncate text-[11px] text-[var(--text-muted)]">{r.sublabel}</div>}
                      </div>
                      <div className="flex shrink-0 items-center gap-3 text-[12px] tabular-nums">
                        <span className="text-sky-400">来访 {r.inbound}</span>
                        <span className="text-emerald-400">圈粉 {r.outbound}</span>
                      </div>
                    </div>
                    <div className="mt-1.5 space-y-1">
                      <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-input)]">
                        <div className="h-full rounded-full bg-sky-500 transition-all" style={{ width: `${pct(r.inbound)}%` }} />
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-input)]">
                        <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct(r.outbound)}%` }} />
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="space-y-1 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
          <div>• 来访：被动新增一个此前不存在的联系人/会话（非群聊），首次收到对方消息时 +1</div>
          <div>• 圈粉：主动新增一个此前不存在的联系人/会话（非群聊，如新建聊天、批量添加联系人、向新会话发送消息）时 +1</div>
          <div>• 重复消息、群聊、状态、频道不计入；切换账号后显示该账号自己的统计</div>
        </div>
      </div>
    </Modal>
  )
}
