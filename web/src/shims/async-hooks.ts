// Browser shim for `async_hooks` (AsyncLocalStorage).
//
// Baileys wraps its signal key store with transaction capability that relies on
// AsyncLocalStorage to route key reads/writes inside an open transaction. The
// browser has no async_hooks, so we emulate the propagation part:
//  - a global "current context" map holds each AsyncLocalStorage instance's store
//  - `run()` executes the callback synchronously with the context set (so the
//    first synchronous segment and everything it calls sees it)
//  - Promise.prototype.then / timers / microtasks are patched to capture the
//    context at callback registration and restore it around the callback.
//
// For this to cover `await`, the dependency code that uses transactions
// (Baileys / libsignal / baileys-core) is transpiled so async/await lowers to
// promise chains (see vite.config.ts). Native async functions in our own app
// code are fine as long as they don't await *inside* a transaction callback.

const g = globalThis as any
const STATE_KEY = '__webwsAsyncCtxState'

interface CtxState {
  current: Map<any, any>
  installed: boolean
}

const state: CtxState =
  g[STATE_KEY] ||
  (g[STATE_KEY] = {
    current: new Map<any, any>(),
    installed: false,
  })

function bindCallback(fn: any, captured: Map<any, any>) {
  if (typeof fn !== 'function') return fn
  return function (this: any, ...args: any[]) {
    const saved = state.current
    state.current = captured
    try {
      return fn.apply(this, args)
    } finally {
      state.current = saved
    }
  }
}

function installPatches() {
  if (state.installed) return
  state.installed = true

  // Promise.prototype.then: the backbone of context propagation for
  // transpiled async/await (esbuild's __async helper chains through
  // Promise.resolve(x).then(fulfilled, rejected)).
  const origThen = Promise.prototype.then
  Promise.prototype.then = function (this: any, onFulfilled: any, onRejected: any) {
    const captured = state.current
    if (!captured || captured.size === 0) {
      return origThen.call(this, onFulfilled, onRejected)
    }
    return origThen.call(this, bindCallback(onFulfilled, captured), bindCallback(onRejected, captured))
  } as any

  // Timers / microtasks: capture context at scheduling time.
  const wrapTimer = (name: string) => {
    const orig = g[name]
    if (typeof orig !== 'function') return
    g[name] = function (cb: any, ...rest: any[]) {
      if (typeof cb === 'function') {
        const captured = state.current
        if (captured && captured.size > 0) cb = bindCallback(cb, captured)
      }
      return orig.call(g, cb, ...rest)
    }
  }
  wrapTimer('setTimeout')
  wrapTimer('setInterval')
  wrapTimer('setImmediate')
  wrapTimer('queueMicrotask')
  wrapTimer('requestAnimationFrame')
}

installPatches()

export class AsyncLocalStorageShim<T = any> {
  getStore(): T | undefined {
    return state.current.get(this)
  }

  run<R>(store: T, fn: (...args: any[]) => R, ...args: any[]): R {
    if (typeof fn !== 'function') throw new TypeError('The "callback" argument must be of type function')
    const next = new Map(state.current)
    if (store === undefined) next.delete(this)
    else next.set(this, store)
    const saved = state.current
    state.current = next
    try {
      return fn(...args)
    } finally {
      state.current = saved
    }
  }

  enterWith(store: T): void {
    const next = new Map(state.current)
    if (store === undefined) next.delete(this)
    else next.set(this, store)
    state.current = next
  }

  disable(): void {
    const next = new Map(state.current)
    next.delete(this)
    state.current = next
  }

  exit<R>(fn: (...args: any[]) => R, ...args: any[]): R {
    const next = new Map(state.current)
    next.delete(this)
    const saved = state.current
    state.current = next
    try {
      return fn(...args)
    } finally {
      state.current = saved
    }
  }

  static snapshot() {
    const captured = state.current
    return <R>(fn: (...args: any[]) => R, ...args: any[]): R => {
      const saved = state.current
      state.current = captured
      try {
        return fn(...args)
      } finally {
        state.current = saved
      }
    }
  }
}

export const AsyncLocalStorage = AsyncLocalStorageShim
export const AsyncResource = class {
  constructor() {}
  runInAsyncScope<R>(fn: (...args: any[]) => R, _thisArg?: any, ...args: any[]): R {
    return fn(...args)
  }
}
export default { AsyncLocalStorage: AsyncLocalStorageShim, AsyncResource, AsyncLocalStorageShim }
