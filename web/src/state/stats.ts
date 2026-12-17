// Daily growth-statistics aggregation (来访 / 圈粉) by day, week and month.
export interface GrowthDayStat {
  inbound: number
  outbound: number
}

export type GrowthStatsMap = Record<string, GrowthDayStat>
export type StatsUnit = 'day' | 'week' | 'month'

export interface GrowthStatRecord {
  key: string
  label: string
  sublabel?: string
  inbound: number
  outbound: number
  isCurrent?: boolean
}

export interface GrowthStatsView {
  unit: StatsUnit
  currentLabel: string
  current: { inbound: number; outbound: number; total: number }
  allTime: { inbound: number; outbound: number; total: number }
  records: GrowthStatRecord[]
  maxValue: number
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function statDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function parseStatDate(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
}

function startOfWeek(d: Date): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const day = x.getDay()
  const diff = day === 0 ? -6 : 1 - day // Monday as week start
  x.setDate(x.getDate() + diff)
  return x
}

function weekKey(d: Date): string {
  return statDateKey(startOfWeek(d))
}

function monthKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`
}

function num(v: any): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function dayLabel(dateKey: string): string {
  const d = parseStatDate(dateKey)
  if (!d) return dateKey
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]}`
}

function weekLabel(startKey: string): { label: string; sublabel: string } {
  const start = parseStatDate(startKey)
  if (!start) return { label: startKey, sublabel: '' }
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)
  const thisYear = start.getFullYear() === new Date().getFullYear()
  return {
    label: `${start.getFullYear()}-${pad2(start.getMonth() + 1)}-${pad2(start.getDate())} ~ ${pad2(end.getMonth() + 1)}-${pad2(end.getDate())}`,
    sublabel: `${thisYear ? '' : `${start.getFullYear()}年`}${start.getMonth() + 1}月${start.getDate()}日 - ${end.getMonth() + 1}月${end.getDate()}日`,
  }
}

function monthLabel(key: string): string {
  const [y, m] = key.split('-')
  return `${y}年${Number(m)}月`
}

export function buildGrowthStatsView(stats: GrowthStatsMap | undefined, unit: StatsUnit): GrowthStatsView {
  const map: GrowthStatsMap = stats && typeof stats === 'object' ? stats : {}
  const now = new Date()
  const todayKey = statDateKey(now)
  const currentKey = unit === 'day' ? todayKey : unit === 'week' ? weekKey(now) : monthKey(now)
  const currentLabel = unit === 'day' ? '今日' : unit === 'week' ? '本周' : '本月'

  let allIn = 0
  let allOut = 0
  const buckets = new Map<string, { inbound: number; outbound: number }>()
  for (const [dateKey, raw] of Object.entries(map)) {
    const d = parseStatDate(dateKey)
    if (!d || !raw) continue
    const inCount = num(raw.inbound)
    const outCount = num(raw.outbound)
    allIn += inCount
    allOut += outCount
    const key = unit === 'day' ? dateKey : unit === 'week' ? weekKey(d) : monthKey(d)
    const cur = buckets.get(key) || { inbound: 0, outbound: 0 }
    cur.inbound += inCount
    cur.outbound += outCount
    buckets.set(key, cur)
  }
  if (!buckets.has(currentKey)) buckets.set(currentKey, { inbound: 0, outbound: 0 })

  const sortedKeys = [...buckets.keys()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
  const limit = unit === 'day' ? 31 : 12
  const records: GrowthStatRecord[] = sortedKeys.slice(0, limit).map((key) => {
    const val = buckets.get(key) || { inbound: 0, outbound: 0 }
    if (unit === 'day') {
      const isToday = key === todayKey
      return {
        key,
        label: isToday ? `今天（${dayLabel(key)}）` : dayLabel(key),
        inbound: val.inbound,
        outbound: val.outbound,
        isCurrent: isToday,
      }
    }
    if (unit === 'week') {
      const labels = weekLabel(key)
      const isCurrent = key === currentKey
      return {
        key,
        label: isCurrent ? `本周（${labels.label}）` : labels.label,
        sublabel: labels.sublabel,
        inbound: val.inbound,
        outbound: val.outbound,
        isCurrent,
      }
    }
    const isCurrent = key === currentKey
    return {
      key,
      label: isCurrent ? `本月（${monthLabel(key)}）` : monthLabel(key),
      inbound: val.inbound,
      outbound: val.outbound,
      isCurrent,
    }
  })

  const currentBucket = buckets.get(currentKey) || { inbound: 0, outbound: 0 }
  const maxValue = records.reduce((m, r) => Math.max(m, r.inbound, r.outbound), 0)

  return {
    unit,
    currentLabel,
    current: {
      inbound: currentBucket.inbound,
      outbound: currentBucket.outbound,
      total: currentBucket.inbound + currentBucket.outbound,
    },
    allTime: { inbound: allIn, outbound: allOut, total: allIn + allOut },
    records,
    maxValue,
  }
}
