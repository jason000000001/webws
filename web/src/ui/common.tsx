import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Users, User } from 'lucide-react'
import { useUi } from '../state/store'
import { formatPhone } from '../protocol/normalize'

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export function hashHue(seed: string): number {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  return h % 360
}

export function nameColor(seed: string): string {
  const hue = hashHue(seed)
  return `hsl(${hue} 55% 62%)`
}

export function initials(name?: string): string {
  const n = (name || '').trim()
  if (!n) return '?'
  if (/^\+?\d[\d\s-]*$/.test(n)) {
    const d = n.replace(/\D/g, '')
    return d.slice(-2) || '?'
  }
  const parts = n.split(/\s+/).filter(Boolean)
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

export function formatChatTime(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const t = d.getTime()
  if (t >= startToday) {
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  const startYesterday = startToday - 86400 * 1000
  if (t >= startYesterday) return '昨天'
  if (now.getTime() - t < 6 * 86400 * 1000) {
    return '星期' + ['日', '一', '二', '三', '四', '五', '六'][d.getDay()]
  }
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

export function formatMsgTime(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function formatDayLabel(ts: number): string {
  const d = new Date(ts * 1000)
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const t = d.getTime()
  if (t >= startToday) return '今天'
  if (t >= startToday - 86400 * 1000) return '昨天'
  if (now.getTime() - t < 6 * 86400 * 1000) return '星期' + ['日', '一', '二', '三', '四', '五', '六'][d.getDay()]
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

export function formatFullTime(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${formatMsgTime(ts)}`
}

export function formatLastSeen(ts?: number): string {
  if (!ts) return '最后上线时间未知'
  const d = new Date(ts * 1000)
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const t = d.getTime()
  const tm = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (t >= startToday) return `最后上线于今天 ${tm}`
  if (t >= startToday - 86400 * 1000) return `最后上线于昨天 ${tm}`
  return `最后上线于 ${formatDayLabel(ts)} ${tm}`
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds || 0))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${r.toString().padStart(2, '0')}`
}

export function sameDay(a: number, b: number): boolean {
  const da = new Date(a * 1000)
  const db = new Date(b * 1000)
  return da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate()
}

export function isPhoneNumberLike(s: string): boolean {
  const t = s.trim()
  return /^\+?[\d\s\-()]{6,}$/.test(t) && t.replace(/\D/g, '').length >= 6
}

export function cleanPhone(s: string): string {
  return s.replace(/\D/g, '')
}

// ---------------------------------------------------------------------------
// Avatar
// ---------------------------------------------------------------------------

interface AvatarProps {
  jid?: string
  name?: string
  url?: string | null
  size?: number
  className?: string
  group?: boolean
  onClick?: () => void
  /** Tooltip / accessible label for the clickable avatar button. */
  title?: string
  ring?: 'unseen' | 'seen' | null
  muted?: boolean
}

export function Avatar({ jid, name, url, size = 40, className, group, onClick, title, ring, muted }: AvatarProps) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [url])
  const seed = jid || name || 'x'
  const hue = hashHue(seed)
  const bg = `linear-gradient(135deg, hsl(${hue} 42% 42%), hsl(${(hue + 40) % 360} 48% 30%))`
  const showImg = !!url && !failed
  const inner = (
    <div
      className={cn('relative flex shrink-0 items-center justify-center overflow-hidden rounded-full text-white select-none', className)}
      style={{ width: size, height: size, background: showImg ? '#4a5a63' : bg, fontSize: Math.max(10, size * 0.36) }}
    >
      {showImg ? (
        <img
          src={url!}
          alt=""
          className="h-full w-full object-cover"
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : group ? (
        <Users size={Math.round(size * 0.5)} className="opacity-90" />
      ) : (
        <span className="font-semibold tracking-tight">{initials(name)}</span>
      )}
      {muted && (
        <span className="absolute inset-0 bg-black/45" />
      )}
    </div>
  )
  const wrapped = ring ? (
    <div className={cn('inline-flex shrink-0 rounded-full', ring === 'unseen' ? 'status-ring-unseen' : 'status-ring-seen')}>
      <div className="rounded-full bg-[var(--bg-panel)] p-[2px]">{inner}</div>
    </div>
  ) : (
    inner
  )
  if (onClick) {
    return (
      <button type="button" onClick={onClick} title={title} aria-label={title} className="shrink-0 cursor-zoom-in rounded-full focus:outline-none">
        {wrapped}
      </button>
    )
  }
  return wrapped
}

// ---------------------------------------------------------------------------
// Buttons, modal, misc
// ---------------------------------------------------------------------------

export function IconBtn({
  title,
  onClick,
  children,
  className,
  disabled,
  active,
}: {
  title?: string
  onClick?: (e: React.MouseEvent) => void
  children: React.ReactNode
  className?: string
  disabled?: boolean
  active?: boolean
}) {
  const button = (
    <button
      type="button"
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--icon)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40',
        active && 'bg-[var(--bg-active)] text-[var(--text-primary)]',
        className,
      )}
    >
      {children}
    </button>
  )
  return title ? <Tooltip content={title}>{button}</Tooltip> : button
}

/** Copy text to clipboard with a fallback for non-secure HTTP origins where navigator.clipboard is unavailable. */
export async function copyText(text: string): Promise<void> {
  const value = String(text ?? '')
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch {
      // fall through to execCommand fallback
    }
  }
  try {
    window.focus()
  } catch {
    // ignore
  }
  const ta = document.createElement('textarea')
  ta.value = value
  ta.readOnly = true
  ta.style.position = 'fixed'
  ta.style.top = '0'
  ta.style.left = '0'
  ta.style.width = '1px'
  ta.style.height = '1px'
  ta.style.padding = '0'
  ta.style.border = 'none'
  ta.style.opacity = '0.01'
  ta.style.pointerEvents = 'none'
  document.body.appendChild(ta)
  try {
    ta.focus({ preventScroll: true })
    ta.select()
    ta.setSelectionRange(0, value.length)
    const ok = document.execCommand('copy')
    if (!ok) throw new Error('execCommand copy failed')
  } finally {
    document.body.removeChild(ta)
  }
}

export function Spinner({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg className={cn('animate-spin', className)} width={size} height={size} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

export function Modal({
  title,
  onClose,
  children,
  width = 'max-w-lg',
  footer,
  headerExtra,
  bodyScroll = true,
}: {
  title?: string
  onClose: () => void
  children: React.ReactNode
  width?: string
  footer?: React.ReactNode
  headerExtra?: React.ReactNode
  bodyScroll?: boolean
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className={cn('flex max-h-[88vh] w-full flex-col overflow-hidden rounded-2xl bg-[var(--bg-modal)] shadow-2xl', width)}
      >
        {title !== undefined && (
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-color)] px-5 py-4">
            <h2 className="text-lg font-medium">{title}</h2>
            <div className="flex items-center gap-1.5">
              {headerExtra}
              <button
                type="button"
                onClick={onClose}
                className="rounded-full p-1.5 text-[var(--icon)] hover:bg-[var(--bg-hover)]"
                aria-label="关闭"
              >
                <X size={20} />
              </button>
            </div>
          </div>
        )}
        <div className={cn('scroll-thin min-h-0 flex-1', bodyScroll ? 'overflow-y-auto' : 'overflow-hidden')}>{children}</div>
        {footer && <div className="shrink-0 border-t border-[var(--border-color)] px-5 py-3">{footer}</div>}
      </div>
    </div>
  )
}

export function Toasts() {
  const toasts = useUi((s) => s.toasts)
  const dismiss = useUi((s) => s.dismissToast)
  if (!toasts.length) return null
  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-[100] flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((t) => (
        <button
          key={t.id}
          onClick={() => dismiss(t.id)}
          className={cn(
            'pointer-events-auto max-w-md rounded-lg px-4 py-2.5 text-sm shadow-xl',
            t.kind === 'error'
              ? 'bg-[#c0392b] text-white'
              : t.kind === 'success'
                ? 'bg-[#008069] text-white'
                : 'bg-[var(--bg-dropdown)] text-[var(--text-primary)]',
          )}
        >
          {t.text}
        </button>
      ))}
    </div>
  )
}

export function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50',
        checked ? 'bg-[var(--accent)]' : 'bg-[rgba(134,150,160,0.35)]',
      )}
      role="switch"
      aria-checked={checked}
    >
      <span
        className={cn(
          'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform',
          checked ? 'translate-x-[22px]' : 'translate-x-0.5',
        )}
      />
    </button>
  )
}

/**
 * Hover/focus tooltip bubble rendered in a portal so it is never clipped by
 * scrollable panels. Use it instead of the native `title` attribute when a
 * clearer explanation bubble is needed.
 */
export function Tooltip({
  content,
  children,
  side = 'top',
  className,
}: {
  content?: React.ReactNode
  children: React.ReactNode
  side?: 'top' | 'bottom'
  className?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const timerRef = useRef<any>(null)
  const [tip, setTip] = useState<{ left: number; top: number; place: 'top' | 'bottom' } | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!tip) return
    const hide = () => setTip(null)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [tip])

  if (!content) return <>{children}</>

  const show = () => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      const el = ref.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const wantBottom = side === 'bottom'
      const place: 'top' | 'bottom' = wantBottom ? (r.bottom + 90 > window.innerHeight ? 'top' : 'bottom') : r.top > 110 ? 'top' : 'bottom'
      const half = 135
      const left = Math.min(Math.max(r.left + r.width / 2, half), Math.max(half, window.innerWidth - half))
      const top = place === 'top' ? r.top - 9 : r.bottom + 9
      setTip({ left, top, place })
    }, 110)
  }
  const hide = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setTip(null)
  }

  return (
    <span
      ref={ref}
      className={cn('inline-flex', className)}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
    >
      {children}
      {tip &&
        createPortal(
          <div
            role="tooltip"
            className="pointer-events-none fixed z-[140] w-max max-w-[260px] whitespace-normal rounded-lg border border-[var(--border-strong)] bg-[var(--bg-dropdown)] px-2.5 py-1.5 text-[11.5px] leading-snug text-[var(--text-primary)] shadow-2xl"
            style={{
              left: tip.left,
              top: tip.top,
              transform: tip.place === 'top' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
            }}
          >
            {content}
            <span
              className={cn(
                'absolute left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 border-[var(--border-strong)] bg-[var(--bg-dropdown)]',
                tip.place === 'top'
                  ? 'top-full -translate-y-1/2 border-b border-r'
                  : 'bottom-full translate-y-1/2 border-l border-t',
              )}
            />
          </div>,
          document.body,
        )}
    </span>
  )
}

// ---------------------------------------------------------------------------
// Linkified text
// ---------------------------------------------------------------------------

const URL_RE = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi

export function renderRichText(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  const lines = text.split('\n')
  lines.forEach((line, li) => {
    let last = 0
    let m: RegExpExecArray | null
    URL_RE.lastIndex = 0
    while ((m = URL_RE.exec(line))) {
      if (m.index > last) out.push(renderMentions(line.slice(last, m.index), out.length))
      const url = m[0]
      const href = url.startsWith('http') ? url : `https://${url}`
      out.push(
        <a
          key={`u${li}-${m.index}`}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--link)] underline break-all"
          onClick={(e) => e.stopPropagation()}
        >
          {url}
        </a>,
      )
      last = m.index + url.length
    }
    if (last < line.length) out.push(renderMentions(line.slice(last), out.length))
    if (li < lines.length - 1) out.push(<br key={`br${li}`} />)
  })
  return out
}

function renderMentions(segment: string, keyBase: number): React.ReactNode {
  if (!segment) return null
  const parts = segment.split(/(@\d{5,})/g)
  if (parts.length === 1) return segment
  return (
    <React.Fragment key={`m${keyBase}`}>
      {parts.map((p, i) =>
        /^@\d{5,}$/.test(p) ? (
          <span key={i} className="font-medium text-[#53bdeb]">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </React.Fragment>
  )
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export function useInView<T extends HTMLElement>(rootMargin = '200px'): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null)
  const [inView, setInView] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || inView) return
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            setInView(true)
            obs.disconnect()
            break
          }
        }
      },
      { rootMargin },
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [rootMargin, inView])
  return [ref, inView]
}

export function useOutsideClick<T extends HTMLElement>(onOutside: () => void, active = true): React.RefObject<T | null> {
  const ref = useRef<T | null>(null)
  useEffect(() => {
    if (!active) return
    const handler = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOutside()
    }
    document.addEventListener('mousedown', handler, true)
    document.addEventListener('touchstart', handler, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', handler, true)
      document.removeEventListener('touchstart', handler, true)
      document.removeEventListener('keydown', key)
    }
  }, [onOutside, active])
  return ref
}

export function displayPhone(phone?: string, jid?: string): string {
  const p = phone || (jid && jid.endsWith('@s.whatsapp.net') ? jid.split('@')[0] : '')
  return p ? formatPhone(p) : ''
}

export function DefaultAvatarIcon({ size = 28 }: { size?: number }) {
  return <User size={size} />
}
