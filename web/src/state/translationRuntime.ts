// Browser text-translation runtime ported from the translation feature package:
// a small WASM module computes UTF-16 length / line counts, while Google and
// Caiyun are the actual translation channels (Google first, Caiyun fallback).
import translationCoreUrl from '../assets/translation-core.wasm?url&no-inline'

export type TranslateProviderId = 'google' | 'caiyun'

export interface TranslateResult {
  success: true
  text: string
  length: number
  lines: number
  providerId: TranslateProviderId
  provider: string
  source: string
  target: string
}

const DEFAULT_PROVIDERS: TranslateProviderId[] = ['google', 'caiyun']

interface WasmMetrics {
  memory: WebAssembly.Memory
  length(text: string): number
  lines(text: string): number
}

let wasmMetricsPromise: Promise<WasmMetrics> | null = null

/** Initialize the WebAssembly text-counting module once per page. */
async function getWasmMetrics(): Promise<WasmMetrics> {
  wasmMetricsPromise ||= (async () => {
    const response = await fetch(translationCoreUrl)
    if (!response.ok) throw new Error(`无法加载 WebAssembly 核心：HTTP ${response.status}`)
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer())
    const exports = instance.exports as any
    const memory: WebAssembly.Memory = exports.memory
    const utf16Length: (start: number, length: number) => number = exports.utf16_length
    const lineCount: (start: number, length: number) => number = exports.line_count
    if (!memory || typeof utf16Length !== 'function' || typeof lineCount !== 'function') {
      throw new Error('WebAssembly 翻译核心缺少必要的导出函数')
    }
    const encoder = new TextEncoder()
    let offset = 0

    // WASM only accepts UTF-8 bytes; grow linear memory when the offset exceeds capacity.
    function writeText(text: string): { start: number; length: number } {
      const bytes = encoder.encode(text)
      if (offset + bytes.length > memory.buffer.byteLength) {
        memory.grow(Math.ceil((offset + bytes.length - memory.buffer.byteLength) / 65536))
      }
      const start = offset
      new Uint8Array(memory.buffer, start, bytes.length).set(bytes)
      offset += bytes.length
      return { start, length: bytes.length }
    }

    return {
      memory,
      length(text: string) {
        const value = writeText(text)
        return utf16Length(value.start, value.length)
      },
      lines(text: string) {
        const value = writeText(text)
        return lineCount(value.start, value.length)
      },
    }
  })()
  return wasmMetricsPromise
}

function decodeHtml(value: string): string {
  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea')
    textarea.innerHTML = value
    return textarea.value
  }
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

interface ChannelArgs {
  from: string
  to: string
  text: string
  signal: AbortSignal
}

/** Google public translate endpoint (gtx); returns the translated text. */
async function translateGoogle({ from, to, text, signal }: ChannelArgs): Promise<string> {
  const query = new URLSearchParams({
    client: 'gtx',
    sl: from || 'auto',
    tl: to,
    dt: 't',
  })
  const body = new URLSearchParams({ q: text })
  const response = await fetch(`https://translate.googleapis.com/translate_a/single?${query}`, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body,
  })
  if (!response.ok) throw new Error(`Google 请求失败：HTTP ${response.status}`)
  const data: any = await response.json()
  const segments: any[] = Array.isArray(data?.[0]) ? data[0] : []
  const result = segments
    .map((seg) => (Array.isArray(seg) ? String(seg[0] ?? '') : ''))
    .map((part) => decodeHtml(part))
    .join('')
    .trim()
  if (!result) throw new Error('Google 未返回翻译文本')
  return result
}

const CAIYUN_LANGS: Record<string, string> = {
  auto: 'auto',
  de: 'de',
  en: 'en',
  es: 'es',
  fr: 'fr',
  it: 'it',
  ja: 'ja',
  ko: 'ko',
  nl: 'nl',
  pl: 'pl',
  pt: 'pt',
  ru: 'ru',
  zh: 'zh',
  'zh-tw': 'zh',
  'zh-hans': 'zh',
  'zh-hant': 'zh',
  bg: 'bg',
  cs: 'cs',
  da: 'da',
  el: 'el',
  et: 'et',
  fi: 'fi',
  hu: 'hu',
  lt: 'lt',
  lv: 'lv',
  ro: 'ro',
  sk: 'sk',
  sl: 'sl',
  sv: 'sv',
  th: 'th',
  vi: 'vi',
  id: 'id',
  ms: 'ms',
  hi: 'hi',
  tr: 'tr',
  ar: 'ar',
}

/** Caiyun fallback translator. */
async function translateCaiyun({ from, to, text, signal }: ChannelArgs): Promise<string> {
  const source = CAIYUN_LANGS[from.toLowerCase()] || 'zh'
  const target = CAIYUN_LANGS[to.toLowerCase()]
  if (!target || target === 'auto') throw new Error(`彩云不支持目标语言：${to}`)
  const response = await fetch('https://interpreter.cyapi.cn/v1/translator', {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'x-authorization': 'token ssdj273ksdiwi923bsd9',
    },
    body: JSON.stringify({
      source: text,
      detect: true,
      os_type: 'ios',
      device_id: 'F1F902F7-1780-4C88-848D-71F35D88A602',
      trans_type: `${source}2${target}`,
      media: 'text',
      request_id: Math.floor(100000 + Math.random() * 99999) * 1000,
      user_id: '',
      dict: true,
    }),
  })
  const result: any = await response.json().catch(() => ({}))
  if (!response.ok || !result?.target) throw new Error(result?.error || `彩云请求失败：HTTP ${response.status}`)
  return String(result.target)
}

/** Try the enabled channels in Google → Caiyun order and return translation plus WASM stats. */
export async function translateWithWasm({
  from = 'auto',
  to = 'zh',
  content = '',
  enabledProviders = DEFAULT_PROVIDERS,
}: {
  from?: string
  to?: string
  content?: string
  enabledProviders?: TranslateProviderId[]
}): Promise<TranslateResult> {
  const text = String(content)
  if (!text.trim()) throw new Error('翻译文本不能为空')
  const metrics = await getWasmMetrics()
  const selected = new Set<TranslateProviderId>(
    Array.isArray(enabledProviders) ? enabledProviders : DEFAULT_PROVIDERS,
  )
  const providers: Array<[TranslateProviderId, string, (args: ChannelArgs) => Promise<string>]> = (
    [
      ['google', 'Google', translateGoogle],
      ['caiyun', 'Caiyun', translateCaiyun],
    ] as Array<[TranslateProviderId, string, (args: ChannelArgs) => Promise<string>]>
  ).filter(([id]) => selected.has(id))
  if (!providers.length) throw new Error('请至少选择一个翻译通道')
  const failures: string[] = []

  for (const [id, name, translate] of providers) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), 15000)
    try {
      const translated = await translate({ from: from || 'auto', to, text, signal: controller.signal })
      return {
        success: true,
        text: translated,
        length: metrics.length(text),
        lines: metrics.lines(text),
        providerId: id,
        provider: name,
        source: from,
        target: to,
      }
    } catch (error: any) {
      failures.push(`${name}：${error?.message || String(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  throw new Error(`所有翻译服务均失败：${failures.join('；')}`)
}
