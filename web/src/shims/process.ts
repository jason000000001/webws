// Minimal browser `process` shim.
// Important: versions.node = null makes Baileys' isNodeRuntime() return false,
// selecting its web-standard fetch-based upload path.
const proc: any = {
  env: { NODE_ENV: 'production' },
  argv: ['browser'],
  browser: true,
  versions: { node: null as any },
  platform: 'browser',
  arch: 'wasm',
  pid: 1,
  title: 'browser',
  nextTick(fn: (...a: any[]) => void, ...args: any[]) {
    queueMicrotask(() => fn(...args))
  },
  emitWarning(w?: any) {
    if (w) console.warn(typeof w === 'string' ? w : w.message || w)
  },
  cwd() {
    return '/'
  },
  chdir() {},
  uptime() {
    return (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000
  },
  hrtime: Object.assign(
    (prev?: [number, number]): [number, number] => {
      const ms = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const s = Math.floor(ms / 1000)
      const ns = Math.floor((ms % 1000) * 1e6)
      if (prev) return [s - prev[0], ns - prev[1]]
      return [s, ns]
    },
    {
      bigint() {
        const ms = typeof performance !== 'undefined' ? performance.now() : Date.now()
        return BigInt(Math.floor(ms * 1e6))
      },
    },
  ),
  memoryUsage: () => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0 }),
  on() {
    return proc
  },
  once() {
    return proc
  },
  off() {
    return proc
  },
  addListener() {
    return proc
  },
  removeListener() {
    return proc
  },
  emit() {
    return false
  },
  binding() {
    return {}
  },
  stdout: typeof console !== 'undefined' ? console : undefined,
  stderr: typeof console !== 'undefined' ? console : undefined,
}

export default proc
