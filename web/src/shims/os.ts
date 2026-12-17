// Shim for Node's `os`
export function tmpdir(): string {
  return '/tmp'
}
export function platform(): string {
  return 'browser'
}
export function release(): string {
  return ''
}
export function type(): string {
  return 'Browser'
}
export function hostname(): string {
  return 'browser'
}
export function homedir(): string {
  return '/home'
}
export function cpus(): any[] {
  return []
}
export function totalmem(): number {
  return 0
}
export function freemem(): number {
  return 0
}
export function EOL(): string {
  return '\n'
}
export const constants = {}
export default { tmpdir, platform, release, type, hostname, homedir, cpus, totalmem, freemem, EOL, constants }
