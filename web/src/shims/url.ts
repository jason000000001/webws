// Shim for Node's `url` – the browser has URL/URLSearchParams globally.
export const URL = globalThis.URL
export const URLSearchParams = globalThis.URLSearchParams
export function fileURLToPath(url: string | URL): string {
  const u = typeof url === 'string' ? new URL(url) : url
  return decodeURIComponent(u.pathname)
}
export function pathToFileURL(p: string): URL {
  return new URL('file://' + (p.startsWith('/') ? p : '/' + p))
}
export function format(u: any): string {
  if (typeof u === 'string') return u
  return u?.href ?? String(u)
}
export default { URL, URLSearchParams, fileURLToPath, pathToFileURL, format }
