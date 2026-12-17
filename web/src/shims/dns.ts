// Minimal shim for `dns` (only used by Baileys link-preview helpers)
export function lookup(hostname: string, options: any, callback?: any): void {
  const cb = typeof options === 'function' ? options : callback
  const all = typeof options === 'object' && options?.all
  if (typeof cb === 'function') {
    queueMicrotask(() => cb(null, all ? [{ address: '0.0.0.0', family: 4 }] : '0.0.0.0', 4))
  }
}
export const promises = {
  async lookup(_hostname: string, options?: any) {
    return options?.all ? [{ address: '0.0.0.0', family: 4 }] : { address: '0.0.0.0', family: 4 }
  },
}
export default { lookup, promises }
