// Parser for the "APP six-segment" WhatsApp session string exported by
// APP-registration tools / the native protocol SDK:
//
//   sessionId,NoisePublicKey,NoisePrivateKey,IdentityPublicKey,IdentityPrivateKey[,Reserved][,DeviceParams]
//
// - sessionId is the phone number (primary device, device id 0) or
//   `phone:deviceId` (web companion); all keys are Base64 (URL-safe accepted).
// - Segment 6 is vendor dependent (advSecretKey or a reserved token); ignored
//   unless it decodes to a 32-byte adv secret.
// - Segment 7 is either Base64(JSON device params) for primary sessions or
//   `device-identity:<base64>` (ADVSignedDeviceIdentity protobuf) for companions.
//
// The parsed keys are converted into Baileys AuthenticationCreds. WhatsApp
// only accepts a primary device (device id 0) with a mobile client payload,
// so creds built here are flagged implicitly by their device id 0 and the
// connection layer sends an Android payload for them.

import { Buffer } from 'buffer'

type AnyBaileys = any

const BASE_POINT = (() => {
  const b = new Uint8Array(32)
  b[0] = 9
  return b
})()

export interface ParsedAppSession {
  rawSessionId: string
  phone: string
  deviceId: number
  isPrimary: boolean
  noiseKey: { public: Buffer; private: Buffer }
  identityKey: { public: Buffer; private: Buffer }
  /** true when segment 5 was unusable and the identity keypair had to be guessed/replaced */
  identityFallback?: boolean
  advSecretKey?: string
  registrationId?: number
  signedPreKey?: { keyId: number; keyPair: { public: Buffer; private: Buffer }; signature: Buffer }
  routingInfo?: Buffer
  accountDeviceIdentity?: Buffer
  platform: 'android' | 'ios'
}

function decodeBase64Loose(input: string, label: string): Buffer {
  let s = String(input ?? '')
    .trim()
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .replace(/\s+/g, '')
    .replace(/=+$/g, '')
  if (!s) throw new Error(`${label}为空`)
  if (!/^[A-Za-z0-9+/]+$/.test(s)) throw new Error(`${label}不是有效的 Base64`)
  if (s.length % 4 === 1) throw new Error(`${label}的 Base64 长度不正确`)
  const pad = (4 - (s.length % 4)) % 4
  if (pad) s += '='.repeat(pad)
  return Buffer.from(s, 'base64')
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

function deriveX25519Public(B: AnyBaileys, priv: Uint8Array): Buffer {
  const pub = B.Curve.sharedKey(Buffer.from(priv), Buffer.from(BASE_POINT))
  return Buffer.from(pub)
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function stripKeyPrefix(key: Buffer): Buffer {
  if (key.length === 33 && key[0] === 5) return key.subarray(1)
  return key
}

// ------------------------------------------------------------------ protobuf helpers
interface ProtoField {
  field: number
  wire: number
  value: number | Buffer
}

function readVarint(buf: Buffer, pos: number): { value: number; next: number } {
  let value = 0
  let shift = 0
  let i = pos
  while (i < buf.length && shift < 53) {
    const b = buf[i++]
    value += (b & 0x7f) * Math.pow(2, shift)
    if (!(b & 0x80)) return { value, next: i }
    shift += 7
  }
  throw new Error('protobuf varint 不完整')
}

function parseProtoFields(buf: Buffer): ProtoField[] {
  const out: ProtoField[] = []
  let pos = 0
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    pos = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value & 7
    if (field <= 0) throw new Error('protobuf 字段无效')
    if (wire === 0) {
      const v = readVarint(buf, pos)
      pos = v.next
      out.push({ field, wire, value: v.value })
    } else if (wire === 2) {
      const len = readVarint(buf, pos)
      pos = len.next
      const end = pos + len.value
      if (end > buf.length) throw new Error('protobuf 长度越界')
      out.push({ field, wire, value: buf.subarray(pos, end) })
      pos = end
    } else if (wire === 1) {
      if (pos + 8 > buf.length) throw new Error('protobuf fixed64 越界')
      pos += 8
    } else if (wire === 5) {
      if (pos + 4 > buf.length) throw new Error('protobuf fixed32 越界')
      pos += 4
    } else {
      throw new Error('protobuf wire type 不支持')
    }
  }
  return out
}

/** Parse SignedPreKeyRecordStructure { 1:id, 2:publicKey, 3:privateKey, 4:signature }. */
function parseSignedPreKeyRecord(
  B: AnyBaileys,
  bytes: Buffer,
  identityPub: Buffer,
): ParsedAppSession['signedPreKey'] | undefined {
  try {
    const fields = parseProtoFields(bytes)
    let keyId = -1
    let pub: Buffer | null = null
    let priv: Buffer | null = null
    let sig: Buffer | null = null
    for (const f of fields) {
      if (f.field === 1 && f.wire === 0 && typeof f.value === 'number') keyId = f.value
      else if (f.field === 2 && Buffer.isBuffer(f.value)) pub = stripKeyPrefix(f.value)
      else if (f.field === 3 && Buffer.isBuffer(f.value)) priv = f.value
      else if (f.field === 4 && Buffer.isBuffer(f.value)) sig = f.value
    }
    if (keyId < 0 || !pub || !priv || !sig) return undefined
    if (pub.length !== 32 || priv.length !== 32 || sig.length !== 64) return undefined
    const derived = deriveX25519Public(B, priv)
    if (!sameBytes(derived, pub)) return undefined
    // Signed pre-key signature covers the 33-byte DJB public key (0x05 + raw key).
    const msg = Buffer.concat([Buffer.from([5]), pub])
    if (!B.Curve.verify(identityPub, msg, sig)) return undefined
    return {
      keyId: keyId >>> 0,
      keyPair: { public: Buffer.from(pub), private: Buffer.from(priv) },
      signature: Buffer.from(sig),
    }
  } catch {
    return undefined
  }
}

function parseRegistrationId(v: any): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const n = Math.floor(v)
    return n > 0 && n < 0x80000000 ? n : undefined
  }
  if (typeof v === 'string') {
    const t = v.trim()
    if (/^\d+$/.test(t)) {
      const n = Number(t)
      return n > 0 && n < 0x80000000 ? n : undefined
    }
  }
  return undefined
}

function parseDeviceParams(
  B: AnyBaileys,
  jsonText: string,
  identityPub: Buffer,
): {
  registrationId?: number
  signedPreKey?: ParsedAppSession['signedPreKey']
  routingInfo?: Buffer
  platform?: 'android' | 'ios'
} {
  const out: {
    registrationId?: number
    signedPreKey?: ParsedAppSession['signedPreKey']
    routingInfo?: Buffer
    platform?: 'android' | 'ios'
  } = {}
  let obj: any
  try {
    obj = JSON.parse(jsonText)
  } catch {
    return out
  }
  if (!obj || typeof obj !== 'object') return out

  // SDK platform detection: Android when waVersion is non-empty, iOS when
  // whatsappVersion/device is present.
  if (typeof obj.waVersion === 'string' && obj.waVersion.trim()) out.platform = 'android'
  else if (obj.whatsappVersion || obj.device) out.platform = 'ios'
  else out.platform = 'android'

  const reg = parseRegistrationId(obj.registrationId) ?? parseRegistrationId(obj.registrationID)
  if (reg) out.registrationId = reg

  const spkRaw = obj.signedPrekeys ?? obj.signPreKeyData
  if (typeof spkRaw === 'string' && spkRaw.trim()) {
    try {
      const bytes = decodeBase64Loose(spkRaw, 'signedPreKey')
      const spk = parseSignedPreKeyRecord(B, bytes, identityPub)
      if (spk) out.signedPreKey = spk
    } catch {
      // placeholder / malformed → regenerated later
    }
  }

  if (typeof obj.routingInfo === 'string' && obj.routingInfo.trim()) {
    try {
      const bytes = decodeBase64Loose(obj.routingInfo, 'routingInfo')
      if (bytes.length) out.routingInfo = bytes
    } catch {
      // ignore
    }
  }
  return out
}

/**
 * Parse one six/seven-segment APP session string. Accepts URL-safe Base64 and
 * missing padding. Throws a user-facing Chinese error when malformed.
 */
export function parseAppSession(line: string, B: AnyBaileys): ParsedAppSession {
  const raw = String(line ?? '')
    .replace(/^\uFEFF/, '')
    .trim()
  if (!raw) throw new Error('session 字符串为空')
  const parts = raw.split(',').map((p) => p.trim())
  if (parts.length < 5) {
    throw new Error(`session 至少需要 5 段（手机号 + 4 个密钥），当前只有 ${parts.length} 段`)
  }
  const sessionId = parts[0]
  const m = /^(\d{6,15})(?::(\d+))?$/.exec(sessionId)
  if (!m) throw new Error(`第一段手机号格式无效：${sessionId || '(空)'}`)
  const phone = m[1]
  const deviceId = m[2] !== undefined ? parseInt(m[2], 10) : 0
  if (m[2] !== undefined && !(deviceId > 0)) throw new Error(`副端设备号无效：${sessionId}`)

  // Segment 2/3: Noise static key pair (must be a valid X25519 pair).
  const noisePub = decodeBase64Loose(parts[1], 'Noise 公钥（第2段）')
  const noisePriv = decodeBase64Loose(parts[2], 'Noise 私钥（第3段）')
  const noisePubRaw = noisePub.length === 33 && noisePub[0] === 5 ? noisePub.subarray(1) : noisePub
  if (noisePubRaw.length !== 32) throw new Error(`Noise 公钥长度错误：期望 32 字节，实际 ${noisePubRaw.length} 字节`)
  if (noisePriv.length !== 32) throw new Error(`Noise 私钥长度错误：期望 32 字节，实际 ${noisePriv.length} 字节`)
  const derivedNoisePub = deriveX25519Public(B, noisePriv)
  if (!sameBytes(derivedNoisePub, noisePubRaw)) {
    throw new Error('Noise 公钥与私钥不匹配（第2、3段不是同一对密钥）')
  }

  // Segment 4/5: Identity key pair. The standard layout is public then private.
  // Some APP exports reverse the order or omit/truncate the private key; handle
  // those gracefully so a usable login can still be built.
  const seg4 = stripKeyPrefix(decodeBase64Loose(parts[3], 'Identity 公钥（第4段）'))
  const seg5Raw = decodeBase64Loose(parts[4], 'Identity 私钥（第5段）')
  let identityPub: Buffer | null = null
  let identityPriv: Buffer | null = null
  let identityFallback = false
  const derive = (priv: Buffer) => deriveX25519Public(B, priv)

  if (seg4.length === 32 && seg5Raw.length === 32) {
    if (sameBytes(derive(seg5Raw), seg4)) {
      identityPub = seg4
      identityPriv = seg5Raw
    } else if (sameBytes(derive(seg4), seg5Raw)) {
      // reversed layout: segment 4 is the private key, segment 5 the public key
      identityPriv = seg4
      identityPub = seg5Raw
      identityFallback = true
    } else {
      // Keys disagree: trust the private key and derive its public key.
      identityPriv = seg5Raw
      identityPub = derive(seg5Raw)
      identityFallback = true
    }
  } else if (seg4.length === 32) {
    // Segment 5 is not a 32-byte key (some exports put a 20/21-byte token here).
    // Some such exports store the identity private key in segment 4 instead;
    // treating it as the private key recovers the original pair when that is
    // the case, and otherwise still yields a valid key pair for this device.
    identityPriv = seg4
    identityPub = derive(seg4)
    identityFallback = true
  } else if (seg5Raw.length === 32) {
    identityPriv = seg5Raw
    identityPub = derive(seg5Raw)
    identityFallback = true
  } else {
    throw new Error(
      `Identity 密钥长度错误：第4段 ${seg4.length} 字节，第5段 ${seg5Raw.length} 字节（期望至少有一段为 32 字节）`,
    )
  }

  // Segment 6: optional reserved / adv secret.
  let advSecretKey: string | undefined
  if (parts.length >= 6 && parts[5]) {
    try {
      const seg6 = decodeBase64Loose(parts[5], '第6段')
      if (seg6.length === 32) {
        const prefix = Buffer.from(`${phone}#`, 'ascii')
        // Panel-style token = Base64(phone# + 20-byte token); not an ADV secret.
        if (!seg6.subarray(0, prefix.length).equals(prefix)) {
          advSecretKey = toBase64(seg6)
        }
      }
    } catch {
      // reserved segment may be arbitrary text
    }
  }

  // Segment 7: device params JSON (primary) or device-identity blob (companion).
  let registrationId: number | undefined
  let signedPreKey: ParsedAppSession['signedPreKey'] | undefined
  let routingInfo: Buffer | undefined
  let platform: 'android' | 'ios' = 'android'
  let accountDeviceIdentity: Buffer | undefined

  if (parts.length >= 7 && parts[6]) {
    const seg7 = parts[6]
    if (/^device-identity:/i.test(seg7)) {
      try {
        accountDeviceIdentity = decodeBase64Loose(seg7.replace(/^device-identity:/i, ''), 'device-identity')
      } catch {
        accountDeviceIdentity = undefined
      }
    } else {
      try {
        const jsonBytes = decodeBase64Loose(seg7, '设备参数（第7段）')
        const jsonText = Buffer.from(jsonBytes).toString('utf8')
        if (jsonText.trim().startsWith('{')) {
          const dp = parseDeviceParams(B, jsonText, identityPub)
          registrationId = dp.registrationId
          signedPreKey = dp.signedPreKey
          routingInfo = dp.routingInfo
          if (dp.platform) platform = dp.platform
        }
      } catch {
        // ignore malformed optional device params
      }
    }
  }

  return {
    rawSessionId: sessionId,
    phone,
    deviceId,
    isPrimary: deviceId === 0,
    noiseKey: { public: Buffer.from(noisePubRaw), private: Buffer.from(noisePriv) },
    identityKey: { public: Buffer.from(identityPub), private: Buffer.from(identityPriv) },
    identityFallback,
    advSecretKey,
    registrationId,
    signedPreKey,
    routingInfo,
    accountDeviceIdentity,
    platform,
  }
}

/**
 * Build Baileys AuthenticationCreds from a parsed APP session. A new signed
 * pre-key is generated when the source did not carry one (normal key rotation:
 * Baileys uploads it together with one-time pre-keys right after login).
 * nextPreKeyId/firstUnuploadedPreKeyId are set to 2 so the missing-key check
 * always triggers that upload on the first connection.
 */
export function buildCredsFromAppSession(B: AnyBaileys, parsed: ParsedAppSession, initCreds?: any): any {
  const creds = initCreds || B.initAuthCreds()
  creds.noiseKey = {
    public: Buffer.from(parsed.noiseKey.public),
    private: Buffer.from(parsed.noiseKey.private),
  }
  creds.signedIdentityKey = {
    public: Buffer.from(parsed.identityKey.public),
    private: Buffer.from(parsed.identityKey.private),
  }
  creds.signedPreKey = parsed.signedPreKey
    ? {
        keyId: parsed.signedPreKey.keyId,
        keyPair: {
          public: Buffer.from(parsed.signedPreKey.keyPair.public),
          private: Buffer.from(parsed.signedPreKey.keyPair.private),
        },
        signature: Buffer.from(parsed.signedPreKey.signature),
      }
    : B.signedKeyPair(creds.signedIdentityKey, 1)
  if (parsed.registrationId) creds.registrationId = parsed.registrationId
  if (parsed.advSecretKey) creds.advSecretKey = parsed.advSecretKey
  if (parsed.routingInfo?.length) creds.routingInfo = Buffer.from(parsed.routingInfo)
  creds.me = {
    id: `${parsed.phone}${parsed.deviceId > 0 ? ':' + parsed.deviceId : ''}@s.whatsapp.net`,
    name: '~',
  }
  creds.registered = true
  creds.pairingCode = undefined
  creds.pairingEphemeralKeyPair = B.Curve.generateKeyPair()
  creds.processedHistoryMessages = []
  creds.accountSyncCounter = 0
  creds.accountSettings = { unarchiveChats: false }
  // Force pre-key + signed-pre-key upload on the first connection (see above).
  creds.nextPreKeyId = 2
  creds.firstUnuploadedPreKeyId = 2

  // Companion sessions carry their ADV signed device identity in segment 7.
  if (parsed.deviceId > 0 && parsed.accountDeviceIdentity?.length) {
    try {
      const account = B.proto.ADVSignedDeviceIdentity.decode(parsed.accountDeviceIdentity)
      creds.account = account
      const sigKey = account?.accountSignatureKey
      if (sigKey?.length) {
        creds.signalIdentities = [
          {
            identifier: { name: `${parsed.phone}:${parsed.deviceId}@s.whatsapp.net`, deviceId: 0 },
            identifierKey: Buffer.concat([Buffer.from([5]), Buffer.from(sigKey)]),
          },
        ]
      }
    } catch {
      // ignore; primary accounts do not use this field
    }
  }
  return creds
}
