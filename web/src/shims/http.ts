// Minimal shim for Node's `http` and `https`.
// Baileys only uses these when running under Node (uploadWithNodeHttp) or when
// a custom agent is provided. In the browser we use fetch-based paths, so these
// stubs just satisfy imports.
export function request(..._args: any[]): any {
  throw new Error('node:http is not available in browser mode (use fetch paths)')
}
export function get(...args: any[]): any {
  return request(...args)
}
export const Agent = class {}
export const globalAgent = new Agent()
export default { request, get, Agent, globalAgent }
