import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cn } from './common'

export interface MenuItem {
  label?: string
  icon?: React.ReactNode
  onClick?: () => void
  danger?: boolean
  disabled?: boolean
  divider?: boolean
  header?: boolean
  custom?: React.ReactNode
}

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    let left = x
    let top = y
    if (left + rect.width > vw - 8) left = Math.max(8, x - rect.width)
    if (top + rect.height > vh - 8) top = Math.max(8, vh - rect.height - 8)
    setPos({ left, top })
  }, [x, y])

  useEffect(() => {
    const close = () => onClose()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('touchstart', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('touchstart', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      className="fixed z-[80] min-w-[190px] max-w-[280px] overflow-hidden rounded-lg border border-[var(--border-color)] bg-[var(--bg-dropdown)] py-1.5 shadow-2xl"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {items.map((item, i) => {
        if (item.divider) return <div key={i} className="my-1.5 h-px bg-[var(--border-color)]" />
        if (item.header) return <div key={i} className="px-3 py-1.5 text-xs text-[var(--text-muted)]">{item.label}</div>
        if (item.custom) return <div key={i}>{item.custom}</div>
        return (
          <button
            key={i}
            type="button"
            disabled={item.disabled}
            onClick={() => {
              onClose()
              item.onClick?.()
            }}
            className={cn(
              'flex w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40',
              item.danger ? 'text-[var(--danger)]' : 'text-[var(--text-primary)]',
            )}
          >
            {item.icon && <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--icon)]">{item.icon}</span>}
            <span className="truncate">{item.label}</span>
          </button>
        )
      })}
    </div>
  )
}
