// Recently used / saved stickers (stored as small WebP data URLs in localStorage).

const STORAGE_KEY = 'webws:recentStickers'
const MAX_STICKERS = 30

export function loadRecentStickers(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr.filter((x) => typeof x === 'string' && x.startsWith('data:image/')).slice(0, MAX_STICKERS)
  } catch {
    return []
  }
}

function persist(list: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_STICKERS)))
  } catch {
    // quota: drop the oldest half and retry once
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, Math.max(5, Math.floor(list.length / 2)))))
    } catch {
      // ignore
    }
  }
}

export function saveRecentSticker(dataUrl: string): string[] {
  const existing = loadRecentStickers().filter((x) => x !== dataUrl)
  const next = [dataUrl, ...existing].slice(0, MAX_STICKERS)
  persist(next)
  return next
}

export function removeRecentSticker(dataUrl: string): string[] {
  const next = loadRecentStickers().filter((x) => x !== dataUrl)
  persist(next)
  return next
}

/** Convert an image/blob into a ≤512px WebP sticker data URL. */
export async function blobToStickerDataUrl(blob: Blob): Promise<string> {
  try {
    const bmp = await createImageBitmap(blob)
    const maxSide = 512
    const scale = Math.min(1, maxSide / Math.max(bmp.width || maxSide, bmp.height || maxSide))
    const w = Math.max(1, Math.round((bmp.width || maxSide) * scale))
    const h = Math.max(1, Math.round((bmp.height || maxSide) * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas')
    ctx.drawImage(bmp, 0, 0, w, h)
    bmp.close?.()
    const webp = canvas.toDataURL('image/webp', 0.9)
    if (webp.startsWith('data:image/webp')) return webp
  } catch {
    // fall through to plain data URL
  }
  return await new Promise<string>((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result || ''))
    fr.onerror = () => reject(fr.error || new Error('read failed'))
    fr.readAsDataURL(blob)
  })
}

export async function addStickerFromBlob(blob: Blob): Promise<string> {
  const dataUrl = await blobToStickerDataUrl(blob)
  saveRecentSticker(dataUrl)
  return dataUrl
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  try {
    const res = await fetch(dataUrl)
    return await res.blob()
  } catch {
    const [head, b64] = dataUrl.split(',')
    const mime = /data:([^;]+)/.exec(head)?.[1] || 'image/webp'
    const bin = atob(b64 || '')
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new Blob([bytes], { type: mime })
  }
}
