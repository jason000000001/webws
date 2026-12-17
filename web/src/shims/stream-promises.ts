// Shim for `stream/promises`
import { pipeline as cbPipeline, finished as cbFinished } from 'stream'
import type { Readable, Writable } from 'stream'

export function pipeline(...args: any[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const streams = args.filter((a) => a != null && typeof a === 'object' && !Array.isArray(a))
    const cb = (err: Error | null | undefined) => (err ? reject(err) : resolve())
    ;(cbPipeline as any)(...streams, cb)
  })
}

export function finished(stream: Readable | Writable): Promise<void> {
  return new Promise((resolve, reject) => {
    ;(cbFinished as any)(stream, (err: Error | null | undefined) => (err ? reject(err) : resolve()))
  })
}

export default { pipeline, finished }
