import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Search, X, Loader2, RefreshCw } from 'lucide-react'
import { cn } from '../common'

export interface GiphyItem {
  id?: string
  title?: string
  url?: string
  is_sticker?: number
  images?: Record<string, { url?: string; webp?: string; mp4?: string; width?: string | number; height?: string | number }>
}

const TRENDING_PARAMS: Record<'gif' | 'sticker', Record<string, string | number>> = {
  gif: { lang: 'zh-CN', rating: 'pg-13', limit: 100, bundle: 'clips_grid_picker' },
  sticker: { lang: 'zh-CN', rating: 'pg-13', limit: 40 },
}
const SEARCH_PARAMS: Record<'gif' | 'sticker', Record<string, string | number>> = {
  gif: { lang: 'zh-CN', rating: 'pg-13', limit: 30 },
  sticker: { lang: 'zh-CN', rating: 'pg-13', limit: 30 },
}
const MIN_RATIO = 9 / 16
const MAX_RATIO = 16 / 9

function endpointFor(kind: 'gif' | 'sticker', query: string): string {
  if (kind === 'gif') return query ? '/giphy/gifs/search' : '/giphy/stickers/trending'
  return query ? '/giphy/stickers/search' : '/giphy/stickers/trending'
}
function paramsFor(kind: 'gif' | 'sticker', query: string): Record<string, string | number> {
  return query ? SEARCH_PARAMS[kind] : TRENDING_PARAMS[kind]
}

/** Giphy search / trending picker (GIFs or stickers) backed by the local /giphy proxy. */
export function GiphyPanel({ kind, onPick, disabled }: { kind: 'gif' | 'sticker'; onPick: (item: GiphyItem) => void | Promise<void>; disabled?: boolean }) {
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<GiphyItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [pickingId, setPickingId] = useState<string | null>(null)

  const seqRef = useRef(0)
  const offsetRef = useRef(0)
  const totalRef = useRef<number>(Infinity)
  const loadingRef = useRef(false)
  const doneRef = useRef(false)
  const seenRef = useRef<Set<string>>(new Set())
  const cacheRef = useRef<Map<string, any>>(new Map())
  const scrollerRef = useRef<HTMLDivElement>(null)
  const composingRef = useRef(false)
  const debounceRef = useRef<any>(null)

  const getJSON = async (url: string) => {
    const cache = cacheRef.current
    if (!cache.has(url)) {
      const p = fetch(url, { cache: 'no-store' }).then(async (r) => {
        const ct = r.headers.get('content-type') || ''
        if (!ct.includes('json')) throw new Error('Giphy 代理不可用（请通过本地服务访问）')
        return await r.json()
      })
      cache.set(url, p)
      p.catch(() => cache.delete(url))
    }
    return cache.get(url)
  }

  const loadMore = useCallback(async (q: string) => {
    if (loadingRef.current || doneRef.current) return
    const seq = seqRef.current
    const offset = offsetRef.current
    const baseParams = paramsFor(kind, q)
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries({ ...baseParams, offset, ...(q ? { q } : {}) })) params.set(k, String(v))
    const url = `${endpointFor(kind, q)}?${params.toString()}`
    loadingRef.current = true
    setLoading(true)
    setError(null)
    try {
      const json = await getJSON(url)
      if (seq !== seqRef.current) return
      if (json?.meta?.status !== 200) throw new Error(json?.meta?.msg || `Giphy 返回 ${json?.meta?.status}`)
      const list: GiphyItem[] = Array.isArray(json.data) ? json.data : []
      const fresh: GiphyItem[] = []
      for (const item of list) {
        const id = String(item.id || item.images?.original?.url || Math.random())
        if (seenRef.current.has(id)) continue
        seenRef.current.add(id)
        const img = item.images || {}
        const usable = kind === 'gif'
          ? !!(img.original?.mp4 || img.fixed_width?.mp4 || img.downsized_medium?.mp4 || img.downsized?.mp4 || img.looping?.mp4 || img.original?.url || img.fixed_width?.url)
          : !!(img.fixed_width?.webp || img.fixed_width_small?.webp || img.original?.webp || img.fixed_width?.url || img.original?.url || item.url)
        if (usable) fresh.push({ ...item, id })
      }
      if (fresh.length) setItems((prev) => [...prev, ...fresh])
      const p = json.pagination
      if (p) {
        offsetRef.current = Number(p.offset || 0) + Number(p.count || 0)
        totalRef.current = Number(p.total_count || Infinity)
      } else {
        offsetRef.current = offset + Number(baseParams.limit || 30)
      }
      if (!fresh.length || offsetRef.current >= totalRef.current) {
        doneRef.current = true
        setDone(true)
      }
    } catch (err: any) {
      if (seq !== seqRef.current) return
      console.error('[giphy] load failed', err)
      setError(err?.message || '加载失败')
    } finally {
      if (seq === seqRef.current) {
        loadingRef.current = false
        setLoading(false)
      }
    }
  }, [kind])

  const startOver = useCallback((q: string) => {
    seqRef.current++
    offsetRef.current = 0
    totalRef.current = Infinity
    loadingRef.current = false
    doneRef.current = false
    seenRef.current = new Set()
    setItems([])
    setDone(false)
    setError(null)
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0
    void loadMore(q)
  }, [loadMore])

  useEffect(() => {
    startOver(query)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, kind])

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
      seqRef.current++
    }
  }, [])

  const commitInput = (value: string) => {
    const q = value.trim()
    setQuery((prev) => {
      if (prev === q) return prev
      return q
    })
  }

  const onInputChange = (value: string) => {
    setInput(value)
    if (composingRef.current) return
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => commitInput(value), 350)
  }

  const onScroll = () => {
    const el = scrollerRef.current
    if (!el || loadingRef.current || doneRef.current || error) return
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
      void loadMore(query)
    }
  }

  const pick = async (item: GiphyItem) => {
    if (disabled || pickingId) return
    setPickingId(String(item.id || ''))
    try {
      await onPick(item)
    } catch (err) {
      console.error('[giphy] pick failed', err)
    } finally {
      setPickingId(null)
    }
  }

  const placeholderText = kind === 'gif' ? '搜索 GIF' : '搜索贴纸'

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 p-2.5 pb-1.5">
        <div className="relative">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
          <input
            value={input}
            onChange={(e) => onInputChange(e.target.value)}
            onCompositionStart={() => { composingRef.current = true }}
            onCompositionEnd={(e) => { composingRef.current = false; if (debounceRef.current) clearTimeout(debounceRef.current); commitInput((e.target as HTMLInputElement).value) }}
            onKeyDown={(e) => { if (e.key === 'Enter') { if (debounceRef.current) clearTimeout(debounceRef.current); commitInput(input) } }}
            placeholder={placeholderText}
            className="h-9 w-full rounded-full bg-[var(--bg-input)] pl-9 pr-9 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          {input && (
            <button
              type="button"
              onClick={() => { setInput(''); if (debounceRef.current) clearTimeout(debounceRef.current); commitInput('') }}
              className="absolute right-2.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              title="清除"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      <div ref={scrollerRef} onScroll={onScroll} className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {items.length === 0 && loading && (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-[12.5px] text-[var(--text-secondary)]">
            <Loader2 size={22} className="animate-spin" />
            正在加载{kind === 'gif' ? ' GIF' : '贴纸'}…
          </div>
        )}
        {items.length === 0 && !loading && error && (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-[12.5px] text-[var(--text-secondary)]">
            <span>{error}</span>
            <button type="button" onClick={() => startOver(query)} className="inline-flex items-center gap-1 text-[var(--accent-2)] hover:underline">
              <RefreshCw size={13} /> 重试
            </button>
          </div>
        )}
        {items.length === 0 && !loading && !error && done && (
          <div className="py-12 text-center text-[12.5px] text-[var(--text-secondary)]">
            {query ? `没有找到相关${kind === 'gif' ? ' GIF' : '贴纸'}` : '暂无内容'}
          </div>
        )}

        {kind === 'gif' ? (
          <div className="columns-2 gap-1.5 [column-fill:_balance] sm:columns-3">
            {items.map((item) => {
              const img = item.images || {}
              const rend = img.fixed_width || img.original
              if (!rend?.url && !rend?.webp) return null
              const w = Number(rend.width || 1)
              const h = Number(rend.height || 1)
              const ratio = Math.min(Math.max(w / h || 1, MIN_RATIO), MAX_RATIO)
              const src = rend.webp || rend.url || ''
              const busy = pickingId === String(item.id || '')
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled || !!pickingId}
                  onClick={() => void pick(item)}
                  title={item.title || 'GIF'}
                  className="relative mb-1.5 block w-full break-inside-avoid overflow-hidden rounded-lg bg-black/20 disabled:opacity-70"
                  style={{ aspectRatio: String(ratio) }}
                >
                  <img src={src} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
                  {busy && (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/40">
                      <Loader2 size={18} className="animate-spin text-white" />
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        ) : (
          <div className="grid grid-cols-4 gap-1.5">
            {items.map((item) => {
              const img = item.images || {}
              const src = img.fixed_width?.webp || img.fixed_width_small?.webp || img.original?.webp || img.fixed_width?.url || img.original?.url || item.url || ''
              if (!src) return null
              const busy = pickingId === String(item.id || '')
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled || !!pickingId}
                  onClick={() => void pick(item)}
                  title={item.title || '贴纸'}
                  className="relative flex aspect-square items-center justify-center rounded-lg p-1 hover:bg-[var(--bg-hover)] disabled:opacity-70"
                >
                  <img src={src} alt="" loading="lazy" decoding="async" className="max-h-full max-w-full object-contain" />
                  {busy && (
                    <span className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/35">
                      <Loader2 size={16} className="animate-spin text-white" />
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}

        <div className={cn('flex items-center justify-center gap-2 py-2.5 text-[11.5px] text-[var(--text-muted)]', items.length === 0 && 'hidden')}>
          {loading ? (
            <>
              <Loader2 size={13} className="animate-spin" /> 加载中…
            </>
          ) : error ? (
            <button type="button" onClick={() => void loadMore(query)} className="inline-flex items-center gap-1 text-[var(--accent-2)] hover:underline">
              <RefreshCw size={12} /> 加载失败，点击重试
            </button>
          ) : done ? (
            '没有更多了'
          ) : null}
        </div>
      </div>
    </div>
  )
}
