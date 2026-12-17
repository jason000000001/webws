// Minimal shim for Node's `net` (only used by Baileys link-preview helpers)
export function isIP(input: string): number {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(input)) return 4
  if (input.includes(':')) return 6
  return 0
}
export function isIPv4(input: string): boolean {
  return isIP(input) === 4
}
export function isIPv6(input: string): boolean {
  return isIP(input) === 6
}
export class BlockList {
  private rules: Array<{ subnet: string; type: 'ipv4' | 'ipv6'; prefix: number }> = []
  addSubnet(net: any, prefix: number, type?: string) {
    const addr = typeof net === 'string' ? net : String(net)
    this.rules.push({ subnet: addr, type: (type as any) || 'ipv4', prefix })
  }
  check(_ip: string, _type?: string) {
    return false
  }
  get rulesList() {
    return this.rules
  }
}
export default { isIP, isIPv4, isIPv6, BlockList }
