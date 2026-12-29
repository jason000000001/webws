// Desktop notification + notification sound helpers.
// Sound is synthesized locally (WAV data URL) and works after the first user
// gesture; desktop notifications use the browser Notification API, which
// requires a secure context (HTTPS or localhost) and granted permission.

let beepAudio: HTMLAudioElement | null = null
let beepUrl = ''
let audioCtx: AudioContext | null = null
let audioUnlocked = false

function makeBeepWavDataUrl(freq = 880, duration = 0.2, sampleRate = 22050): string {
  const samples = Math.floor(sampleRate * duration)
  const buffer = new ArrayBuffer(44 + samples * 2)
  const view = new DataView(buffer)
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + samples * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) {
    const t = i / sampleRate
    const attack = Math.min(1, t / 0.008)
    const release = Math.max(0, 1 - t / duration)
    const env = attack * release * release
    // Two-tone WhatsApp-like blip
    const tone = Math.sin(2 * Math.PI * freq * t) * 0.32 + Math.sin(2 * Math.PI * freq * 1.5 * t) * 0.12
    const sample = Math.max(-1, Math.min(1, tone * env))
    view.setInt16(44 + i * 2, Math.round(sample * 0x7fff), true)
  }
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return `data:audio/wav;base64,${btoa(binary)}`
}

function ensureBeepAudio(): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null
  if (!beepAudio) {
    beepUrl = makeBeepWavDataUrl()
    beepAudio = new Audio(beepUrl)
    beepAudio.preload = 'auto'
  }
  return beepAudio
}

function getAudioContext(): AudioContext | null {
  try {
    if (!audioCtx) {
      const AC = (window as any).AudioContext || (window as any).webkitAudioContext
      if (!AC) return null
      audioCtx = new AC()
    }
    return audioCtx
  } catch {
    return null
  }
}

function playWebAudioBeep(): boolean {
  try {
    const ctx = getAudioContext()
    if (!ctx) return false
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(880, now)
    osc.frequency.exponentialRampToValueAtTime(1320, now + 0.08)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.32)
    return true
  } catch {
    return false
  }
}

/** Call from a user gesture so later websocket-triggered sounds are allowed to play. */
export function unlockAudio() {
  if (audioUnlocked) return
  audioUnlocked = true
  try {
    const audio = ensureBeepAudio()
    if (audio) {
      const prevMuted = audio.muted
      audio.muted = true
      const p = audio.play()
      if (p && typeof p.then === 'function') {
        p.then(() => {
          audio.pause()
          audio.currentTime = 0
          audio.muted = prevMuted
        }).catch(() => {
          audio.muted = prevMuted
        })
      } else {
        audio.pause()
        audio.muted = prevMuted
      }
    }
  } catch {
    // ignore
  }
  try {
    const ctx = getAudioContext()
    if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => {})
  } catch {
    // ignore
  }
}

/** Play the new-message notification sound. */
export function playBeep() {
  try {
    const audio = ensureBeepAudio()
    if (audio) {
      audio.currentTime = 0
      const p = audio.play()
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          playWebAudioBeep()
        })
      }
      return
    }
  } catch {
    // fall through to WebAudio
  }
  playWebAudioBeep()
}

let ringTimer: any = null
let ringOsc: OscillatorNode[] = []

/** One ring of a call ringtone: a two-tone chime for an incoming call, a soft tone for an outgoing one. */
function playRingTone(incoming: boolean) {
  try {
    const ctx = getAudioContext()
    if (!ctx) return
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    const now = ctx.currentTime
    const gain = ctx.createGain()
    gain.connect(ctx.destination)
    const tones = incoming ? [[880, 0], [1320, 0.18]] : [[440, 0]]
    for (const [freq, delay] of tones) {
      const osc = ctx.createOscillator()
      osc.type = incoming ? 'sine' : 'triangle'
      osc.frequency.setValueAtTime(freq, now + delay)
      gain.gain.setValueAtTime(0.0001, now + delay)
      gain.gain.exponentialRampToValueAtTime(incoming ? 0.12 : 0.05, now + delay + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + (incoming ? 0.5 : 0.9))
      osc.connect(gain)
      osc.start(now + delay)
      osc.stop(now + delay + 1)
      ringOsc.push(osc)
    }
  } catch {
    // ignore
  }
}

/** Rings until `stopRingtone()`: every two seconds while a call rings or is being placed. */
export function startRingtone(kind: 'incoming' | 'outgoing') {
  stopRingtone()
  playRingTone(kind === 'incoming')
  ringTimer = setInterval(() => playRingTone(kind === 'incoming'), 2000)
}

export function stopRingtone() {
  if (ringTimer) clearInterval(ringTimer)
  ringTimer = null
  for (const osc of ringOsc) {
    try {
      osc.stop()
    } catch {
      // ignore
    }
  }
  ringOsc = []
}

export interface NotificationSupport {
  /** Whether the browser Notification API is available (secure context). */
  supported: boolean
  permission: NotificationPermission
  /** True when the page is served over plain HTTP (not localhost), where notifications are blocked. */
  insecure: boolean
  /** Human-readable reason when notifications are unavailable/blocked. */
  reason?: string
}

export function getNotificationSupport(): NotificationSupport {
  const insecure = typeof window !== 'undefined' && window.isSecureContext === false
  if (typeof Notification === 'undefined') {
    return {
      supported: false,
      permission: 'denied',
      insecure,
      reason: insecure ? '当前页面不是 HTTPS/localhost 安全环境，浏览器不提供系统通知' : '当前浏览器不支持桌面通知',
    }
  }
  const permission = Notification.permission
  if (insecure) {
    return {
      supported: false,
      permission,
      insecure: true,
      reason: '当前页面通过 HTTP 访问，浏览器禁止系统通知（需要 HTTPS 或 localhost）',
    }
  }
  return { supported: true, permission, insecure: false }
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  const info = getNotificationSupport()
  if (!info.supported) return info.permission
  if (Notification.permission === 'granted') return 'granted'
  if (Notification.permission === 'denied') return 'denied'
  try {
    return await Notification.requestPermission()
  } catch {
    return Notification.permission
  }
}

export function showDesktopNotification(opts: {
  title: string
  body: string
  tag?: string
  icon?: string | null
  onClick?: () => void
}): boolean {
  const info = getNotificationSupport()
  if (!info.supported || Notification.permission !== 'granted') return false
  try {
    const n = new Notification(opts.title, {
      body: opts.body,
      tag: opts.tag,
      icon: opts.icon || undefined,
    })
    n.onclick = () => {
      try {
        window.focus()
      } catch {
        // ignore
      }
      try {
        opts.onClick?.()
      } catch {
        // ignore
      }
      try {
        n.close()
      } catch {
        // ignore
      }
    }
    return true
  } catch {
    return false
  }
}
