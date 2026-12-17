// Browser shim for `stream`: readable-stream@4 with a working WHATWG
// Readable/Writable adapter. readable-stream's browser build leaves
// `Readable.fromWeb` unbacked (lazyWebStreams() returns {}), which breaks
// Baileys' media/history downloads (`Readable.fromWeb(response.body)`).
import RS from 'readable-stream'
import { Buffer } from 'buffer'

const base: any = RS
export const Readable: any = base.Readable ?? base
export const Writable: any = base.Writable
export const Duplex: any = base.Duplex
export const Transform: any = base.Transform
export const PassThrough: any = base.PassThrough
export const Stream: any = base.Stream ?? base
export const pipeline: any = base.pipeline
export const finished: any = base.finished
export const destroy: any = base.destroy
export const compose: any = base.compose
export const addAbortSignal: any = base.addAbortSignal
export const isDisturbed: any = base.isDisturbed
export const isErrored: any = base.isErrored
export const isReadable: any = base.isReadable
export const _isUint8Array: any = base._isUint8Array
export const _uint8ArrayToBuffer: any = base._uint8ArrayToBuffer
export const promises: any = base.promises

function toBuffer(chunk: any): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  if (typeof chunk === 'string') return Buffer.from(chunk)
  if (chunk instanceof ArrayBuffer) return Buffer.from(new Uint8Array(chunk))
  return Buffer.from(String(chunk))
}

function makeReadable(readableStream: any, options?: any): any {
  const reader = readableStream.getReader()
  let closed = false
  return new Readable({
    ...(options || {}),
    read() {
      reader.read().then(
        ({ done, value }: any) => {
          if (done) {
            closed = true
            this.push(null)
          } else {
            this.push(toBuffer(value))
          }
        },
        (err: any) => this.destroy(err),
      )
    },
    destroy(err: any, cb: (e?: any) => void) {
      if (!closed) {
        closed = true
        try {
          void Promise.resolve(reader.cancel(err)).catch(() => {})
        } catch {
          // ignore
        }
      }
      cb(err)
    },
  })
}

function makeWritable(writableStream: any, options?: any): any {
  const writer = writableStream.getWriter()
  let closed = false
  return new Writable({
    ...(options || {}),
    write(chunk: any, _enc: any, cb: (e?: any) => void) {
      writer.write(toBuffer(chunk)).then(
        () => cb(),
        (err: any) => cb(err),
      )
    },
    final(cb: (e?: any) => void) {
      closed = true
      writer.close().then(
        () => cb(),
        (err: any) => cb(err),
      )
    },
    destroy(err: any, cb: (e?: any) => void) {
      if (!closed) {
        closed = true
        try {
          void Promise.resolve(writer.abort(err)).catch(() => {})
        } catch {
          // ignore
        }
      }
      cb(err)
    },
  })
}

Readable.fromWeb = function fromWeb(readableStream: any, options?: any) {
  return makeReadable(readableStream, options)
}

Writable.fromWeb = function fromWeb(writableStream: any, options?: any) {
  return makeWritable(writableStream, options)
}

Duplex.fromWeb = function fromWeb(pair: any, options?: any) {
  if (!(pair && pair.readable && pair.writable)) {
    return base.Duplex.fromWeb ? base.Duplex.fromWeb(pair, options) : undefined
  }
  const r = makeReadable(pair.readable, options)
  const w = makeWritable(pair.writable, options)
  const d: any = new Duplex({
    ...(options || {}),
    read() {
      r.resume()
    },
    write(chunk: any, enc: any, cb: any) {
      w.write(chunk, enc, cb)
    },
    final(cb: any) {
      w.end(cb)
    },
    destroy(err: any, cb: any) {
      r.destroy(err)
      w.destroy(err)
      cb(err)
    },
  })
  r.on('data', (chunk: any) => {
    if (!d.push(chunk)) r.pause()
  })
  r.on('end', () => d.push(null))
  r.on('error', (err: any) => d.destroy(err))
  return d
}

// Readable.toWeb backed by the stream's async iterator (pull-driven, so it
// works reliably with fetch upload bodies and Response bodies in browsers).
if (typeof ReadableStream !== 'undefined') {
  Readable.toWeb = function toWeb(readable: any) {
    const iterator = typeof readable?.[Symbol.asyncIterator] === 'function' ? readable[Symbol.asyncIterator]() : null
    if (iterator) {
      return new ReadableStream({
        async pull(controller) {
          try {
            const { value, done } = await iterator.next()
            if (done) {
              controller.close()
              return
            }
            const buf = toBuffer(value)
            // copy so the chunk doesn't alias a shared buffer
            const copy = new Uint8Array(buf.length)
            copy.set(buf)
            controller.enqueue(copy)
          } catch (err) {
            try {
              controller.error(err)
            } catch {
              // ignore
            }
          }
        },
        async cancel(reason) {
          try {
            if (typeof iterator.return === 'function') await iterator.return(reason)
            else readable.destroy?.(reason)
          } catch {
            // ignore
          }
        },
      })
    }
    return new ReadableStream({
      start(controller) {
        let done = false
        readable.on('data', (chunk: any) => {
          if (done) return
          const buf = toBuffer(chunk)
          const copy = new Uint8Array(buf.length)
          copy.set(buf)
          controller.enqueue(copy)
        })
        readable.on('end', () => {
          done = true
          try {
            controller.close()
          } catch {
            // ignore
          }
        })
        readable.on('error', (err: any) => {
          done = true
          try {
            controller.error(err)
          } catch {
            // ignore
          }
        })
      },
      cancel() {
        readable.destroy?.()
      },
    })
  }
  Writable.toWeb = function toWeb(writable: any) {
    return new WritableStream({
      write(chunk: any) {
        return new Promise<void>((resolve, reject) => {
          writable.write(chunk, (err: any) => (err ? reject(err) : resolve()))
        })
      },
      close() {
        return new Promise<void>((resolve, reject) => {
          writable.end((err: any) => (err ? reject(err) : resolve()))
        })
      },
      abort(reason: any) {
        writable.destroy?.(reason)
      },
    })
  }
}

export default base
