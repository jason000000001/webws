// Browser shim for the `ws` package.
// Baileys' WebSocketClient expects the Node-style ws API (EventEmitter, send
// with callback, removeAllListeners, etc). This wraps the native browser
// WebSocket and exposes that surface.
import { EventEmitter } from 'events'
import { Buffer } from 'buffer'

const CONNECTING = 0
const OPEN = 1
const CLOSING = 2
const CLOSED = 3

export default class BrowserWebSocket extends EventEmitter {
  static CONNECTING = CONNECTING
  static OPEN = OPEN
  static CLOSING = CLOSING
  static CLOSED = CLOSED

  readyState = CONNECTING
  binaryType = 'arraybuffer'
  url: string
  onListenerError?: (err: any, event: any) => void
  private native: WebSocket

  constructor(url: string | URL, _options?: any) {
    super({ captureRejections: true } as any)
    this.url = String(url)
    const native = new WebSocket(this.url)
    native.binaryType = 'arraybuffer'
    this.native = native

    native.onopen = () => {
      this.readyState = OPEN
      this.emit('open')
    }
    native.onmessage = (ev: MessageEvent) => {
      const data: any = ev.data
      let buf: Buffer
      if (data instanceof ArrayBuffer) {
        buf = Buffer.from(new Uint8Array(data))
      } else if (ArrayBuffer.isView(data)) {
        buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      } else if (typeof data === 'string') {
        buf = Buffer.from(data)
      } else {
        // Blob (should not happen with binaryType=arraybuffer)
        buf = Buffer.alloc(0)
        ;(data as Blob).arrayBuffer().then((ab) => this.emit('message', Buffer.from(new Uint8Array(ab)))).catch(() => {})
        return
      }
      this.emit('message', buf)
    }
    native.onclose = (ev: CloseEvent) => {
      this.readyState = CLOSED
      this.emit('close', ev.code, ev.reason)
    }
    native.onerror = () => {
      this.emit('error', new Error('WebSocket connection error'))
    }
  }

  get isOpen() {
    return this.readyState === OPEN
  }
  get isClosed() {
    return this.readyState === CLOSED
  }
  get isClosing() {
    return this.readyState === CLOSING
  }
  get isConnecting() {
    return this.readyState === CONNECTING
  }

  send(data: any, cb?: (err?: Error) => void): boolean {
    if (this.readyState !== OPEN) {
      cb?.(new Error('WebSocket is not open'))
      return false
    }
    try {
      if (ArrayBuffer.isView(data)) {
        // Copy into a plain Uint8Array view the native socket can send
        const bytes = new Uint8Array(data.byteLength)
        bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
        this.native.send(bytes)
      } else {
        this.native.send(data)
      }
      cb?.()
      return true
    } catch (err) {
      cb?.(err as Error)
      return false
    }
  }

  close() {
    if (this.readyState === CONNECTING || this.readyState === OPEN) {
      this.readyState = CLOSING
      try {
        this.native.close()
      } catch {
        // ignore
      }
    }
  }

  terminate() {
    this.close()
  }

  removeAllListeners(event?: string | symbol) {
    return super.removeAllListeners(event as any)
  }

  setMaxListeners(n: number) {
    super.setMaxListeners(n)
    return this
  }
}

export { BrowserWebSocket }
