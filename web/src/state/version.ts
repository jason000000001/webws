// Web app version / build info. In dev & preview, `/__webws_version` (served by
// vite.config.ts) returns the newest source modification time so a page refresh
// visibly reflects whether the latest code is loaded.

export interface VersionInfo {
  version: string
  build: string
}

declare const __WEBWS_VERSION__: string
declare const __WEBWS_BUILD_TIME__: string

/** Frontend version compiled into the current build. */
export const APP_VERSION = typeof __WEBWS_VERSION__ !== 'undefined' ? __WEBWS_VERSION__ : '0.0.0'

export function formatBuildTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  const now = new Date()
  if (now.toDateString() === d.toDateString()) return hm
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export async function fetchVersionInfo(): Promise<VersionInfo> {
  const fallback: VersionInfo = {
    version: typeof __WEBWS_VERSION__ !== 'undefined' ? __WEBWS_VERSION__ : '0.0.0',
    build: typeof __WEBWS_BUILD_TIME__ !== 'undefined' ? __WEBWS_BUILD_TIME__ : new Date().toISOString(),
  }
  try {
    const res = await fetch('/__webws_version', { cache: 'no-store' })
    if (!res.ok) return fallback
    const ct = res.headers.get('content-type') || ''
    if (!ct.includes('application/json')) return fallback
    const data: any = await res.json()
    if (data && typeof data.version === 'string' && typeof data.build === 'string') {
      return { version: data.version, build: data.build }
    }
  } catch {
    // ignore and use compiled-in values
  }
  return fallback
}
