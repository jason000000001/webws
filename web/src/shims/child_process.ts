// Minimal shim for `child_process`.
// Baileys only shells out to ffmpeg for video thumbnails (we pass dimensions
// and thumbnails from the browser instead), so this stub is just a safety net.
// baileys-voip calls `spawn` for FFmpeg-based media resources, which we never
// create in the browser (call audio/video comes from WebCodecs and Web Audio).
import { EventEmitter } from 'events'
import { PassThrough } from './stream'

export function execFile(file: string, args: string[], options: any, callback?: any): void {
  const cb = typeof options === 'function' ? options : callback
  queueMicrotask(() => {
    if (typeof cb === 'function') cb(new Error(`${file} is not available in browser`), '', '')
  })
}
export function exec(...args: any[]): void {
  return (execFile as any)(...args)
}

/** A child process that fails asynchronously, like a missing binary would. */
export function spawn(file: string): any {
  const child: any = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  child.pid = undefined
  child.exitCode = 1
  child.killed = false
  child.kill = () => {
    child.killed = true
    return true
  }
  queueMicrotask(() => {
    child.emit('error', new Error(`${file} is not available in browser`))
    child.emit('close', 1, null)
  })
  return child
}

export default { execFile, exec, spawn }
