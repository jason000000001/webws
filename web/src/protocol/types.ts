// Shared domain types for the browser WhatsApp client.

export type ChatType = 'dm' | 'group' | 'status' | 'broadcast' | 'newsletter'

export interface PinnedMessageInfo {
  msgId: string
  fromMe?: boolean
  participant?: string
  by?: string
  at: number
  expiresAt?: number
}

export interface ChatDTO {
  jid: string
  type: ChatType
  name: string
  phone?: string
  notify?: string
  lastMsgAt: number
  lastMsgText: string
  lastMsgFromMe: boolean
  lastMsgSender?: string
  lastMsgType?: string
  unread: number
  pinned: boolean
  mutedUntil: number | null
  archived: boolean
  archivedTs?: number
  avatar?: string | null
  avatarFetchedAt?: number
  about?: string
  ephemeral?: number
  blocked?: boolean
  createdAt?: number
  /** Pinned message banner state for this chat (WhatsApp pin-in-chat). */
  pinnedMessage?: PinnedMessageInfo | null
  /** Local custom group/folder id assigned via the chat list. */
  customGroupId?: string
}

export interface ChatGroupDTO {
  id: string
  name: string
  collapsed?: boolean
  createdAt: number
}

export interface ContactDTO {
  jid: string
  lid?: string
  phone?: string
  name?: string
  notify?: string
  username?: string
  verifiedName?: string
  status?: string
  avatar?: string | null
  avatarFetchedAt?: number
}

export interface GroupParticipantDTO {
  jid: string
  phone?: string
  lid?: string
  name?: string
  notify?: string
  admin?: 'admin' | 'superadmin' | null
  username?: string
}

export interface GroupJoinRequestDTO {
  jid: string
  lid?: string
  phone?: string
  name?: string
  notify?: string
  method?: string
  requestedAt?: number
}

export interface GroupDTO {
  jid: string
  subject: string
  description?: string
  owner?: string
  announce: boolean
  restrict: boolean
  joinApproval: boolean
  memberAddMode: boolean
  ephemeral?: number
  participants: GroupParticipantDTO[]
  /** Pending join requests when joinApproval is enabled (admin approval list). */
  joinRequests?: GroupJoinRequestDTO[]
  inviteCode?: string
  createdAt?: number
  linkedParent?: string
  isCommunity?: boolean
  /** Set locally when the server rejected a send in this group with "forbidden"
   *  while metadata (announce/participants) says we should be able to send —
   *  typically a banned/locked group. Cleared on recheck or a successful send. */
  sendForbidden?: boolean
}

export type MessageKind =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'ptt'
  | 'document'
  | 'sticker'
  | 'location'
  | 'live_location'
  | 'contact'
  | 'contacts'
  | 'poll'
  | 'event'
  | 'group_invite'
  | 'product'
  | 'order'
  | 'buttons'
  | 'system'
  | 'call'
  | 'revoked'
  | 'unknown'

export interface MediaInfo {
  kind: 'image' | 'video' | 'audio' | 'ptt' | 'document' | 'sticker'
  mimetype?: string
  fileName?: string
  fileSize?: number
  seconds?: number
  width?: number
  height?: number
  caption?: string
  pageCount?: number
  isGif?: boolean
  isAnimated?: boolean
  isPtt?: boolean
  viewOnce?: boolean
  thumb?: string // data URL of inline jpeg thumbnail
  waveform?: number[]
}

export interface PollInfo {
  name: string
  options: string[]
  selectableCount: number
  votes?: { name: string; voters: string[] }[]
  /** raw encrypted poll updates kept for re-aggregation (internal) */
  updates?: any[]
}

export interface LinkPreviewInfo {
  title?: string
  description?: string
  url?: string
  thumb?: string
}

export interface LocationInfo {
  lat: number
  lng: number
  name?: string
  address?: string
  caption?: string
  isLive?: boolean
  accuracy?: number
}

export interface ContactCardInfo {
  displayName?: string
  vcard?: string
  phone?: string
}

export interface EventInfo {
  name: string
  description?: string
  startTime?: number
  endTime?: number
  locationName?: string
  address?: string
  isCancelled?: boolean
  call?: string
}

export interface QuotedInfo {
  chatJid?: string
  msgId?: string
  sender?: string
  fromMe?: boolean
  senderName?: string
  preview: MessagePreview
}

export interface MessagePreview {
  type: MessageKind
  text?: string
  mediaKind?: string
  pollName?: string
  contactName?: string
  fileName?: string
  locationName?: string
  senderName?: string
}

export interface MessageContent {
  type: MessageKind
  text?: string
  media?: MediaInfo
  location?: LocationInfo
  contacts?: ContactCardInfo[]
  poll?: PollInfo
  event?: EventInfo
  linkPreview?: LinkPreviewInfo
  quoted?: QuotedInfo
  mentions?: string[]
  viewOnce?: boolean
  ephemeral?: number
  rawType?: string
  forwarded?: boolean
  systemText?: string
  systemIcon?: string
  call?: { isVideo?: boolean; missed?: boolean }
  buttons?: { text: string; id?: string }[]
  title?: string
  footer?: string
  groupInvite?: { jid?: string; subject?: string; code?: string; text?: string }
  product?: { title?: string; description?: string; price?: string; currency?: string; image?: string }
  isEdited?: boolean
}

export interface ReceiptInfo {
  delivered?: number
  read?: number
  played?: number
}

export interface ReactionInfo {
  sender: string
  emoji: string
  ts?: number
}

export interface MessageDTO {
  id: string
  chatJid: string
  msgId: string
  fromMe: boolean
  fromJid: string
  participant?: string
  senderName?: string
  ts: number
  content: MessageContent
  text: string
  status: number
  editedAt?: number
  revoked?: boolean
  deleted?: boolean
  starred?: boolean
  receipts?: Record<string, ReceiptInfo>
  reactions?: ReactionInfo[]
  raw?: any
  pending?: boolean
  error?: string
  viewOnceSeen?: boolean
  mediaUrl?: string
  mediaError?: string
  mediaLoading?: boolean
  /** Incoming-message translation cache (original message content is always preserved). */
  translatedText?: string
  translatedLang?: string
  translateError?: string
  translating?: boolean
}

export interface MeInfo {
  jid: string
  lid?: string
  name?: string
  phone?: string
  status?: string
  avatar?: string | null
}

export interface PresenceInfo {
  presence: string
  lastSeen?: number
}

export interface ConnectionCloseInfo {
  code?: number
  reason: string
  attempt: number
  at: number
  retryAt?: number
  initiatedBy?: string
}

export interface ConnectionSnapshot {
  status: 'loading' | 'idle' | 'connecting' | 'qr' | 'pairing' | 'connected' | 'logged_out' | 'error'
  qr?: string | null
  pairingCode?: string | null
  pairingPhone?: string | null
  error?: string | null
  me?: MeInfo | null
  sync?: {
    active: boolean
    progress?: number | null
    phase?: string | null
    done?: boolean
  }
  /** Details of the last disconnect while we are reconnecting. */
  closeInfo?: ConnectionCloseInfo | null
}

export interface StatusItem {
  msgId: string
  sender: string
  senderName?: string
  ts: number
  viewed: boolean
  fromMe: boolean
  message: MessageDTO
}

export interface StatusGroup {
  sender: string
  senderName: string
  avatar?: string | null
  latestTs: number
  viewed: boolean
  items: StatusItem[]
}

export type ContactAddStatus = 'added' | 'existed' | 'missing' | 'invalid' | 'failed'

export interface ContactAddProgress {
  phone: string
  status: ContactAddStatus
  error?: string
}

export interface ContactBatchSummary {
  added: number
  existed: number
  missing: number
  invalid: number
  failed: number
  results: ContactAddProgress[]
}
