// Minimal shim for `child_process`.
// Baileys only shells out to ffmpeg for video thumbnails (we pass dimensions
// and thumbnails from the browser instead), so this stub is just a safety net.
export function execFile(file: string, args: string[], options: any, callback?: any): void {
  const cb = typeof options === 'function' ? options : callback
  queueMicrotask(() => {
    if (typeof cb === 'function') cb(new Error(`${file} is not available in browser`), '', '')
  })
}
export function exec(...args: any[]): void {
  return (execFile as any)(...args)
}
export default { execFile, exec }
