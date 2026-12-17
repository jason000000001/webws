// Pure functions that turn Baileys WAMessage protobuf objects into the
// normalized MessageContent / previews used by the local database and UI.

import type { ContactCardInfo, EventInfo, LocationInfo, MediaInfo, MessageContent, MessagePreview, PollInfo, QuotedInfo } from './types'

const JID_USER = /^(\d+)/

export function jidNormalize(jid?: string | null): string {
  if (!jid) return ''
  const idx = jid.indexOf('@')
  if (idx < 0) return jid
  const user = jid.slice(0, idx).split(':')[0]
  let server = jid.slice(idx + 1)
  if (server === 'c.us') server = 's.whatsapp.net'
  return `${user}@${server}`
}

export function jidIsGroup(jid?: string | null): boolean {
  return !!jid && jid.endsWith('@g.us')
}
export function jidIsStatus(jid?: string | null): boolean {
  return jid === 'status@broadcast'
}
export function jidIsNewsletter(jid?: string | null): boolean {
  return !!jid && jid.endsWith('@newsletter')
}
export function jidIsBroadcast(jid?: string | null): boolean {
  return !!jid && jid.endsWith('@broadcast')
}
export function jidIsLid(jid?: string | null): boolean {
  return !!jid && jid.endsWith('@lid')
}
export function jidIsPn(jid?: string | null): boolean {
  return !!jid && jid.endsWith('@s.whatsapp.net')
}
export function jidUser(jid?: string | null): string {
  if (!jid) return ''
  const idx = jid.indexOf('@')
  return (idx < 0 ? jid : jid.slice(0, idx)).split(':')[0]
}

export function jidToPhone(jid?: string | null): string | undefined {
  if (!jid) return undefined
  if (jidIsPn(jid) || jid.endsWith('@c.us')) return jidUser(jid)
  return undefined
}

export function formatPhone(phone?: string | null): string {
  if (!phone) return ''
  const digits = phone.replace(/\D/g, '')
  if (!digits) return phone
  return `+${digits}`
}

export function toNumber(v: any): number {
  if (v === null || v === undefined) return 0
  if (typeof v === 'number') return v
  if (typeof v === 'bigint') return Number(v)
  if (typeof v === 'string') return Number(v) || 0
  if (typeof v === 'object') {
    if (typeof v.toNumber === 'function') return v.toNumber()
    if (typeof v.low === 'number') {
      const high = typeof v.high === 'number' ? v.high : 0
      const unsigned = v.unsigned
      if (unsigned) return (high >>> 0) * 4294967296 + (v.low >>> 0)
      return high * 4294967296 + (v.low >>> 0)
    }
    if (typeof v.toString === 'function') return Number(v.toString()) || 0
  }
  return 0
}

function bytesToBase64(bytes: any): string {
  if (!bytes) return ''
  if (typeof bytes === 'string') {
    if (bytes.startsWith('data:')) return bytes.split(',')[1] || ''
    return bytes
  }
  const u8: Uint8Array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < u8.length; i += chunk) {
    binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk) as any)
  }
  return btoa(binary)
}

export function bytesToDataUrl(bytes: any, mime = 'image/jpeg'): string | undefined {
  if (!bytes) return undefined
  if (typeof bytes === 'string' && bytes.startsWith('data:')) return bytes
  const b64 = bytesToBase64(bytes)
  return b64 ? `data:${mime};base64,${b64}` : undefined
}

export function parseVcardPhone(vcard?: string): string | undefined {
  if (!vcard) return undefined
  const m = vcard.match(/TEL[^:\r\n]*:([+\d\s\-()]+)/i)
  if (!m) return undefined
  return m[1].replace(/[^\d+]/g, '')
}

export function parseVcardName(vcard?: string, fallback?: string): string | undefined {
  if (fallback) return fallback
  if (!vcard) return undefined
  const m = vcard.match(/FN[^:\r\n]*:(.+)/i)
  return m ? m[1].trim() : undefined
}

export function unwrapContent(input: any): { inner: any; viewOnce: boolean; ephemeral?: number } {
  let cur = input
  let viewOnce = false
  let ephemeral: number | undefined
  for (let i = 0; i < 8 && cur && typeof cur === 'object'; i++) {
    if (cur.ephemeralMessage?.message) {
      cur = cur.ephemeralMessage.message
      continue
    }
    if (cur.viewOnceMessage?.message) {
      viewOnce = true
      cur = cur.viewOnceMessage.message
      continue
    }
    if (cur.viewOnceMessageV2?.message) {
      viewOnce = true
      cur = cur.viewOnceMessageV2.message
      continue
    }
    if (cur.viewOnceMessageV2Extension?.message) {
      viewOnce = true
      cur = cur.viewOnceMessageV2Extension.message
      continue
    }
    if (cur.documentWithCaptionMessage?.message) {
      cur = cur.documentWithCaptionMessage.message
      continue
    }
    if (cur.deviceSentMessage?.message) {
      cur = cur.deviceSentMessage.message
      continue
    }
    if (cur.editedMessage?.message) {
      cur = cur.editedMessage.message
      continue
    }
    if (cur.groupStatusMessageV2?.message) {
      cur = cur.groupStatusMessageV2.message
      continue
    }
    if (cur.groupStatusMessage?.message) {
      cur = cur.groupStatusMessage.message
      continue
    }
    break
  }
  const ci = cur?.messageContextInfo || input?.messageContextInfo
  ephemeral = toNumber(ci?.expiration) || undefined
  return { inner: cur, viewOnce, ephemeral }
}

function findContentType(inner: any): string | undefined {
  if (!inner || typeof inner !== 'object') return undefined
  for (const k of Object.keys(inner)) {
    if ((k === 'conversation' || k.includes('Message')) && k !== 'senderKeyDistributionMessage' && k !== 'messageContextInfo') {
      const v = inner[k]
      if (v !== null && v !== undefined) return k
    }
  }
  return undefined
}

function previewFromContent(c: MessageContent): MessagePreview {
  return {
    type: c.type,
    text: c.text,
    mediaKind: c.media?.kind,
    pollName: c.poll?.name,
    contactName: c.contacts?.[0]?.displayName,
    fileName: c.media?.fileName,
    locationName: c.location?.name || c.location?.address,
  }
}

function quotedFromContext(ci: any): QuotedInfo | undefined {
  if (!ci?.quotedMessage) return undefined
  try {
    const parsed = parseContentRaw(ci.quotedMessage, { skipQuoted: true })
    return {
      chatJid: ci.remoteJid || undefined,
      msgId: ci.stanzaId || undefined,
      sender: ci.participant || ci.remoteJid || undefined,
      preview: previewFromContent(parsed.content),
    }
  } catch {
    return undefined
  }
}

interface ParseOpts {
  skipQuoted?: boolean
}

function parseContentRaw(input: any, opts: ParseOpts = {}): { content: MessageContent; text: string; mediaKey?: any } {
  const { inner, viewOnce, ephemeral } = unwrapContent(input)
  const rawType = findContentType(inner)
  const content: MessageContent = { type: 'unknown', rawType: rawType || undefined }
  let text = ''

  if (!inner || !rawType) {
    content.type = 'unknown'
    return { content, text }
  }

  const type = rawType
  const m = inner[type]
  const ci = m?.contextInfo || inner.messageContextInfo || undefined

  // shared context fields
  if (ci && !opts.skipQuoted) {
    if (ci.mentionedJid?.length) content.mentions = ci.mentionedJid.map((j: string) => jidNormalize(j))
    const quoted = quotedFromContext(ci)
    if (quoted) content.quoted = quoted
    if (ci.isForwarded || toNumber(ci.forwardingScore) > 0) content.forwarded = true
  } else if (ci?.mentionedJid?.length) {
    content.mentions = ci.mentionedJid.map((j: string) => jidNormalize(j))
  }
  if (viewOnce) content.viewOnce = true
  if (ephemeral) content.ephemeral = ephemeral

  switch (type) {
    case 'conversation': {
      content.type = 'text'
      text = typeof inner.conversation === 'string' ? inner.conversation : ''
      content.text = text
      break
    }
    case 'extendedTextMessage': {
      content.type = 'text'
      text = m.text || ''
      content.text = text
      if (m.title || m.description || m.canonicalUrl || m.matchedText) {
        content.linkPreview = {
          title: m.title || undefined,
          description: m.description || undefined,
          url: m.canonicalUrl || m.matchedText || undefined,
          thumb: bytesToDataUrl(m.jpegThumbnail),
        }
      }
      break
    }
    case 'imageMessage': {
      content.type = 'image'
      const media: MediaInfo = {
        kind: 'image',
        mimetype: m.mimetype || undefined,
        caption: m.caption || undefined,
        width: toNumber(m.width) || undefined,
        height: toNumber(m.height) || undefined,
        fileSize: toNumber(m.fileLength) || undefined,
        thumb: bytesToDataUrl(m.jpegThumbnail),
        viewOnce: viewOnce || undefined,
      }
      content.media = media
      text = m.caption || ''
      content.text = text
      break
    }
    case 'videoMessage': {
      const isGif = !!m.gifPlayback
      content.type = 'video'
      content.media = {
        kind: 'video',
        mimetype: m.mimetype || undefined,
        caption: m.caption || undefined,
        width: toNumber(m.width) || undefined,
        height: toNumber(m.height) || undefined,
        seconds: toNumber(m.seconds) || undefined,
        fileSize: toNumber(m.fileLength) || undefined,
        thumb: bytesToDataUrl(m.jpegThumbnail),
        isGif: isGif || undefined,
        viewOnce: viewOnce || undefined,
      }
      text = m.caption || (isGif ? 'GIF' : '')
      content.text = text
      break
    }
    case 'audioMessage': {
      const isPtt = !!m.ptt
      content.type = isPtt ? 'ptt' : 'audio'
      content.media = {
        kind: isPtt ? 'ptt' : 'audio',
        mimetype: m.mimetype || undefined,
        seconds: toNumber(m.seconds) || undefined,
        fileSize: toNumber(m.fileLength) || undefined,
        isPtt: isPtt || undefined,
        viewOnce: viewOnce || undefined,
      }
      break
    }
    case 'documentMessage': {
      content.type = 'document'
      content.media = {
        kind: 'document',
        mimetype: m.mimetype || undefined,
        fileName: m.fileName || m.title || 'document',
        caption: m.caption || undefined,
        fileSize: toNumber(m.fileLength) || undefined,
        pageCount: toNumber(m.pageCount) || undefined,
        thumb: bytesToDataUrl(m.jpegThumbnail),
        viewOnce: viewOnce || undefined,
      }
      text = m.caption || m.fileName || ''
      content.text = text
      break
    }
    case 'stickerMessage': {
      content.type = 'sticker'
      content.media = {
        kind: 'sticker',
        mimetype: m.mimetype || 'image/webp',
        width: toNumber(m.width) || undefined,
        height: toNumber(m.height) || undefined,
        fileSize: toNumber(m.fileLength) || undefined,
        isAnimated: m.isAnimated || undefined,
        viewOnce: viewOnce || undefined,
      }
      break
    }
    case 'locationMessage': {
      content.type = 'location'
      const loc: LocationInfo = {
        lat: Number(m.degreesLatitude) || 0,
        lng: Number(m.degreesLongitude) || 0,
        name: m.name || undefined,
        address: m.address || undefined,
        caption: m.comment || m.caption || undefined,
      }
      content.location = loc
      text = loc.name || loc.address || loc.caption || ''
      content.text = text
      break
    }
    case 'liveLocationMessage': {
      content.type = 'live_location'
      const loc: LocationInfo = {
        lat: Number(m.degreesLatitude) || 0,
        lng: Number(m.degreesLongitude) || 0,
        caption: m.caption || undefined,
        accuracy: toNumber(m.accuracyInMeters) || undefined,
        isLive: true,
      }
      content.location = loc
      text = loc.caption || ''
      content.text = text
      break
    }
    case 'contactMessage': {
      content.type = 'contact'
      const card: ContactCardInfo = {
        displayName: m.displayName || undefined,
        vcard: m.vcard || undefined,
        phone: parseVcardPhone(m.vcard),
      }
      content.contacts = [card]
      text = card.displayName || card.phone || ''
      content.text = text
      break
    }
    case 'contactsArrayMessage': {
      content.type = 'contacts'
      const cards: ContactCardInfo[] = (m.contacts || []).map((c: any) => ({
        displayName: c.displayName || undefined,
        vcard: c.vcard || undefined,
        phone: parseVcardPhone(c.vcard),
      }))
      content.contacts = cards
      text = cards.map((c) => c.displayName || c.phone || '').filter(Boolean).join(', ')
      content.text = text
      break
    }
    case 'pollCreationMessage':
    case 'pollCreationMessageV2':
    case 'pollCreationMessageV3': {
      content.type = 'poll'
      const poll: PollInfo = {
        name: m.name || '',
        options: (m.options || []).map((o: any) => o.optionName || ''),
        selectableCount: toNumber(m.selectableOptionsCount) || 1,
      }
      content.poll = poll
      text = poll.name
      content.text = text
      break
    }
    case 'eventMessage': {
      content.type = 'event'
      const ev: EventInfo = {
        name: m.name || '',
        description: m.description || undefined,
        startTime: toNumber(m.startTime) || undefined,
        endTime: toNumber(m.endTime) || undefined,
        locationName: m.location?.name || undefined,
        address: m.location?.address || undefined,
        isCancelled: m.isCanceled || undefined,
        call: m.call || undefined,
      }
      content.event = ev
      text = ev.name
      content.text = text
      break
    }
    case 'groupInviteMessage': {
      content.type = 'group_invite'
      content.groupInvite = {
        jid: m.groupJid || undefined,
        subject: m.groupName || undefined,
        code: m.inviteCode || undefined,
        text: m.caption || undefined,
      }
      text = m.groupName || ''
      content.text = text
      break
    }
    case 'productMessage': {
      content.type = 'product'
      const p = m.product?.productSnapshot || {}
      content.product = {
        title: p.title || undefined,
        description: p.description || undefined,
        price: p.priceAmount1000 ? String(Number(p.priceAmount1000) / 1000) : undefined,
        currency: p.currencyCode || undefined,
        image: bytesToDataUrl(p.productImage?.jpegThumbnail),
      }
      text = p.title || ''
      content.text = text
      break
    }
    case 'orderMessage': {
      content.type = 'order'
      text = `${m.orderTitle || 'Order'}${m.itemCount ? ` · ${m.itemCount} item(s)` : ''}`
      content.text = text
      break
    }
    case 'buttonsMessage': {
      content.type = 'buttons'
      content.text = m.contentText || m.text || m.headerText || ''
      content.title = m.headerText || undefined
      content.footer = m.footerText || undefined
      content.buttons = (m.buttons || []).map((b: any) => ({ text: b.buttonText?.displayText || '', id: b.buttonId }))
      text = content.text || ''
      break
    }
    case 'buttonsResponseMessage': {
      content.type = 'text'
      text = m.selectedDisplayText || m.selectedButtonId || ''
      content.text = text
      break
    }
    case 'listMessage': {
      content.type = 'buttons'
      content.title = m.title || undefined
      content.text = m.description || m.title || ''
      content.footer = m.footerText || undefined
      content.buttons = (m.sections || []).flatMap((s: any) => (s.rows || []).map((r: any) => ({ text: r.title || '', id: r.rowId })))
      text = content.text || content.title || ''
      break
    }
    case 'listResponseMessage': {
      content.type = 'text'
      text = m.title || m.singleSelectReply?.selectedRowId || ''
      content.text = text
      break
    }
    case 'templateButtonReplyMessage': {
      content.type = 'text'
      text = m.selectedDisplayText || m.selectedButtonId || ''
      content.text = text
      break
    }
    case 'templateMessage': {
      content.type = 'buttons'
      const ht = m.hydratedTemplate || m.hydratedFourRowTemplate || {}
      content.title = ht.title || ht.hydratedTitleText || undefined
      content.text = ht.hydratedContentText || ht.hydratedContentText || ht.body?.text || ''
      content.footer = ht.hydratedFooterText || undefined
      const btns = ht.hydratedButtons || m.hydratedTemplate?.hydratedButtons || []
      content.buttons = btns.map((b: any) => ({
        text: b.quickReplyButton?.displayText || b.urlButton?.displayText || b.callButton?.displayText || '',
        id: b.quickReplyButton?.id,
      }))
      text = content.text || content.title || ''
      break
    }
    case 'interactiveMessage': {
      content.type = 'buttons'
      const body = m.body?.text || ''
      const header = m.header?.title || m.header?.text || ''
      const footer = m.footer?.text || ''
      const nativeButtons = (m.nativeFlowMessage?.buttons || []).map((b: any) => {
        let text = b.name
        try {
          const params = JSON.parse(b.buttonParamsJson || '{}')
          text = params.display_text || params.text || b.name
        } catch {
          // ignore
        }
        return { text, id: b.name }
      })
      content.title = header || undefined
      content.text = body
      content.footer = footer || undefined
      content.buttons = nativeButtons.length ? nativeButtons : undefined
      text = body || header || ''
      break
    }
    case 'interactiveResponseMessage': {
      content.type = 'text'
      const body = m.body?.text || ''
      let text2 = body
      if (!text2 && m.nativeFlowResponseMessage) {
        try {
          const params = JSON.parse(m.nativeFlowResponseMessage.paramsJson || '{}')
          text2 = params.id || params.selectedId || params.text || m.nativeFlowResponseMessage.name || ''
        } catch {
          text2 = m.nativeFlowResponseMessage.name || ''
        }
      }
      text = text2
      content.text = text
      break
    }
    case 'reactionMessage': {
      content.type = 'unknown' // handled by caller
      break
    }
    case 'protocolMessage': {
      content.type = 'unknown' // handled by caller
      content.rawType = 'protocolMessage'
      break
    }
    case 'pollUpdateMessage': {
      content.type = 'unknown' // handled via messages.update
      content.rawType = 'pollUpdateMessage'
      break
    }
    case 'albumMessage': {
      content.type = 'unknown'
      content.rawType = 'albumMessage'
      break
    }
    case 'pinInChatMessage':
    case 'keepInChatMessage':
    case 'messageHistoryNotice':
    case 'encReactionMessage':
    case 'editedMessage': {
      content.type = 'unknown'
      break
    }
    default: {
      content.type = 'unknown'
      content.text = ''
      if (m && typeof m === 'object') {
        if (typeof m.text === 'string') {
          text = m.text
          content.type = 'text'
          content.text = text
        } else if (typeof m.caption === 'string') {
          text = m.caption
          content.text = text
        }
      }
      break
    }
  }

  return { content, text, mediaKey: m?.mediaKey }
}

/**
 * Classify + parse an incoming WAMessage.
 * Used by the client to route reactions/revokes/edits and to store normal messages.
 */
export type ParsedIncoming =
  | { action: 'ignore' }
  | { action: 'reaction'; targetId?: string; emoji: string }
  | { action: 'revoke'; targetId?: string }
  | { action: 'ephemeral'; seconds: number }
  | { action: 'message'; content: MessageContent; text: string }
  | { action: 'system'; content: MessageContent; text: string }

export function parseIncoming(msg: any): ParsedIncoming {
  const outer = msg?.message
  // stub / system messages (no real content)
  if (!outer) {
    if (msg?.messageStubType) {
      const content = stubContent(msg)
      return { action: 'system', content, text: content.text || '' }
    }
    return { action: 'ignore' }
  }

  // reaction message arrives as top-level field
  if (outer.reactionMessage) {
    const r = outer.reactionMessage
    return { action: 'reaction', targetId: r.key?.id, emoji: r.text || '' }
  }

  const { inner } = unwrapContent(outer)
  const type = findContentType(inner)
  if (!type) {
    if (msg?.messageStubType) {
      const content = stubContent(msg)
      return { action: 'system', content, text: content.text || '' }
    }
    return { action: 'ignore' }
  }

  if (type === 'protocolMessage') {
    const p = inner.protocolMessage
    const ptype = p?.type
    // REVOKE = 0 (proto.Message.ProtocolMessage.Type.REVOKE)
    if (ptype === 0 || ptype === 'REVOKE') {
      if (p?.key?.id) return { action: 'revoke', targetId: p.key.id }
      return { action: 'ignore' }
    }
    // EPHEMERAL_SETTING = 3
    if (ptype === 3 || ptype === 'EPHEMERAL_SETTING') {
      return { action: 'ephemeral', seconds: toNumber(p.ephemeralExpiration) }
    }
    // MESSAGE_EDIT = 14, HISTORY_SYNC_NOTIFICATION etc → handled elsewhere / ignore
    return { action: 'ignore' }
  }

  if (type === 'pollUpdateMessage') return { action: 'ignore' }
  if (type === 'albumMessage') return { action: 'ignore' }
  if (type === 'pinInChatMessage' || type === 'keepInChatMessage') return { action: 'ignore' }
  if (type === 'messageHistoryNotice') return { action: 'ignore' }

  const parsed = parseContentRaw(outer)
  if (parsed.content.type === 'unknown') {
    if (msg?.messageStubType) {
      const content = stubContent(msg)
      return { action: 'system', content, text: content.text || '' }
    }
    return { action: 'ignore' }
  }
  // ignore pure protocol / context messages
  if (parsed.content.rawType === 'protocolMessage') return { action: 'ignore' }
  return { action: 'message', content: parsed.content, text: parsed.text }
}

/** Parse edited content (messages.update with update.message = { editedMessage: { message } }) */
export function parseEditedContent(message: any): { content: MessageContent; text: string } | null {
  const edited = message?.editedMessage?.message
  if (!edited) return null
  return parseContentRaw(edited)
}

/** Produce a previewable text summary for chat lists / quoted previews */
export function previewText(content: MessageContent): string {
  if (content.text) return content.text
  switch (content.type) {
    case 'image':
      return 'Photo'
    case 'video':
      return content.media?.isGif ? 'GIF' : 'Video'
    case 'audio':
      return 'Audio'
    case 'ptt':
      return 'Voice message'
    case 'sticker':
      return 'Sticker'
    case 'document':
      return content.media?.fileName || 'Document'
    case 'location':
    case 'live_location':
      return content.location?.name || content.location?.address || 'Location'
    case 'contact':
    case 'contacts':
      return content.contacts?.[0]?.displayName || 'Contact'
    case 'poll':
      return content.poll?.name || 'Poll'
    case 'event':
      return content.event?.name || 'Event'
    case 'group_invite':
      return content.groupInvite?.subject || 'Group invite'
    case 'product':
      return content.product?.title || 'Product'
    case 'system':
      return content.systemText || ''
    case 'call':
      return content.call?.missed ? 'Missed call' : 'Call'
    case 'revoked':
      return 'This message was deleted'
    default:
      return content.rawType ? `[${content.rawType}]` : ''
  }
}

/** Parse quoted preview text (standalone from a raw quoted protobuf message) */
export function previewFromQuotedMessage(quotedMessage: any): MessagePreview | null {
  try {
    const { content } = parseContentRaw(quotedMessage, { skipQuoted: true })
    return previewFromContent(content)
  } catch {
    return null
  }
}

function stubContent(msg: any): MessageContent {
  const stub = toNumber(msg.messageStubType)
  const params: string[] = Array.isArray(msg.messageStubParameters) ? msg.messageStubParameters.map((p: any) => String(p)) : []
  const icon = 'ℹ️'
  let text = ''
  switch (stub) {
    case 1:
      text = 'This message was deleted'
      break
    case 2:
    case 3:
    case 68:
      text = 'Waiting for this message'
      break
    case 20:
      text = `created group "${params[1] || params[0] || ''}"`
      break
    case 21:
      text = `changed the subject to "${params[0] || ''}"`
      break
    case 22:
      text = "changed this group's icon"
      break
    case 23:
      text = 'changed the group invite link'
      break
    case 24:
      text = 'changed the group description'
      break
    case 25:
      text = params[0] === 'off' ? 'allowed all members to edit group info' : 'changed settings so only admins can edit group info'
      break
    case 26:
      text = params[0] === 'off' ? 'allowed all members to send messages' : 'changed settings so only admins can send messages'
      break
    case 27:
      text = `${params.map(jidLabel).join(', ')} added`
      break
    case 28:
      text = `${params.map(jidLabel).join(', ')} removed`
      break
    case 29:
      text = `${params.map(jidLabel).join(', ')} promoted to admin`
      break
    case 30:
      text = `${params.map(jidLabel).join(', ')} demoted from admin`
      break
    case 31:
      text = `${params.map(jidLabel).join(', ')} invited`
      break
    case 32:
      text = `${params.map(jidLabel).join(', ')} left`
      break
    case 33:
    case 42:
      text = `changed their phone number to ${params[1] || params[0] || ''}`
      break
    case 40:
    case 45:
      text = 'Missed voice call'
      break
    case 41:
    case 46:
      text = 'Missed video call'
      break
    case 43:
      text = 'deleted this group'
      break
    case 71:
      text = `${params[0] ? params[0] : 'Someone'} joined using an invite link`
      break
    case 72: {
      const secs = Number(params[0]) || 0
      text = secs === 0 ? 'turned off disappearing messages' : `set disappearing messages to ${formatDuration(secs)}`
      break
    }
    case 122:
      text = 'blocked this contact'
      break
    default:
      text = ''
      break
  }
  return { type: 'system', systemText: text || undefined, systemIcon: icon }
}

function jidLabel(p: string): string {
  if (!p) return ''
  if (p.includes('@')) {
    const u = jidUser(p)
    return u ? `+${u}` : p
  }
  return p
}

export function formatDuration(seconds: number): string {
  if (seconds >= 86400 * 7) return `${Math.round(seconds / (86400 * 7))} week(s)`
  if (seconds >= 86400) return `${Math.round(seconds / 86400)} day(s)`
  if (seconds >= 3600) return `${Math.round(seconds / 3600)} hour(s)`
  if (seconds >= 60) return `${Math.round(seconds / 60)} minute(s)`
  return `${seconds} second(s)`
}

/** Extract media-related inner protobuf content (unwrapped) for thumbnails etc. */
export function getMediaInner(message: any): { kind: string; media: any } | null {
  try {
    const { inner } = unwrapContent(message)
    const type = findContentType(inner)
    if (!type) return null
    const m = inner[type]
    const kind = type.replace('Message', '')
    if (['image', 'video', 'audio', 'document', 'sticker'].includes(kind)) return { kind, media: m }
    return null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Pin-in-chat protocol message (pinInChatMessage): pin / unpin a message
// ---------------------------------------------------------------------------
export interface ParsedPinMessage {
  targetKey: any
  targetId: string
  /** 1 = PIN_FOR_ALL, 2 = UNPIN_FOR_ALL */
  type: number
  /** unix seconds */
  ts: number
  /** seconds the pin lasts (messageContextInfo.messageAddOnDurationInSecs) */
  duration?: number
}

export function extractPinMessage(msg: any): ParsedPinMessage | null {
  try {
    const raw = msg?.message
    if (!raw) return null
    const { inner } = unwrapContent(raw)
    const p = inner?.pinInChatMessage
    if (!p?.key?.id) return null
    const type = Number(p.type) || 1
    const rawTs = toNumber(p.senderTimestampMs)
    const duration = toNumber(inner?.messageContextInfo?.messageAddOnDurationInSecs)
    return {
      targetKey: p.key,
      targetId: String(p.key.id),
      type,
      ts: rawTs ? Math.floor(rawTs / 1000) : Math.floor(Date.now() / 1000),
      duration: duration > 0 ? duration : undefined,
    }
  } catch {
    return null
  }
}
