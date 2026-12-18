import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Loader2, RotateCcw, RotateCw } from 'lucide-react'
import { Modal, Tooltip, cn } from '../common'

const VIEW = 360
const OUTPUT = 640

/**
 * Avatar cropper shown before uploading any profile/group picture.
 * Supports drag-to-pan, wheel/slider zoom, 90° rotation and live circular preview.
 */
export function AvatarEditorModal({
  file,
  title = '编辑头像',
  onCancel,
  onApply,
}: {
  file: File | Blob
  title?: string
  onCancel: () => void
  onApply: (blob: Blob) => Promise<void> | void
}) {
  const [zoom, setZoom] = useState(100)
  const [rotation, setRotation] = useState(0)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [applying, setApplying] = useState(false)
  const [dragging, setDragging] = useState(false)

  const imgRef = useRef<HTMLImageElement | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const editorCanvasRef = useRef<HTMLCanvasElement>(null)
  const previewCanvasRef = useRef<HTMLCanvasElement>(null)
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; scale: number } | null>(null)

  // Load image from the picked file.
  useEffect(() => {
    let cancelled = false
    setLoaded(false)
    setLoadError('')
    setZoom(100)
    setRotation(0)
    setOffset({ x: 0, y: 0 })
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      if (cancelled) return
      imgRef.current = img
      setLoaded(true)
    }
    img.onerror = () => {
      if (cancelled) return
      setLoadError('无法读取图片，请更换一张图片重试')
    }
    img.src = url
    return () => {
      cancelled = true
      URL.revokeObjectURL(url)
    }
  }, [file])

  const clampOffset = useCallback((x: number, y: number, zoomPct: number, rot: number) => {
    const img = imgRef.current
    if (!img) return { x, y }
    const base = Math.max(VIEW / img.naturalWidth, VIEW / img.naturalHeight)
    const scale = base * (zoomPct / 100)
    const swapped = Math.abs(rot) % 180 === 90
    const effW = (swapped ? img.naturalHeight : img.naturalWidth) * scale
    const effH = (swapped ? img.naturalWidth : img.naturalHeight) * scale
    const maxX = Math.max(0, (effW - VIEW) / 2)
    const maxY = Math.max(0, (effH - VIEW) / 2)
    return {
      x: Math.min(maxX, Math.max(-maxX, x)),
      y: Math.min(maxY, Math.max(-maxY, y)),
    }
  }, [])

  const paint = useCallback(
    (canvas: HTMLCanvasElement | null, size: number, fillBg: boolean) => {
      const ctx = canvas?.getContext('2d')
      const img = imgRef.current
      if (!ctx || !img || !canvas) return
      ctx.clearRect(0, 0, size, size)
      if (fillBg) {
        ctx.fillStyle = '#111b21'
        ctx.fillRect(0, 0, size, size)
      }
      const base = Math.max(size / img.naturalWidth, size / img.naturalHeight)
      const scale = base * (zoom / 100)
      const ratio = size / VIEW
      ctx.save()
      ctx.translate(size / 2 + offset.x * ratio, size / 2 + offset.y * ratio)
      ctx.rotate((rotation * Math.PI) / 180)
      ctx.scale(scale, scale)
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2)
      ctx.restore()
    },
    [zoom, rotation, offset],
  )

  // Draw the main editor canvas and the small circular preview whenever state changes.
  useEffect(() => {
    if (!loaded) return
    paint(editorCanvasRef.current, VIEW, true)
    paint(previewCanvasRef.current, 144, true)
  }, [loaded, paint])

  // Wheel zoom (non-passive native listener so preventDefault works).
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      setZoom((prev) => {
        const next = Math.min(300, Math.max(100, prev + (e.deltaY < 0 ? 10 : -10)))
        setOffset((cur) => clampOffset(cur.x, cur.y, next, rotation))
        return next
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [clampOffset, rotation])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!loaded || applying) return
    const box = boxRef.current
    if (!box) return
    const rect = box.getBoundingClientRect()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // ignore
    }
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y,
      scale: VIEW / Math.max(1, rect.width),
    }
    setDragging(true)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d) return
    const nx = d.origX + (e.clientX - d.startX) * d.scale
    const ny = d.origY + (e.clientY - d.startY) * d.scale
    setOffset(clampOffset(nx, ny, zoom, rotation))
  }

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    setDragging(false)
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // ignore
    }
  }

  const rotate = (delta: number) => {
    const next = (rotation + delta + 360) % 360
    setRotation(next)
    setOffset((cur) => clampOffset(cur.x, cur.y, zoom, next))
  }

  const changeZoom = (value: number) => {
    const next = Math.min(300, Math.max(100, Math.round(value)))
    setZoom(next)
    setOffset((cur) => clampOffset(cur.x, cur.y, next, rotation))
  }

  const reset = () => {
    setZoom(100)
    setRotation(0)
    setOffset({ x: 0, y: 0 })
  }

  const apply = async () => {
    if (!loaded || applying) return
    const img = imgRef.current
    if (!img) return
    setApplying(true)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = OUTPUT
      canvas.height = OUTPUT
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('无法创建画布')
      ctx.fillStyle = '#111b21'
      ctx.fillRect(0, 0, OUTPUT, OUTPUT)
      const base = Math.max(OUTPUT / img.naturalWidth, OUTPUT / img.naturalHeight)
      const scale = base * (zoom / 100)
      const ratio = OUTPUT / VIEW
      ctx.save()
      ctx.translate(OUTPUT / 2 + offset.x * ratio, OUTPUT / 2 + offset.y * ratio)
      ctx.rotate((rotation * Math.PI) / 180)
      ctx.scale(scale, scale)
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2)
      ctx.restore()
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92))
      if (!blob) throw new Error('生成头像失败')
      await onApply(blob)
    } catch {
      // Parent handles user-facing errors; keep the editor open.
    } finally {
      setApplying(false)
    }
  }

  return (
    <Modal
      title={title}
      onClose={() => {
        if (!applying) onCancel()
      }}
      width="max-w-[780px]"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Tooltip content="放弃本次裁剪并关闭面板">
            <button
              type="button"
              onClick={onCancel}
              disabled={applying}
              className="h-9 rounded-lg bg-[var(--bg-input)] px-4 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              取消
            </button>
          </Tooltip>
          <Tooltip content="按当前裁剪、缩放和旋转效果生成头像并提交保存">
            <button
              type="button"
              onClick={() => void apply()}
              disabled={!loaded || applying || !!loadError}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-5 text-[13px] font-medium text-white shadow-sm transition hover:brightness-110 disabled:opacity-50"
            >
              {applying ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
              应用头像
            </button>
          </Tooltip>
        </div>
      }
    >
      <div className="grid gap-5 p-5 md:grid-cols-[minmax(0,1fr)_240px]">
        {/* crop stage */}
        <div className="min-w-0">
          <div
            ref={boxRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className={cn(
              'relative mx-auto aspect-square w-full max-w-[380px] touch-none select-none overflow-hidden rounded-2xl bg-black/50',
              dragging ? 'cursor-grabbing' : 'cursor-grab',
            )}
          >
            <canvas ref={editorCanvasRef} width={VIEW} height={VIEW} className="h-full w-full" />
            <div className="pointer-events-none absolute inset-0 rounded-full border-2 border-white/85 shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]" />
            {!loaded && !loadError && (
              <div className="absolute inset-0 flex items-center justify-center text-[12.5px] text-white/80">
                <Loader2 size={18} className="animate-spin" />
              </div>
            )}
            {loadError && (
              <div className="absolute inset-0 flex items-center justify-center px-5 text-center text-[12.5px] text-[var(--danger)]">
                {loadError}
              </div>
            )}
          </div>
          <div className="mt-3 text-center text-[11.5px] leading-relaxed text-[var(--text-muted)]">
            拖动调整位置，滚轮或滑块缩放，旋转后会按当前效果裁出头像
          </div>
        </div>

        {/* preview + controls */}
        <div className="space-y-3">
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 p-3">
            <div className="mb-2 text-[12px] text-[var(--text-secondary)]">头像预览</div>
            <div className="mx-auto h-[112px] w-[112px] overflow-hidden rounded-full bg-black/40">
              <canvas ref={previewCanvasRef} width={144} height={144} className="h-full w-full" />
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 p-3">
            <div className="mb-1.5 flex items-center justify-between text-[12px]">
              <span className="text-[var(--text-secondary)]">缩放</span>
              <span className="font-medium tabular-nums text-[var(--text-primary)]">{zoom}%</span>
            </div>
            <input
              type="range"
              min={100}
              max={300}
              step={1}
              value={zoom}
              disabled={!loaded || applying}
              onChange={(e) => changeZoom(Number(e.target.value))}
              className="w-full accent-[var(--accent)]"
            />
            <div className="mt-3 flex items-center gap-2">
              <Tooltip content="将图片逆时针旋转 90°，再按当前效果裁剪">
                <button
                  type="button"
                  onClick={() => rotate(-90)}
                  disabled={!loaded || applying}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2 text-[12px] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  <RotateCcw size={13} /> 左转
                </button>
              </Tooltip>
              <Tooltip content="将图片顺时针旋转 90°，再按当前效果裁剪">
                <button
                  type="button"
                  onClick={() => rotate(90)}
                  disabled={!loaded || applying}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2 text-[12px] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  <RotateCw size={13} /> 右转
                </button>
              </Tooltip>
            </div>
            <div className="mt-2">
              <Tooltip content="恢复默认缩放 100%、居中位置与 0° 角度">
                <button
                  type="button"
                  onClick={reset}
                  disabled={!loaded || applying}
                  className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2 text-[12px] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  重置位置
                </button>
              </Tooltip>
            </div>
            <div className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
              预览与最终头像都使用当前圆形裁剪范围；点击底部「应用头像」后才会保存并上传。
            </div>
          </div>
        </div>
      </div>
    </Modal>
  )
}
