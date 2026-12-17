// Helpers to determine whether the current account may send messages in a group
// (announcement-only groups / no longer a participant).

import type { GroupDTO, GroupParticipantDTO, MeInfo } from './types'
import { jidNormalize, jidUser } from './normalize'

export type GroupSendRestriction = { reason: 'announce' } | { reason: 'not_member' } | { reason: 'forbidden' } | null

function digitsOf(v?: string | null): string {
  return String(v || '').replace(/\D/g, '')
}

export function findMyParticipant(group: GroupDTO | undefined, me: MeInfo | null | undefined): GroupParticipantDTO | undefined {
  if (!group || !me) return undefined
  const meJids = new Set<string>()
  if (me.jid) meJids.add(jidNormalize(me.jid))
  if (me.lid) meJids.add(jidNormalize(me.lid))
  const meUsers = new Set<string>()
  if (me.phone) meUsers.add(digitsOf(me.phone))
  if (me.jid) {
    meUsers.add(jidUser(me.jid))
    meUsers.add(digitsOf(jidUser(me.jid)))
  }
  if (me.lid) meUsers.add(jidUser(me.lid))
  return group.participants?.find((p) => {
    if (p.jid && meJids.has(jidNormalize(p.jid))) return true
    if (p.lid && meJids.has(jidNormalize(p.lid))) return true
    const pj = p.jid ? jidUser(p.jid) : ''
    const pl = p.lid ? jidUser(p.lid) : ''
    const pp = digitsOf(p.phone)
    if (pj && (meUsers.has(pj) || meUsers.has(digitsOf(pj)))) return true
    if (pl && meUsers.has(pl)) return true
    if (pp && meUsers.has(pp)) return true
    return false
  })
}

export function isGroupAdmin(group: GroupDTO | undefined, me: MeInfo | null | undefined): boolean {
  if (!group || !me) return false
  const my = findMyParticipant(group, me)
  if (my && (my.admin === 'admin' || my.admin === 'superadmin')) return true
  // group owner is effectively an admin even if the participant row lacks the flag
  if (group.owner) {
    const owner = jidNormalize(group.owner)
    if (owner && ((me.jid && jidNormalize(me.jid) === owner) || (me.lid && jidNormalize(me.lid) === owner))) return true
    const ownerUser = jidUser(owner)
    if (ownerUser && ((me.jid && jidUser(me.jid) === ownerUser) || (me.phone && digitsOf(me.phone) === digitsOf(ownerUser)))) return true
  }
  return false
}

/** null means the current account can send messages in this group. */
export function getGroupSendRestriction(group: GroupDTO | undefined, me: MeInfo | null | undefined): GroupSendRestriction {
  if (!group) return null
  const hasMe = !!(me && (me.jid || me.lid || me.phone))
  const my = findMyParticipant(group, me)
  if (hasMe && group.participants && group.participants.length > 0 && !my && !isGroupAdmin(group, me)) {
    return { reason: 'not_member' }
  }
  if (group.announce && !isGroupAdmin(group, me)) {
    return { reason: 'announce' }
  }
  if (group.sendForbidden) {
    return { reason: 'forbidden' }
  }
  return null
}
