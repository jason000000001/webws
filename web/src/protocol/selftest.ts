// In-browser protocol self-test: exercises Signal session setup + encrypt/decrypt
// through Baileys' WASM core and verifies our BufferJSON + IndexedDB-style
// serialization round-trip. Can be invoked from the console:
//   const { runSignalSelfTest } = await import('/src/protocol/selftest.ts')
import { loadBaileys } from './loader'

export async function runSignalSelfTest() {
  const B: any = await loadBaileys()
  const { makeLibSignalRepository } = await import('@whiskeysockets/baileys/lib/Signal/libsignal.js')
  const noopLog: any = { trace(){}, debug(){}, info(){}, warn(){}, error(){}, fatal(){}, child(){ return noopLog }, level: 'silent' }
  const results: Record<string, any> = {}
  const rawSerialize = (v: any) => JSON.stringify(v, B.BufferJSON.replacer)
  const rawDeserialize = (s: string) => JSON.parse(s, B.BufferJSON.reviver)

  async function makePeer() {
    const creds = B.initAuthCreds()
    const creds2 = rawDeserialize(rawSerialize(creds))
    // one pre-key
    const pk = B.Curve.generateKeyPair()
    const data = new Map<string, string>()
    const setRaw = (type: string, id: string, v: any) => {
      data.set(`${type}:${id}`, rawSerialize(v))
    }
    setRaw('pre-key', '1', { keyId: 1, public: pk.public, private: pk.private })
    const store = {
      get: async (type: string, ids: string[]) => {
        const out: Record<string, any> = {}
        for (const id of ids) {
          const raw = data.get(`${type}:${id}`)
          if (raw !== undefined) out[id] = rawDeserialize(raw)
        }
        return out
      },
      set: async (d: Record<string, Record<string, any>>) => {
        for (const t of Object.keys(d)) {
          for (const id of Object.keys(d[t])) {
            const v = d[t][id]
            if (v === null || v === undefined || v === false) data.delete(`${t}:${id}`)
            else data.set(`${t}:${id}`, rawSerialize(v))
          }
        }
      },
      clear: async () => data.clear(),
    }
    const keys = B.addTransactionCapability(
      B.makeCacheableSignalKeyStore(store, noopLog),
      noopLog,
      { maxCommitRetries: 2, delayBetweenTriesMs: 50 },
    )
    const repo = (makeLibSignalRepository as any)({ creds: creds2, keys }, noopLog)
    return { creds: creds2, keys, data, repo, pk }
  }

  try {
    const a = await makePeer()
    const b = await makePeer()
    results.peers = 'ok'
    const jidA = '11111@s.whatsapp.net'
    const jidB = '22222@s.whatsapp.net'

    // A builds a session with B from B's prekey bundle
    await a.repo.injectE2ESession({
      jid: jidB,
      session: {
        registrationId: b.creds.registrationId,
        identityKey: (() => { const k = b.creds.signedIdentityKey.public; return k.length === 33 ? k : Buffer.concat([Buffer.from([5]), Buffer.from(k)]) })(),
        preKey: { keyId: 1, publicKey: (() => { const k = b.pk.public; return k.length === 33 ? k : Buffer.concat([Buffer.from([5]), Buffer.from(k)]) })() },
        signedPreKey: {
          keyId: b.creds.signedPreKey.keyId,
          publicKey: (() => { const k = b.creds.signedPreKey.keyPair.public; return k.length === 33 ? k : Buffer.concat([Buffer.from([5]), Buffer.from(k)]) })(),
          signature: b.creds.signedPreKey.signature,
        },
      },
    })
    results.inject = 'ok'

    const enc1 = await a.repo.encryptMessage({ jid: jidB, data: new TextEncoder().encode('hello-1') })
    results.enc1 = { type: enc1.type, len: enc1.ciphertext?.length }
    const dec1 = await b.repo.decryptMessage({ jid: jidA, type: enc1.type, ciphertext: enc1.ciphertext })
    results.dec1 = new TextDecoder().decode(dec1)

    const enc2 = await a.repo.encryptMessage({ jid: jidB, data: new TextEncoder().encode('hello-2') })
    results.enc2 = { type: enc2.type, len: enc2.ciphertext?.length }
    const dec2 = await b.repo.decryptMessage({ jid: jidA, type: enc2.type, ciphertext: enc2.ciphertext })
    results.dec2 = new TextDecoder().decode(dec2)

    // round-trip persistence: rebuild B's store from the serialized map
    const snapshot = new Map(b.data)
    const store2 = {
      get: async (type: string, ids: string[]) => {
        const out: Record<string, any> = {}
        for (const id of ids) {
          const raw = snapshot.get(`${type}:${id}`)
          if (raw !== undefined) out[id] = rawDeserialize(raw)
        }
        return out
      },
      set: async (d: Record<string, Record<string, any>>) => {
        for (const t of Object.keys(d)) {
          for (const id of Object.keys(d[t])) {
            const v = d[t][id]
            if (v === null || v === undefined || v === false) snapshot.delete(`${t}:${id}`)
            else snapshot.set(`${t}:${id}`, rawSerialize(v))
          }
        }
      },
      clear: async () => snapshot.clear(),
    }
    const keys2 = B.addTransactionCapability(
      B.makeCacheableSignalKeyStore(store2, noopLog),
      noopLog,
      { maxCommitRetries: 2, delayBetweenTriesMs: 50 },
    )
    const repoB2 = (makeLibSignalRepository as any)({ creds: rawDeserialize(rawSerialize(b.creds)), keys: keys2 }, noopLog)
    const enc3 = await a.repo.encryptMessage({ jid: jidB, data: new TextEncoder().encode('hello-3') })
    const dec3 = await repoB2.decryptMessage({ jid: jidA, type: enc3.type, ciphertext: enc3.ciphertext })
    results.dec3_after_persist = new TextDecoder().decode(dec3)
    results.bStoreKeys = [...b.data.keys()]
    results.aStoreKeys = [...a.data.keys()]

    // Concurrency test: simulate fan-out encryption to several recipients at once
    // (like createParticipantNodes) followed by a second round to verify persisted sessions.
    const peers = []
    for (let i = 0; i < 4; i++) {
      const p = await makePeer()
      const jid = `${30000 + i}@s.whatsapp.net`
      const sig = (k: any) => (k.length === 33 ? k : Buffer.concat([Buffer.from([5]), Buffer.from(k)]))
      await a.repo.injectE2ESession({
        jid,
        session: {
          registrationId: p.creds.registrationId,
          identityKey: sig(p.creds.signedIdentityKey.public),
          preKey: { keyId: 1, publicKey: sig(p.pk.public) },
          signedPreKey: {
            keyId: p.creds.signedPreKey.keyId,
            publicKey: sig(p.creds.signedPreKey.keyPair.public),
            signature: p.creds.signedPreKey.signature,
          },
        },
      })
      peers.push({ jid, p })
    }
    const encs1 = await Promise.all(
      peers.map(({ jid }, i) => a.repo.encryptMessage({ jid, data: new TextEncoder().encode(`round1-${i}`) })),
    )
    const decs1 = []
    for (let i = 0; i < peers.length; i++) {
      try {
        const dec = await peers[i].p.repo.decryptMessage({ jid: jidA, type: encs1[i].type, ciphertext: encs1[i].ciphertext })
        decs1.push(new TextDecoder().decode(dec))
      } catch (e: any) {
        decs1.push('ERROR: ' + (e?.message || e))
      }
    }
    results.concurrentRound1 = decs1
    const encs2 = await Promise.all(
      peers.map(({ jid }, i) => a.repo.encryptMessage({ jid, data: new TextEncoder().encode(`round2-${i}`) })),
    )
    const decs2 = []
    for (let i = 0; i < peers.length; i++) {
      try {
        const dec = await peers[i].p.repo.decryptMessage({ jid: jidA, type: encs2[i].type, ciphertext: encs2[i].ciphertext })
        decs2.push(new TextDecoder().decode(dec))
      } catch (e: any) {
        decs2.push('ERROR: ' + (e?.message || e))
      }
    }
    results.concurrentRound2 = decs2
    results.aStoreKeysAfter = [...a.data.keys()]
  } catch (err: any) {
    results.error = err?.stack || String(err)
  }
  return results
}

export async function runCryptoTest() {
  const C: any = await import('crypto')
  const out: Record<string, any> = {}
  const key = Buffer.alloc(32, 7)
  const iv = Buffer.alloc(16, 3)
  try {
    const c = C.createCipheriv('aes-256-cbc', key, iv)
    const enc = Buffer.concat([c.update(Buffer.from('hello-cbc')), c.final()])
    const d = C.createDecipheriv('aes-256-cbc', key, iv)
    const dec = Buffer.concat([d.update(enc), d.final()])
    out.cbc = dec.toString()
  } catch (e: any) { out.cbcError = String(e?.stack || e) }
  try {
    const c = C.createCipheriv('aes-256-ctr', key, iv)
    const enc = Buffer.concat([c.update(Buffer.from('hello-ctr')), c.final()])
    const d = C.createDecipheriv('aes-256-ctr', key, iv)
    const dec = Buffer.concat([d.update(enc), d.final()])
    out.ctr = dec.toString()
  } catch (e: any) { out.ctrError = String(e?.stack || e) }
  try {
    const c = C.createCipheriv('aes-256-gcm', key, Buffer.alloc(12, 1))
    c.setAAD(Buffer.from('aad'))
    const enc = Buffer.concat([c.update(Buffer.from('hello-gcm')), c.final()])
    const tag = c.getAuthTag()
    const d = C.createDecipheriv('aes-256-gcm', key, Buffer.alloc(12, 1))
    d.setAAD(Buffer.from('aad'))
    d.setAuthTag(tag)
    const dec = Buffer.concat([d.update(enc), d.final()])
    out.gcm = dec.toString()
  } catch (e: any) { out.gcmError = String(e?.stack || e) }
  try {
    const a = Buffer.from(C.hkdfSync('sha256', key, iv, Buffer.from('info'), 32))
    out.hkdf = Array.from(a.slice(0, 8))
    // RFC5869 test case 1 check prefix: 077709362c2e32df for ikm=0b*22 salt=000102... info=f0f1..fa
    const okm = Buffer.from(C.hkdfSync('sha256', Buffer.alloc(22, 0x0b), Buffer.from([0,1,2,3,4,5,6,7,8,9,10,11,12]), Buffer.from(Array.from({length:10},(_,i)=>0xf0+i)), 42))
    out.hkdfRfc = okm.toString('hex')
  } catch (e: any) { out.hkdfError = String(e?.stack || e) }
  try {
    out.hmac = C.createHmac('sha256', key).update('abc').digest('hex').slice(0, 16)
    out.sha = C.createHash('sha256').update('abc').digest('hex').slice(0, 16)
  } catch (e: any) { out.hashError = String(e?.stack || e) }
  return out
}

/** Exercises the same pipeline used by history-sync download: fetch → web stream
 *  → encrypted Transform → zlib inflate → collect. */
export async function runStreamSelfTest() {
  const { Readable, Transform } = await import('stream')
  const { createInflate, deflateSync } = await import('zlib')
  const { pipeline } = await import('stream/promises')
  const result: Record<string, any> = {}
  try {
    const plain = new TextEncoder().encode('hello-history-sync-'.repeat(50))
    const compressed = deflateSync(Buffer.from(plain))
    const blob = new Blob([compressed])
    const url = URL.createObjectURL(blob)
    const res = await fetch(url, { headers: { Origin: 'https://web.whatsapp.com' } })
    result.status = res.status
    result.hasBody = !!res.body
    const inflater = createInflate()
    const chunks: any[] = []
    inflater.on('data', (c: any) => chunks.push(Buffer.from(c)))
    const src = Readable.fromWeb(res.body as any)
    result.srcType = src?.constructor?.name
    await pipeline(src, inflater)
    const out = Buffer.concat(chunks)
    result.inflatedLen = out.length
    result.match = out.length === plain.length && out.every((b: number, i: number) => b === plain[i])
  } catch (err: any) {
    result.error = err?.stack || String(err)
  }
  return result
}

/** Exercises WhatsApp media decryption end-to-end on an in-memory encrypted blob. */
export async function runMediaSelfTest() {
  const B: any = await loadBaileys()
  const C: any = await import('crypto')
  const out: Record<string, any> = {}
  try {
    const mediaKey = Buffer.from(C.randomBytes(32))
    const getMediaKeys = B.getMediaKeys || (await import('@whiskeysockets/baileys/lib/Utils/messages-media.js')).getMediaKeys
    const downloadEncryptedContent =
      B.downloadEncryptedContent || (await import('@whiskeysockets/baileys/lib/Utils/messages-media.js')).downloadEncryptedContent
    const keys = await getMediaKeys(mediaKey, 'image')
    out.keyTypes = { iv: keys.iv?.constructor?.name, cipherKey: keys.cipherKey?.constructor?.name, macKey: keys.macKey?.constructor?.name }
    const plain = Buffer.from('hello-whatsapp-image-'.repeat(200), 'utf8')
    const c = C.createCipheriv('aes-256-cbc', keys.cipherKey, keys.iv)
    const enc = Buffer.concat([c.update(plain), c.final()])
    const h = C.createHmac('sha256', keys.macKey).update(keys.iv).update(enc)
    const mac = Buffer.from(h.digest()).subarray(0, 10)
    const payload = Buffer.concat([enc, mac])
    const url = URL.createObjectURL(new Blob([payload]))
    const stream = await downloadEncryptedContent(url, keys, {})
    const chunks: any[] = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    const got = Buffer.concat(chunks)
    let mismatch = -1; for (let i = 0; i < Math.min(got.length, plain.length); i++) { if (got[i] !== plain[i]) { mismatch = i; break } }
    out.ok = got.length === plain.length && mismatch === -1
    out.mismatch = mismatch
    out.plainTail = Array.from(plain.slice(-12))
    out.gotTail = Array.from(got.slice(-20))
    out.gotHead = Array.from(got.slice(0, 12))
    out.plainHead = Array.from(plain.slice(0, 12))
    out.plainLen = plain.length
    out.gotLen = got.length
    URL.revokeObjectURL(url)
  } catch (e: any) {
    out.error = e?.stack || String(e)
  }
  return out
}

/** Exercises outbound media encryption (memfs temp file) + stream upload conversion. */
export async function runUploadSelfTest() {
  const B: any = await loadBaileys()
  const { createReadStream, promises: fsp } = await import('fs')
  const { Readable } = await import('stream')
  const out: Record<string, any> = {}
  try {
    const plain = Buffer.from('hello-file-upload-'.repeat(200), 'utf8')
    const res = await B.encryptedStream(plain, 'document', {})
    out.hasEncPath = typeof res.encFilePath === 'string'
    const enc = await fsp.readFile(res.encFilePath)
    out.fileLength = res.fileLength
    out.encLen = enc.length
    out.macLen = res.mac?.length
    out.encOk = enc.length >= res.fileLength + 10 && enc.length - res.fileLength - 10 <= 16
    const web = Readable.toWeb(createReadStream(res.encFilePath))
    out.webType = web?.constructor?.name
    const ab = await new Response(web as any).arrayBuffer()
    out.webLen = ab.byteLength
    out.webOk = ab.byteLength === enc.length
  } catch (e: any) {
    out.error = e?.stack || String(e)
  }
  return out
}
