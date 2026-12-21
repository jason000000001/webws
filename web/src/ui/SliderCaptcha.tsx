import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, RotateCw } from 'lucide-react'
import { cn } from './common'

const W = 360
const H = 92
const DPR = 2
const PIECE = 42
const START_X = 10
const MAX_X = W - PIECE - START_X
const TOLERANCE = 7.5
const HANDLE_W = 44

interface Challenge {
  seed: number
  targetX: number
  pieceY: number
}

type CaptchaStatus = 'idle' | 'success' | 'error'

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeChallenge(): Challenge {
  const seed = Math.floor(Math.random() * 0xffffffff) || 1
  const rnd = mulberry32(seed)
  const minX = START_X + (MAX_X - START_X) * 0.44
  const maxX = START_X + (MAX_X - START_X) * 0.9
  const targetX = Math.round(minX + rnd() * (maxX - minX))
  const maxY = H - PIECE - 8
  const pieceY = Math.round(8 + rnd() * Math.max(0, maxY - 8))
  return { seed, targetX, pieceY }
}

function puzzlePath(ctx: CanvasRenderingContext2D, x: number, y: number, s: number) {
  const b = s * 0.16
  const left = x + b
  const right = x + s - b
  const top = y + b
  const bottom = y + s - b
  const midX = x + s * 0.5
  const midY = y + s * 0.5
  const r = s * 0.15
  ctx.beginPath()
  ctx.moveTo(left, top)
  ctx.lineTo(midX - r, top)
  ctx.arc(midX, top, r, Math.PI, Math.PI * 2, false)
  ctx.lineTo(right, top)
  ctx.lineTo(right, midY - r)
  ctx.arc(right, midY, r, -Math.PI / 2, Math.PI / 2, false)
  ctx.lineTo(right, bottom)
  ctx.lineTo(left, bottom)
  ctx.lineTo(left, top)
  ctx.closePath()
}

function drawScene(ctx: CanvasRenderingContext2D, seed: number) {
  const rnd = mulberry32(seed)
  const hue = 148 + Math.floor(rnd() * 58)
  const bg = ctx.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, `hsl(${hue} 58% 21%)`)
  bg.addColorStop(0.52, `hsl(${(hue + 32) % 360} 55% 16%)`)
  bg.addColorStop(1, `hsl(${(hue + 78) % 360} 50% 11%)`)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  for (let i = 0; i < 6; i++) {
    const cx = rnd() * W
    const cy = rnd() * H
    const radius = 24 + rnd() * 48
    const h2 = (hue + (rnd() * 130 - 55) + 360) % 360
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius)
    glow.addColorStop(0, `hsla(${h2}, 90%, ${54 + rnd() * 12}%, ${0.45 + rnd() * 0.28})`)
    glow.addColorStop(1, 'transparent')
    ctx.fillStyle = glow
    ctx.beginPath()
    ctx.arc(cx, cy, radius, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.save()
  ctx.globalAlpha = 0.16
  ctx.strokeStyle = '#d7ffee'
  ctx.lineWidth = 1
  for (let i = 0; i < 3; i++) {
    const y = rnd() * H
    ctx.beginPath()
    ctx.moveTo(-10, y)
    ctx.bezierCurveTo(W * 0.3, y - 20 + rnd() * 40, W * 0.65, y - 20 + rnd() * 40, W + 10, y + rnd() * 18 - 9)
    ctx.stroke()
  }
  ctx.restore()

  const stripeCount = 5 + Math.floor(rnd() * 4)
  ctx.save()
  for (let i = 0; i < stripeCount; i++) {
    const x = rnd() * W
    const width = 1 + rnd() * 2.2
    ctx.save()
    ctx.translate(x, H / 2)
    ctx.rotate(-0.55)
    ctx.fillStyle = `rgba(255,255,255,${0.03 + rnd() * 0.06})`
    ctx.fillRect(-width / 2, -H, width, H * 2)
    ctx.restore()
  }
  ctx.restore()

  const dotCount = 26
  for (let i = 0; i < dotCount; i++) {
    const x = rnd() * W
    const y = rnd() * H
    const r = 0.7 + rnd() * 1.6
    ctx.fillStyle = `rgba(255,255,255,${0.1 + rnd() * 0.25})`
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }

  const ringX = 40 + rnd() * (W - 80)
  const ringY = 20 + rnd() * (H - 40)
  ctx.strokeStyle = `hsla(${(hue + 95) % 360}, 85%, 72%, 0.35)`
  ctx.lineWidth = 1.4
  ctx.beginPath()
  ctx.arc(ringX, ringY, 13 + rnd() * 10, 0, Math.PI * 2)
  ctx.stroke()
}

/**
 * Lightweight client-side slider puzzle captcha for the system login page.
 * Drag the jigsaw piece horizontally until it fits the gap, then release.
 */
export function SliderCaptcha({
  onVerifiedChange,
}: {
  onVerifiedChange: (verified: boolean) => void
}) {
  const [challenge, setChallenge] = useState<Challenge>(() => makeChallenge())
  const [fraction, setFraction] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [status, setStatus] = useState<CaptchaStatus>('idle')
  const [trackWidth, setTrackWidth] = useState(0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sceneRef = useRef<HTMLCanvasElement | null>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const fractionRef = useRef(0)
  const dragRef = useRef<{ pointerId: number; startX: number; startFraction: number } | null>(null)
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const updateFraction = useCallback((next: number) => {
    const clamped = Math.max(0, Math.min(1, next))
    fractionRef.current = clamped
    setFraction(clamped)
  }, [])

  const clearResetTimer = () => {
    if (resetTimer.current) {
      clearTimeout(resetTimer.current)
      resetTimer.current = null
    }
  }

  const refresh = useCallback(() => {
    clearResetTimer()
    dragRef.current = null
    setDragging(false)
    setStatus('idle')
    updateFraction(0)
    setChallenge(makeChallenge())
    onVerifiedChange(false)
  }, [onVerifiedChange, updateFraction])

  useEffect(() => {
    return () => clearResetTimer()
  }, [])

  useEffect(() => {
    const el = trackRef.current
    if (!el) return
    const update = () => setTrackWidth(el.getBoundingClientRect().width)
    update()
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update)
      observer.observe(el)
    } else {
      window.addEventListener('resize', update)
    }
    return () => {
      observer?.disconnect()
      if (!observer) window.removeEventListener('resize', update)
    }
  }, [])

  useEffect(() => {
    const base = document.createElement('canvas')
    base.width = W * DPR
    base.height = H * DPR
    const ctx = base.getContext('2d')
    if (!ctx) return
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0)
    drawScene(ctx, challenge.seed)
    sceneRef.current = base
  }, [challenge])

  useEffect(() => {
    const base = sceneRef.current
    const canvas = canvasRef.current
    if (!base || !canvas) return
    const c = canvas.getContext('2d')
    if (!c) return
    c.setTransform(DPR, 0, 0, DPR, 0, 0)
    c.clearRect(0, 0, W, H)
    c.drawImage(base, 0, 0, W, H)

    // Destination slot.
    c.save()
    puzzlePath(c, challenge.targetX, challenge.pieceY, PIECE)
    c.fillStyle = 'rgba(2, 8, 6, 0.62)'
    c.fill()
    c.strokeStyle = 'rgba(126, 240, 180, 0.62)'
    c.lineWidth = 1.2
    c.stroke()
    c.restore()

    const pieceX = START_X + fraction * (MAX_X - START_X)

    // Piece shadow.
    c.save()
    c.shadowColor = 'rgba(0, 0, 0, 0.55)'
    c.shadowBlur = 9
    c.shadowOffsetY = 2
    puzzlePath(c, pieceX, challenge.pieceY, PIECE)
    c.fillStyle = 'rgba(255, 255, 255, 0.14)'
    c.fill()
    c.restore()

    // Piece image (cut from the destination area so it matches when aligned).
    c.save()
    puzzlePath(c, pieceX, challenge.pieceY, PIECE)
    c.clip()
    c.translate(pieceX - challenge.targetX, 0)
    c.drawImage(base, 0, 0, W, H)
    c.restore()

    // Piece outline.
    c.save()
    puzzlePath(c, pieceX, challenge.pieceY, PIECE)
    c.strokeStyle =
      status === 'success'
        ? 'rgba(94, 232, 155, 0.95)'
        : status === 'error'
          ? 'rgba(248, 113, 113, 0.95)'
          : 'rgba(255, 255, 255, 0.88)'
    c.lineWidth = 1.5
    c.stroke()
    c.restore()
  }, [challenge, fraction, status])

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (status === 'success') return
    e.preventDefault()
    clearResetTimer()
    if (status === 'error') setStatus('idle')
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startFraction: fractionRef.current }
    setDragging(true)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const trackW = trackRef.current?.getBoundingClientRect().width || 1
    const maxTravel = Math.max(1, trackW - HANDLE_W)
    updateFraction(drag.startFraction + (e.clientX - drag.startX) / maxTravel)
  }

  const validate = (currentFraction: number) => {
    const pieceX = START_X + currentFraction * (MAX_X - START_X)
    if (Math.abs(pieceX - challenge.targetX) <= TOLERANCE) {
      updateFraction((challenge.targetX - START_X) / (MAX_X - START_X))
      setStatus('success')
      onVerifiedChange(true)
      return
    }
    setStatus('error')
    onVerifiedChange(false)
    clearResetTimer()
    resetTimer.current = setTimeout(() => {
      resetTimer.current = null
      dragRef.current = null
      setDragging(false)
      setStatus('idle')
      updateFraction(0)
      setChallenge(makeChallenge())
    }, 700)
  }

  const finishDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId)
    } catch {
      // ignore
    }
    dragRef.current = null
    setDragging(false)
    validate(fractionRef.current)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (status === 'success') return
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      clearResetTimer()
      if (status === 'error') setStatus('idle')
      const step = e.key === 'ArrowRight' ? 0.04 : -0.04
      updateFraction(fractionRef.current + step)
    } else if (e.key === 'Enter') {
      validate(fractionRef.current)
    }
  }

  const maxTravel = Math.max(0, trackWidth - HANDLE_W)
  const handleOffset = fraction * maxTravel
  const percent = Math.round(fraction * 100)

  return (
    <div className="mt-4" data-captcha-target={challenge.targetX} data-captcha-x={START_X} data-captcha-max={MAX_X}>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[12px] font-medium tracking-wide text-white/55">安全验证</span>
        <button
          type="button"
          onClick={refresh}
          disabled={dragging}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-white/40 transition hover:bg-white/10 hover:text-white/70 disabled:opacity-40"
        >
          <RotateCw size={11} /> 换一张
        </button>
      </div>

      <div
        className={cn(
          'relative overflow-hidden rounded-xl border bg-black/30 transition-colors',
          status === 'success'
            ? 'border-[#25d366]/55'
            : status === 'error'
              ? 'border-red-400/50'
              : 'border-white/10',
        )}
      >
        <canvas
          ref={canvasRef}
          width={W * DPR}
          height={H * DPR}
          className="block w-full select-none"
          style={{ aspectRatio: `${W} / ${H}` }}
          aria-hidden="true"
        />
        {status === 'success' && (
          <span className="pointer-events-none absolute right-2 top-2 inline-flex items-center gap-1 rounded-full border border-[#25d366]/40 bg-[#06231a]/80 px-2 py-0.5 text-[10.5px] font-medium text-[#7ef0b4] backdrop-blur">
            <Check size={11} strokeWidth={3} /> 验证通过
          </span>
        )}
      </div>

      <div
        ref={trackRef}
        className={cn(
          'relative mt-2 h-10 touch-none select-none overflow-hidden rounded-xl border bg-white/[0.055]',
          status === 'success'
            ? 'border-[#25d366]/45'
            : status === 'error'
              ? 'login-captcha-shake border-red-400/45'
              : 'border-white/10',
        )}
      >
        <div
          className={cn(
            'pointer-events-none absolute inset-y-0 left-0 transition-[width] duration-75',
            status === 'success'
              ? 'bg-gradient-to-r from-[#25d366]/20 to-[#25d366]/35'
              : status === 'error'
                ? 'bg-red-400/15'
                : 'bg-gradient-to-r from-[#25d366]/12 to-[#25d366]/25',
          )}
          style={{ width: `${Math.min(100, percent + (fraction > 0 ? 10 : 0))}%` }}
        />
        <span
          className={cn(
            'pointer-events-none absolute inset-0 flex items-center justify-center pl-5 pr-3 text-[12px] transition-colors',
            status === 'success'
              ? 'text-[#8df2bb]'
              : status === 'error'
                ? 'text-red-300'
                : dragging
                  ? 'text-white/75'
                  : 'text-white/45',
          )}
        >
          {status === 'success'
            ? '验证通过'
            : status === 'error'
              ? '验证失败，请重试'
              : dragging
                ? '松开完成验证'
                : '向右拖动滑块完成拼图'}
        </span>
        <button
          type="button"
          role="slider"
          aria-label="滑动验证"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onKeyDown={handleKeyDown}
          className={cn(
            'absolute inset-y-0 left-0 flex w-11 cursor-grab touch-none items-center justify-center rounded-[10px] border shadow-lg outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#5ee89b]/60 active:cursor-grabbing',
            status === 'success'
              ? 'border-[#25d366]/70 bg-gradient-to-br from-[#25d366] to-[#10b981] text-white shadow-[0_0_18px_rgba(37,211,102,0.35)]'
              : status === 'error'
                ? 'border-red-300/50 bg-gradient-to-br from-red-400/80 to-red-500/80 text-white'
                : 'border-white/25 bg-white/90 text-[#0b3b2e] hover:bg-white',
            !dragging && 'transition-transform duration-200 ease-out',
          )}
          style={{ transform: `translateX(${handleOffset}px)` }}
        >
          {status === 'success' ? <Check size={17} strokeWidth={3} /> : <ChevronRight size={18} strokeWidth={2.6} />}
        </button>
      </div>
    </div>
  )
}
