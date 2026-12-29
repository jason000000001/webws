// Browser media for one call: the microphone and camera go in, the peer's audio
// and video come out.
//
// The engine speaks PCM (s16le, mono, 16 kHz, 60 ms frames) and H.264 Annex-B
// access units. The browser side is built at exactly those rates, with Web Audio
// (AudioWorklet) and WebCodecs, so nothing is resampled or transcoded twice. The
// frames are handed to the engine through its own player contract: for audio a
// push source that plays no clock of its own (the audio card's clock is the
// reference), for video its VideoPlayer, which paces access units at the
// resource's frame rate.

import type { Call, VoipModule } from './calls'

/** Streams video frames out of a camera track; Chromium only, absent from the DOM lib. */
declare class MediaStreamTrackProcessor {
  constructor(init: { track: MediaStreamTrack })
  readable: ReadableStream<VideoFrame>
}

/** Audio format at the engine boundary. */
export const CALL_SAMPLE_RATE = 16000
export const CALL_FRAME_SAMPLES = 960
/** Sent and requested frame rate for video calls. */
export const CALL_VIDEO_FPS = 15
/** Constrained Baseline, the profile the engine packetizes. */
export const CALL_VIDEO_CODEC = 'avc1.42E01F'
/** Keyframes at least this often, so a lost picture does not linger. */
const KEYFRAME_INTERVAL_MS = 2000
/** Playout cushion. More than this queued and the oldest frames are dropped. */
const MAX_QUEUED_AUDIO_FRAMES = 8

export type CallMediaErrorKind = 'microphone' | 'camera' | 'audio-context' | 'unsupported'

export class CallMediaError extends Error {
  constructor(
    public readonly kind: CallMediaErrorKind,
    message: string,
  ) {
    super(message)
    this.name = 'CallMediaError'
  }
}

const MIC_WORKLET = `
// Buffers 128-sample renders into 960-sample s16 frames for the engine.
const FRAME = ${CALL_FRAME_SAMPLES}
class MicFrameProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new Int16Array(FRAME)
    this.filled = 0
  }
  process(inputs) {
    const input = inputs[0] && inputs[0][0]
    if (!input) return true
    let i = 0
    while (i < input.length) {
      const n = Math.min(FRAME - this.filled, input.length - i)
      for (let k = 0; k < n; k++) {
        const v = Math.max(-1, Math.min(1, input[i + k]))
        this.frame[this.filled++] = v < 0 ? v * 32768 : v * 32767
      }
      i += n
      if (this.filled === FRAME) {
        this.port.postMessage(this.frame.slice())
        this.filled = 0
      }
    }
    return true
  }
}
registerProcessor('webws-call-mic', MicFrameProcessor)
`

const SPEAKER_WORKLET = `
// Plays s16 frames from a small queue; silence while it is empty.
const MAX_QUEUED = ${MAX_QUEUED_AUDIO_FRAMES}
class SpeakerFrameProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.queue = []
    this.samples = new Float32Array(0)
    this.pos = 0
    this.port.onmessage = (event) => {
      if (!event.data || !event.data.frame) return
      this.queue.push(event.data.frame)
      while (this.queue.length > MAX_QUEUED) this.queue.shift()
    }
  }
  process(inputs, outputs) {
    const out = outputs[0][0]
    let i = 0
    while (i < out.length) {
      if (this.pos >= this.samples.length) {
        const next = this.queue.shift()
        if (!next) {
          out.fill(0, i)
          break
        }
        this.samples = Float32Array.from(next, (v) => v / 32768)
        this.pos = 0
      }
      const n = Math.min(out.length - i, this.samples.length - this.pos)
      out.set(this.samples.subarray(this.pos, this.pos + n), i)
      this.pos += n
      i += n
    }
    return true
  }
}
registerProcessor('webws-call-speaker', SpeakerFrameProcessor)
`

let workletUrl: string | null = null
function workletModuleUrl(): string {
  if (!workletUrl) {
    workletUrl = URL.createObjectURL(
      new Blob([MIC_WORKLET + SPEAKER_WORKLET], { type: 'application/javascript' }),
    )
  }
  return workletUrl
}

/** Feeds microphone frames to every subscribed call as they arrive. */
class MicFrameSource {
  private sinks = new Set<{ ready(): boolean; writeFrame(frame: Int16Array): void }>()

  constructor(node: AudioWorkletNode) {
    node.port.onmessage = (event: MessageEvent) => {
      const frame = event.data as Int16Array
      if (!(frame instanceof Int16Array) || frame.length !== CALL_FRAME_SAMPLES) return
      for (const sink of this.sinks) if (sink.ready()) sink.writeFrame(frame)
    }
  }

  subscribe(sink: { ready(): boolean; writeFrame(frame: Int16Array): void }) {
    this.sinks.add(sink)
  }

  unsubscribe(sink: { ready(): boolean; writeFrame(frame: Int16Array): void }) {
    this.sinks.delete(sink)
  }
}

/** What the engine's VideoPlayer reads: one encoded access unit per frame interval. */
class CameraVideoSource {
  readonly fps: number
  error: Error | undefined
  private frames: { data: Uint8Array; keyframe: boolean }[] = []
  private encoder: VideoEncoder | null = null
  private keyframeWanted = true
  private lastKeyframeAt = 0
  private lastEncodedAt = -1e9
  private frameIntervalUs: number
  private stopped = false
  private reader: ReadableStreamDefaultReader<any> | null = null
  private sampler: HTMLVideoElement | null = null
  private samplerTimer: any = null

  constructor(
    private stream: MediaStream,
    fps: number,
  ) {
    this.fps = fps
    this.frameIntervalUs = 1_000_000 / fps
  }

  get ended() {
    return this.stopped && this.frames.length === 0
  }

  get readable() {
    return this.frames.length > 0
  }

  read() {
    const frame = this.frames.shift()
    if (!frame) return undefined
    // The VideoPlayer overrides these; the engine wants the data only.
    return { data: frame.data, keyframe: frame.keyframe, timestamp: 0, duration: 0 }
  }

  requestKeyframe() {
    this.keyframeWanted = true
    return true
  }

  destroy() {
    this.stopped = true
    try {
      this.reader?.cancel()
    } catch {
      // ignore
    }
    if (this.samplerTimer) cancelAnimationFrame(this.samplerTimer)
    if (this.sampler) {
      this.sampler.pause()
      this.sampler.srcObject = null
    }
    try {
      this.encoder?.close()
    } catch {
      // ignore
    }
    this.encoder = null
    this.frames = []
    for (const track of this.stream.getTracks()) track.stop()
  }

  async start() {
    if (typeof VideoEncoder === 'undefined') {
      this.error = new CallMediaError('unsupported', '此浏览器不支持视频编码（WebCodecs）')
      return
    }
    const track = this.stream.getVideoTracks()[0]
    if (!track || track.readyState !== 'live') {
      this.error = new CallMediaError('camera', '没有可用的摄像头画面')
      return
    }
    const settings = track.getSettings()
    const width = settings.width || 640
    const height = settings.height || 480
    const encoder = new VideoEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        this.frames.push({ data, keyframe: chunk.type === 'key' })
        // The player paces at fps; a burst from the encoder must not pile up.
        while (this.frames.length > 4) this.frames.shift()
      },
      error: (err) => {
        this.error = new CallMediaError('camera', `视频编码失败：${err.message}`)
      },
    })
    encoder.configure({
      codec: CALL_VIDEO_CODEC,
      width,
      height,
      bitrate: width >= 1280 ? 2_000_000 : width >= 640 ? 1_000_000 : 500_000,
      framerate: this.fps,
      latencyMode: 'realtime',
      avc: { format: 'annexb' },
    })
    this.encoder = encoder
    if (typeof MediaStreamTrackProcessor !== 'undefined') {
      const processor = new MediaStreamTrackProcessor({ track })
      const reader = processor.readable.getReader()
      this.reader = reader
      // Runs until the track ends; it must not hold up the call.
      void this.pump(reader)
    } else {
      await this.sampleVideoElement(track)
    }
  }

  private async pump(reader: ReadableStreamDefaultReader<any>) {
    try {
      for (;;) {
        const { value: frame, done } = await reader.read()
        if (done || this.stopped) break
        this.encode(frame)
      }
    } catch {
      // track ended
    }
  }

  /** Without MediaStreamTrackProcessor (Firefox, Safari), frames are read off a video element. */
  private async sampleVideoElement(track: MediaStreamTrack) {
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = new MediaStream([track])
    this.sampler = video
    try {
      await video.play()
    } catch {
      return
    }
    const tick = async () => {
      if (this.stopped) return
      if (video.readyState >= 2 && video.videoWidth) {
        try {
          this.encode(new VideoFrame(video, { timestamp: Math.round(performance.now() * 1000) }))
        } catch {
          // ignore a failed grab
        }
      }
      this.samplerTimer = requestAnimationFrame(tick)
    }
    this.samplerTimer = requestAnimationFrame(tick)
  }

  private encode(frame: VideoFrame) {
    const encoder = this.encoder
    if (!encoder || encoder.state !== 'configured' || this.stopped) {
      frame.close()
      return
    }
    const timestamp = frame.timestamp
    // Hold to fps when the camera runs faster, and shed frames over a backlog.
    if (timestamp - this.lastEncodedAt < this.frameIntervalUs * 0.9 || encoder.encodeQueueSize > 3) {
      frame.close()
      return
    }
    const now = performance.now()
    const keyFrame = this.keyframeWanted || now - this.lastKeyframeAt >= KEYFRAME_INTERVAL_MS
    try {
      encoder.encode(frame, { keyFrame })
      this.lastEncodedAt = timestamp
      if (keyFrame) {
        this.keyframeWanted = false
        this.lastKeyframeAt = now
      }
    } catch {
      // ignore a rejected frame
    } finally {
      frame.close()
    }
  }
}

export interface CallMediaOptions {
  video: boolean
  fps?: number
  /** Draws the peer's video frames. */
  renderFrame?: ((frame: VideoFrame) => void) | null
}

/**
 * The browser's audio and video devices for a call. Open it from inside the
 * click that answered or placed the call, so the audio context may start, then
 * attach the call once the engine has one.
 */
export class CallMedia {
  private ctx: AudioContext | null = null
  private micStream: MediaStream | null = null
  private cameraStream: MediaStream | null = null
  private micNode: AudioWorkletNode | null = null
  private speakerNode: AudioWorkletNode | null = null
  private micSource: MicFrameSource | null = null
  private audioSubscription: { unsubscribe(): void } | null = null
  private rxStream: any = null
  private call: Call | null = null
  private videoSubscription: { unsubscribe(): void } | null = null
  private videoPlayer: any = null
  private camera: CameraVideoSource | null = null
  private decoder: VideoDecoder | null = null
  private frameListener: ((frame: any) => void) | null = null
  private muted = false
  private videoWanted: boolean
  private stopped = false

  private constructor(
    private readonly options: CallMediaOptions,
    private readonly voip: VoipModule,
  ) {
    this.videoWanted = options.video
  }

  /** Opens the microphone (and the camera for a video call). Resolves with nothing attached yet. */
  static async open(options: CallMediaOptions, voip: VoipModule): Promise<CallMedia> {
    if (typeof AudioWorkletNode === 'undefined') {
      throw new CallMediaError('unsupported', '此浏览器不支持通话所需的音频处理（AudioWorklet）')
    }
    const media = new CallMedia(options, voip)
    try {
      await media.openDevices()
    } catch (err) {
      media.stop()
      throw err
    }
    return media
  }

  /** The camera track, for a local preview. */
  get localStream(): MediaStream | null {
    return this.cameraStream
  }

  get micMuted() {
    return this.muted
  }

  /** Feeds a live call with the open devices. */
  attach(call: Call) {
    if (this.call || this.stopped) return
    this.call = call
    this.audioSubscription = (call as any).subscribe(this.micSource)
    const rx = call.receiver.subscribe()
    this.rxStream = rx
    rx.on('data', (chunk: Uint8Array) => {
      if (this.stopped) return
      // A copy: structured clone would otherwise copy the chunk's whole backing buffer.
      this.speakerNode!.port.postMessage({ frame: new Uint8Array(chunk) })
    })
    if (typeof VideoDecoder !== 'undefined' && this.options.renderFrame) {
      const listener = (frame: any) => this.decode(frame)
      this.frameListener = listener
      call.videoReceiver.on('frame', listener)
    }
    if (this.videoWanted) this.playCamera()
  }

  private async openDevices() {
    let ctx: AudioContext
    try {
      ctx = new AudioContext({ sampleRate: CALL_SAMPLE_RATE, latencyHint: 'interactive' })
      this.ctx = ctx
      if (ctx.state === 'suspended') await ctx.resume()
      await ctx.audioWorklet.addModule(workletModuleUrl())
    } catch (err: any) {
      throw new CallMediaError('audio-context', `无法启动音频：${err?.message || err}`)
    }

    let micStream: MediaStream
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch (err: any) {
      const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError'
      throw new CallMediaError(
        'microphone',
        denied ? '未授权使用麦克风，无法进行通话' : `无法打开麦克风：${err?.message || err}`,
      )
    }
    this.micStream = micStream

    // Microphone: the worklet node must reach the destination to be pulled; its
    // output is muted so it never loops back.
    const micNode = new AudioWorkletNode(ctx, 'webws-call-mic', { numberOfOutputs: 1, outputChannelCount: [1] })
    const silent = ctx.createGain()
    silent.gain.value = 0
    ctx.createMediaStreamSource(micStream).connect(micNode)
    micNode.connect(silent)
    silent.connect(ctx.destination)
    this.micNode = micNode
    this.micSource = new MicFrameSource(micNode)

    // Speaker: the engine's decoded frames, with a little cushion for jitter.
    const speakerNode = new AudioWorkletNode(ctx, 'webws-call-speaker', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    })
    speakerNode.connect(ctx.destination)
    this.speakerNode = speakerNode

    if (this.videoWanted) await this.openCamera()
  }

  private decode(frame: any) {
    if (this.stopped) return
    let decoder = this.decoder
    if (!decoder) {
      // Reset after an error: wait for a keyframe to start again.
      if (!frame.keyframe) return
      decoder = new VideoDecoder({
        output: (out) => {
          try {
            this.options.renderFrame?.(out)
          } finally {
            out.close()
          }
        },
        error: () => {
          this.decoder = null
          this.call?.requestKeyframe()
        },
      })
      decoder.configure({ codec: CALL_VIDEO_CODEC, optimizeForLatency: true })
      this.decoder = decoder
    }
    if (decoder.state !== 'configured') return
    if (decoder.decodeQueueSize > 6) {
      // Behind: drop until the next keyframe rather than show stale pictures.
      try {
        decoder.reset()
      } catch {
        // ignore
      }
      return
    }
    try {
      decoder.decode(
        new EncodedVideoChunk({
          type: frame.keyframe ? 'key' : 'delta',
          timestamp: (frame.timestamp ?? 0) * 1000,
          data: frame.data,
        }),
      )
    } catch {
      // ignore a malformed unit
    }
  }

  private async openCamera() {
    let cameraStream: MediaStream
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: this.options.fps ?? CALL_VIDEO_FPS, max: 30 },
        },
      })
    } catch (err: any) {
      const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError'
      throw new CallMediaError('camera', denied ? '未授权使用摄像头' : `无法打开摄像头：${err?.message || err}`)
    }
    this.cameraStream = cameraStream
    const camera = new CameraVideoSource(cameraStream, this.options.fps ?? CALL_VIDEO_FPS)
    this.camera = camera
    await camera.start()
    if (camera.error) throw camera.error
    if (this.call) this.playCamera()
  }

  /** Starts sending the open camera, through the engine's VideoPlayer. */
  private playCamera() {
    const call = this.call
    const camera = this.camera
    if (!call || !camera) return
    if (!this.videoPlayer) {
      this.videoPlayer = this.voip.createVideoPlayer()
      this.videoSubscription = (call as any).subscribe(this.videoPlayer)
    }
    this.videoPlayer.play(camera)
  }

  /** Mutes or unmutes the microphone on the wire and at the track. */
  async setMuted(muted: boolean) {
    this.muted = muted
    for (const track of this.micStream?.getAudioTracks() ?? []) track.enabled = !muted
    await this.call?.setMuted(muted)
  }

  /** Turns our video on or off; the peer's video keeps arriving either way. */
  async setVideoEnabled(enabled: boolean) {
    this.videoWanted = enabled
    const call = this.call
    if (enabled) {
      if (!this.cameraStream || this.cameraStream.getVideoTracks().every((t) => t.readyState === 'ended')) {
        await this.openCamera()
      }
      if (call) {
        const sending = call.videoEnabled
        if (!sending) await call.startVideo()
        else await call.resumeVideo()
      }
      this.videoPlayer?.requestKeyframe()
      return
    }
    if (call?.videoEnabled) await call.stopVideo()
    this.camera?.destroy()
    this.camera = null
    this.cameraStream = null
    this.videoPlayer?.stop()
  }

  /** Switches playback to another output device, where the browser allows it. */
  async setSinkId(sinkId: string | null): Promise<boolean> {
    const ctx: any = this.ctx
    if (!ctx || typeof ctx.setSinkId !== 'function') return false
    await ctx.setSinkId(sinkId ?? '')
    return true
  }

  /** Releases every device and node. Idempotent. */
  stop() {
    if (this.stopped) return
    this.stopped = true
    const call = this.call
    if (call) {
      try {
        this.audioSubscription?.unsubscribe()
      } catch {
        // ignore
      }
      try {
        this.videoSubscription?.unsubscribe()
      } catch {
        // ignore
      }
      try {
        if (this.frameListener) call.videoReceiver.off('frame', this.frameListener)
      } catch {
        // ignore
      }
    }
    try {
      this.rxStream?.destroy()
    } catch {
      // ignore
    }
    this.camera?.destroy()
    this.camera = null
    try {
      this.decoder?.close()
    } catch {
      // ignore
    }
    this.decoder = null
    try {
      this.videoPlayer?.stop()
    } catch {
      // ignore
    }
    for (const stream of [this.micStream, this.cameraStream]) {
      for (const track of stream?.getTracks() ?? []) track.stop()
    }
    this.micStream = null
    this.cameraStream = null
    try {
      this.micNode?.disconnect()
    } catch {
      // ignore
    }
    try {
      this.speakerNode?.disconnect()
    } catch {
      // ignore
    }
    try {
      void this.ctx?.close()
    } catch {
      // ignore
    }
    this.ctx = null
  }
}
