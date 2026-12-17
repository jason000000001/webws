// Media helpers: decrypt/download incoming media into local blob URLs (cached
// in IndexedDB) and prepare outbound uploads with dimensions, thumbnails,
// durations and waveforms computed in the browser.

import { Buffer } from 'buffer'
import { STORES, type IdbDatabase } from './idb'
import type { MediaInfo, MessageDTO } from './types'

const urlCache = new Map<string, string>()
const inflight = new Map<string, Promise<string>>()

export function getCachedMediaUrl(cacheKey: string): string | undefined {
  return urlCache.get(cacheKey)
}

export function releaseMediaUrl(cacheKey: string) {
  const url = urlCache.get(cacheKey)
  if (url) {
    URL.revokeObjectURL(url)
    urlCache.delete(cacheKey)
  }
}

export async function deleteStoredMedia(msgId: string, idb: IdbDatabase) {
  await idb.delete(STORES.media, msgId)
  for (const key of [...urlCache.keys()]) {
    if (key.endsWith(`:${msgId}`)) releaseMediaUrl(key)
  }
}

export async function loadStoredMedia(msgId: string, idb: IdbDatabase, mimetype?: string): Promise<Blob | undefined> {
  const rec = await idb.get<{ blob: Blob; mimetype?: string }>(STORES.media, msgId)
  if (!rec?.blob) return undefined
  if (mimetype && rec.blob.type !== mimetype) {
    return new Blob([rec.blob], { type: mimetype })
  }
  return rec.blob
}

export interface DownloadRequest {
  accountId: string
  idb: IdbDatabase
  msg: MessageDTO
  download: (raw: any) => Promise<Uint8Array | Buffer>
}

/** Get (or produce) a playable/displayable blob URL for a media message */
export async function ensureMediaUrl(req: DownloadRequest): Promise<string> {
  const { msg, idb, accountId } = req
  const cacheKey = `${accountId}:${msg.msgId}`
  const cached = urlCache.get(cacheKey)
  if (cached) return cached
  const pending = inflight.get(cacheKey)
  if (pending) return pending

  const task = (async () => {
    const mime = msg.content.media?.mimetype || guessMimeFromKind(msg.content.media)
    // 1. locally stored blob?
    let blob = await loadStoredMedia(msg.msgId, idb, mime)
    if (!blob) {
      if (!msg.raw?.message) throw new Error('Message has no downloadable content')
      const data = await req.download(msg.raw)
      const bytes: Uint8Array = data instanceof Uint8Array ? data : new Uint8Array(data as any)
      blob = new Blob([bytes as any], { type: mime })
      try {
        await idb.put(STORES.media, { blob, mimetype: mime }, msg.msgId)
      } catch (err) {
        console.warn('[media] failed to persist blob', err)
      }
    }
    const url = URL.createObjectURL(blob)
    urlCache.set(cacheKey, url)
    return url
  })()

  inflight.set(cacheKey, task)
  try {
    return await task
  } finally {
    inflight.delete(cacheKey)
  }
}

export function guessMimeFromKind(media?: MediaInfo): string {
  switch (media?.kind) {
    case 'image':
      return 'image/jpeg'
    case 'video':
      return 'video/mp4'
    case 'audio':
    case 'ptt':
      return 'audio/ogg'
    case 'sticker':
      return 'image/webp'
    case 'document':
      return media.mimetype || 'application/octet-stream'
    default:
      return 'application/octet-stream'
  }
}

// ---------------------------------------------------------------------------
// Outbound media preparation
// ---------------------------------------------------------------------------

export interface PreparedUpload {
  kind: 'image' | 'video' | 'audio' | 'ptt' | 'document' | 'sticker'
  buffer: Buffer
  mimetype: string
  fileName?: string
  width?: number
  height?: number
  seconds?: number
  jpegThumbnail?: string // base64 jpeg (no data prefix)
  isAnimated?: boolean
  waveform?: Uint8Array
  ptt?: boolean
}

async function readFileBuffer(file: Blob): Promise<Buffer> {
  const ab = await file.arrayBuffer()
  return Buffer.from(new Uint8Array(ab))
}

async function getImageSize(blob: Blob): Promise<{ width: number; height: number }> {
  try {
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(blob)
      const size = { width: bmp.width, height: bmp.height }
      bmp.close?.()
      return size
    }
  } catch {
    // fall through to <img>
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight })
      URL.revokeObjectURL(url)
    }
    img.onerror = () => {
      resolve({ width: 0, height: 0 })
      URL.revokeObjectURL(url)
    }
    img.src = url
  })
}

async function makeThumbnail(blob: Blob, maxSize = 64): Promise<string | undefined> {
  try {
    let source: CanvasImageSource
    let width = 0
    let height = 0
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(blob)
      source = bmp
      width = bmp.width
      height = bmp.height
    } else {
      const url = URL.createObjectURL(blob)
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image()
        i.onload = () => resolve(i)
        i.onerror = reject
        i.src = url
      })
      source = img
      width = img.naturalWidth
      height = img.naturalHeight
      URL.revokeObjectURL(url)
    }
    if (!width || !height) return undefined
    const scale = Math.min(1, maxSize / Math.max(width, height))
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined
    ctx.drawImage(source, 0, 0, w, h)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.6)
    return dataUrl.split(',')[1]
  } catch {
    return undefined
  }
}

async function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality))
}

export async function prepareImage(file: Blob, opts: { mimetype?: string } = {}): Promise<PreparedUpload> {
  const buffer = await readFileBuffer(file)
  const { width, height } = await getImageSize(file)
  const jpegThumbnail = await makeThumbnail(file, 64)
  return {
    kind: 'image',
    buffer,
    mimetype: opts.mimetype || file.type || 'image/jpeg',
    width: width || undefined,
    height: height || undefined,
    jpegThumbnail,
  }
}

export async function prepareSticker(file: Blob): Promise<PreparedUpload> {
  const { width, height } = await getImageSize(file)
  const maxSide = 512
  const scale = Math.min(1, maxSide / Math.max(width || maxSide, height || maxSide))
  const w = Math.max(1, Math.round((width || 512) * scale))
  const h = Math.max(1, Math.round((height || 512) * scale))
  // WebP stickers (e.g. from Giphy / received stickers) are kept as-is so
  // animated WebP stickers don't lose their animation.
  if ((file.type || '').toLowerCase().includes('webp') || file.size === 0) {
    try {
      const raw = await readFileBuffer(file)
      if (raw.length > 0 && raw.length <= 600 * 1024) {
        const head = raw.subarray(0, Math.min(raw.length, 2 * 1024 * 1024)).toString('latin1')
        const isAnimated = head.includes('ANIM') || head.includes('ANMF')
        return {
          kind: 'sticker',
          buffer: raw,
          mimetype: 'image/webp',
          width: width || undefined,
          height: height || undefined,
          isAnimated,
        }
      }
    } catch {
      // fall through to canvas conversion
    }
  }
  try {
    const bmp = await createImageBitmap(file)
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas')
    ctx.drawImage(bmp, 0, 0, w, h)
    bmp.close?.()
    const webp = await canvasToBlob(canvas, 'image/webp', 0.9)
    if (webp) {
      const buffer = await readFileBuffer(webp)
      return { kind: 'sticker', buffer, mimetype: 'image/webp', width: w, height: h, isAnimated: false }
    }
  } catch {
    // fall back to sending original as sticker if it's already webp
  }
  const buffer = await readFileBuffer(file)
  return { kind: 'sticker', buffer, mimetype: file.type || 'image/webp', width: w, height: h, isAnimated: file.type === 'image/webp' ? undefined : false }
}

export async function prepareVideo(file: Blob, opts: { gif?: boolean } = {}): Promise<PreparedUpload> {
  const buffer = await readFileBuffer(file)
  const meta = await new Promise<{ width: number; height: number; seconds: number; thumb?: string }>((resolve) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    video.preload = 'metadata'
    video.muted = true
    video.playsInline = true
    let done = false
    const finish = (thumb?: string) => {
      if (done) return
      done = true
      resolve({
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
        seconds: Number.isFinite(video.duration) ? Math.round(video.duration) : 0,
        thumb,
      })
      URL.revokeObjectURL(url)
    }
    video.onloadedmetadata = () => {
      // seek to capture a frame
      try {
        video.currentTime = Math.min(0.1, (video.duration || 1) / 2)
      } catch {
        finish()
      }
    }
    video.onseeked = () => {
      try {
        const scale = Math.min(1, 64 / Math.max(video.videoWidth || 64, video.videoHeight || 64))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round((video.videoWidth || 64) * scale))
        canvas.height = Math.max(1, Math.round((video.videoHeight || 64) * scale))
        const ctx = canvas.getContext('2d')
        if (ctx) ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        finish(canvas.toDataURL('image/jpeg', 0.6).split(',')[1])
      } catch {
        finish()
      }
    }
    video.onerror = () => finish()
    setTimeout(() => finish(), 4000)
    video.src = url
  })
  return {
    kind: 'video',
    buffer,
    mimetype: file.type || 'video/mp4',
    width: meta.width || undefined,
    height: meta.height || undefined,
    seconds: meta.seconds || undefined,
    jpegThumbnail: meta.thumb,
  }
}

export async function computeWaveform(buffer: Buffer, mimetype: string): Promise<Uint8Array | undefined> {
  try {
    const AC = (window as any).AudioContext || (window as any).webkitAudioContext
    if (!AC) return undefined
    const ac = new AC()
    const ab = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    const audio = await ac.decodeAudioData(ab)
    const data = audio.getChannelData(0)
    const samples = 64
    const block = Math.floor(data.length / samples) || 1
    const out = new Uint8Array(samples)
    for (let i = 0; i < samples; i++) {
      let sum = 0
      for (let j = 0; j < block; j++) sum += Math.abs(data[i * block + j] || 0)
      const avg = sum / block
      out[i] = Math.max(1, Math.min(100, Math.round(avg * 100 * 2.5)))
    }
    ac.close?.()
    return out
  } catch {
    return undefined
  }
}

export async function prepareAudio(file: Blob, opts: { ptt?: boolean; mimetype?: string } = {}): Promise<PreparedUpload> {
  const buffer = await readFileBuffer(file)
  const seconds = await new Promise<number>((resolve) => {
    const url = URL.createObjectURL(file)
    const audio = document.createElement('audio')
    audio.preload = 'metadata'
    audio.onloadedmetadata = () => {
      resolve(Number.isFinite(audio.duration) ? Math.max(1, Math.round(audio.duration)) : 1)
      URL.revokeObjectURL(url)
    }
    audio.onerror = () => {
      resolve(1)
      URL.revokeObjectURL(url)
    }
    audio.src = url
  })
  const mimetype = opts.mimetype || file.type || 'audio/webm'
  const waveform = opts.ptt ? (await computeWaveform(buffer, mimetype)) || new Uint8Array(64).fill(40) : undefined
  return {
    kind: opts.ptt ? 'ptt' : 'audio',
    buffer,
    mimetype,
    seconds,
    ptt: opts.ptt || undefined,
    waveform,
  }
}

export async function prepareDocument(file: File): Promise<PreparedUpload> {
  const buffer = await readFileBuffer(file)
  return {
    kind: 'document',
    buffer,
    mimetype: file.type || 'application/octet-stream',
    fileName: file.name || 'file',
  }
}

export function formatBytes(n?: number): string {
  if (!n) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}
