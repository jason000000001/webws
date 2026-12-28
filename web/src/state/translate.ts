// Translation settings, language table and API wrapper for WebWS.
// Settings persist per WhatsApp account in localStorage (each account is an
// isolated workspace); text translation itself runs in the browser via the
// WASM-backed Google/Caiyun runtime and does not need a backend.
import { translateWithWasm, type TranslateProviderId } from './translationRuntime'

export const TRANSLATE_PROVIDERS: Array<{ id: TranslateProviderId; label: string; detail: string }> = [
  { id: 'google', label: 'Google', detail: '优先通道' },
  { id: 'caiyun', label: 'Caiyun', detail: '备用通道' },
]

export interface TranslateSettings {
  /** Master switch kept for compatibility; true when either direction is on. */
  enabled: boolean
  /** Show a translation under text messages in the chat (received and own messages). */
  showTranslation: boolean
  /** Translate the typed text into the target language before sending. */
  autoTranslateOutgoing: boolean
  from: string
  to: string
  enabledProviders: TranslateProviderId[]
  /** Kept for compatibility with the shared settings format; not required by text translation. */
  pid: string
  /** Kept for compatibility; text translation does not query namespaces. */
  namespace: string
}

export const DEFAULT_TRANSLATE_SETTINGS: TranslateSettings = {
  enabled: true,
  showTranslation: true,
  autoTranslateOutgoing: false,
  from: 'auto',
  to: 'en',
  enabledProviders: ['google', 'caiyun'],
  pid: '101',
  namespace: '',
}

export function normalizeTranslateProviders(value: any): TranslateProviderId[] {
  const selected = new Set(Array.isArray(value) ? value : [])
  const normalized = TRANSLATE_PROVIDERS.map((p) => p.id).filter((id) => selected.has(id))
  return normalized.length ? normalized : ['google', 'caiyun']
}

export function normalizeTranslateSettings(value: any, base: TranslateSettings = DEFAULT_TRANSLATE_SETTINGS): TranslateSettings {
  const v = value && typeof value === 'object' ? value : {}
  // Legacy settings only had the master switch; it keeps driving the display
  // translation, while auto-translating outgoing text is opt-in.
  const master = v.enabled === undefined ? base.enabled !== false : v.enabled !== false
  const showTranslation = v.showTranslation === undefined ? master && base.showTranslation !== false : v.showTranslation !== false
  const autoTranslateOutgoing = v.autoTranslateOutgoing === undefined ? base.autoTranslateOutgoing === true : v.autoTranslateOutgoing !== false
  return {
    enabled: showTranslation || autoTranslateOutgoing,
    showTranslation,
    autoTranslateOutgoing,
    from: typeof v.from === 'string' && v.from.trim() ? v.from.trim() : base.from || 'auto',
    to: typeof v.to === 'string' && v.to.trim() && v.to.trim().toLowerCase() !== 'auto' ? v.to.trim() : base.to || 'en',
    enabledProviders: v.enabledProviders === undefined ? normalizeTranslateProviders(base.enabledProviders) : normalizeTranslateProviders(v.enabledProviders),
    pid: (v.pid && String(v.pid).trim()) || '101',
    namespace: typeof v.namespace === 'string' ? v.namespace : base.namespace || '',
  }
}

function storageKey(accountId: string): string {
  return `webws:translate:${accountId || 'default'}`
}

export function loadTranslateSettings(accountId: string): TranslateSettings {
  try {
    const raw = localStorage.getItem(storageKey(accountId))
    if (raw) return normalizeTranslateSettings(JSON.parse(raw))
  } catch {
    // ignore malformed storage
  }
  return { ...DEFAULT_TRANSLATE_SETTINGS, enabledProviders: [...DEFAULT_TRANSLATE_SETTINGS.enabledProviders] }
}

export function saveTranslateSettings(accountId: string, settings: TranslateSettings): void {
  try {
    localStorage.setItem(storageKey(accountId), JSON.stringify(settings))
  } catch {
    // ignore quota errors
  }
}

export function translateText(payload: {
  from?: string
  to?: string
  content?: string
  enabledProviders?: TranslateProviderId[]
}): Promise<string> {
  return translateWithWasm({
    from: payload?.from || 'auto',
    to: payload?.to || 'en',
    content: payload?.content || '',
    enabledProviders: payload?.enabledProviders as any,
  }).then((r) => r.text)
}

export function translationDisplayEnabled(settings?: TranslateSettings | null): boolean {
  return !!settings && settings.showTranslation !== false
}

export function outgoingAutoTranslateEnabled(settings?: TranslateSettings | null): boolean {
  return !!settings && settings.autoTranslateOutgoing === true
}

/** Target language for the translation shown under chat messages: the user's own configured source language. */
export function getIncomingTranslationTarget(settings: TranslateSettings | undefined): string {
  const source = String(settings?.from || '').trim()
  return !source || source.toLowerCase() === 'auto' ? 'zh' : source
}

export const TRANSLATE_LANGS = [
  { code: 'auto', label: '自动检测' },
  { code: 'zh', label: '中文' },
  { code: 'zh-TW', label: '繁体中文' },
  { code: 'en', label: '英文' },
  { code: 'ja', label: '日文' },
  { code: 'ko', label: '韩文' },
  { code: 'es', label: '西班牙语' },
  { code: 'fr', label: '法语' },
  { code: 'de', label: '德语' },
  { code: 'ru', label: '俄语' },
  { code: 'ar', label: '阿拉伯语' },
  { code: 'pt', label: '葡萄牙语' },
  { code: 'th', label: '泰语' },
  { code: 'vi', label: '越南语' },
  { code: 'id', label: '印尼语' },
  { code: 'ms', label: '马来语' },
  { code: 'hi', label: '印地语' },
  { code: 'tr', label: '土耳其语' },
]

export function translateLangLabel(code?: string | null): string {
  if (!code) return ''
  const found = TRANSLATE_LANGS.find((l) => l.code.toLowerCase() === String(code).toLowerCase())
  return found ? found.label : String(code).toUpperCase()
}
