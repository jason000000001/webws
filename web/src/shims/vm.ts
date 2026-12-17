// Minimal shim for `vm` (used by asn1.js internals of crypto-browserify)
export function runInThisContext(code: string, _options?: any): any {
  // eslint-disable-next-line no-eval
  return (0, eval)(code)
}
export function runInNewContext(code: string, sandbox?: any, _options?: any): any {
  if (!sandbox) return runInThisContext(code)
  const keys = Object.keys(sandbox)
  const fn = new Function(...keys, `return (${code})`)
  return fn(...keys.map((k) => sandbox[k]))
}
export default { runInThisContext, runInNewContext }
