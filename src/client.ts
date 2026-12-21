/** Always-listening local wake phrase inside DSH.
 *  A client-only plugin: it owns the microphone, posts complete utterances to the
 *  already-installed DSH speech Remote, matches the wake phrase, and submits the
 *  remaining text to the session that was current when listening started.
 */
import { matchWakePrefix } from './wake'

declare global {
  interface Window {
    __ModuleLoader__?: { load(definition: { id: string; factory(require: (name: string) => any): any }): void }
  }
}

const NS = 'voice-wake'
const WAKE_PHRASES = ['大肥鱼'] as const
const SPEECH_PROVIDER = 'sensevoice-local'
const SPEECH_LANGUAGE = 'auto'
const CALIBRATE_MS = 700
const PREROLL_MS = 300
const SILENCE_MS = 650
const MAX_UTTERANCE_MS = 12000
const AWAIT_COMMAND_MS = 10000
const REQUEST_TIMEOUT_MS = 30000
const MIN_ENTER_RMS = 0.015
const WAKE_BRIDGE_URL = 'http://127.0.0.1:47320/client/voice-wake'
const WAKE_BRIDGE_RETRY_MS = 15000
const WAKE_AWAKE_AFTER_WAKE_MS = 3000
const WAKE_SEND_LINGER_MS = 1800

const zh = {
  start: '开启语音唤醒',
  stop: '停止语音唤醒',
  retry: '重试语音唤醒',
  idleHint: '唤醒词：{phrase}',
  starting: '正在打开麦克风…',
  calibrating: '正在校准环境噪声…',
  listening: '正在监听。说「大肥鱼，……」',
  awaiting: '已唤醒，请在 10 秒内说指令',
  transcribing: '正在识别…',
  sending: '正在发送到开始聆听时的会话…',
  heard: '最近听到：{text}',
  sent: '已发送：{text}',
  errorPermission: '麦克风权限被拒绝',
  errorDevice: '没有找到可用的麦克风',
  errorUnavailable: '当前环境不支持麦克风采集',
  errorTranscribe: '语音识别失败：{detail}',
  errorSend: '发送失败：{detail}',
  errorUnknown: '语音唤醒发生错误：{detail}',
  errorAwaitTimeout: '等待指令超时，未发送。请重新说「大肥鱼」。',
  statusLabel: '语音唤醒状态',
} as const

const en: Record<keyof typeof zh, string> = {
  start: 'Start voice wake',
  stop: 'Stop voice wake',
  retry: 'Retry voice wake',
  idleHint: 'Wake phrase: {phrase}',
  starting: 'Opening microphone…',
  calibrating: 'Calibrating room noise…',
  listening: 'Listening. Say “大肥鱼, …”',
  awaiting: 'Awake — say your command within 10 seconds',
  transcribing: 'Transcribing…',
  sending: 'Sending to the conversation where listening started…',
  heard: 'Heard: {text}',
  sent: 'Sent: {text}',
  errorPermission: 'Microphone permission was denied',
  errorDevice: 'No microphone was found',
  errorUnavailable: 'Microphone capture is unavailable',
  errorTranscribe: 'Speech recognition failed: {detail}',
  errorSend: 'Sending failed: {detail}',
  errorUnknown: 'Voice wake failed: {detail}',
  errorAwaitTimeout: 'No command arrived in time — nothing was sent. Say “大肥鱼” again.',
  statusLabel: 'Voice wake status',
}

type Phase = 'idle' | 'starting' | 'calibrating' | 'listening' | 'transcribing' | 'sending' | 'error'
type ErrorKey = '' | 'errorPermission' | 'errorDevice' | 'errorUnavailable' | 'errorTranscribe' | 'errorSend' | 'errorUnknown' | 'errorAwaitTimeout'

interface Snapshot {
  readonly phase: Phase
  readonly awaiting: boolean
  readonly heard: string
  readonly sent: string
  readonly errorKey: ErrorKey
  readonly errorDetail: string
}

const INITIAL: Snapshot = { phase: 'idle', awaiting: false, heard: '', sent: '', errorKey: '', errorDetail: '' }
const ACTIVE: ReadonlySet<Phase> = new Set<Phase>(['starting', 'calibrating', 'listening', 'transcribing', 'sending'])

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function classifyError(error: unknown): ErrorKey {
  const name = error !== null && typeof error === 'object' && 'name' in error ? String((error as { name?: unknown }).name) : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'errorPermission'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'errorDevice'
  if (name === 'NotSupportedError') return 'errorUnavailable'
  return 'errorUnknown'
}

function concatSamples(chunks: readonly Float32Array[]): Float32Array {
  let length = 0
  for (const chunk of chunks) length += chunk.length
  const result = new Float32Array(length)
  let offset = 0
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length }
  return result
}

function resampleLinear(input: Float32Array, from: number, to = 16000): Float32Array {
  if (input.length === 0 || from === to) return input
  const outLength = Math.max(1, Math.floor(input.length * to / from))
  const result = new Float32Array(outLength)
  const ratio = from / to
  for (let i = 0; i < outLength; i++) {
    const position = i * ratio
    const index = Math.floor(position)
    const fraction = position - index
    const a = input[Math.min(index, input.length - 1)] ?? 0
    const b = input[Math.min(index + 1, input.length - 1)] ?? a
    result[i] = a + (b - a) * fraction
  }
  return result
}

/** Encode mono float32 at 16 kHz as the canonical PCM16 WAV accepted by the speech Remote. */
function encodeWavBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at: number, value: string): void => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i) }
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]!))
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

class WakeController {
  private snapshot: Snapshot = INITIAL
  private readonly listeners = new Set<() => void>()
  private token = 0
  private targetSessionId: string | null = null

  private stream: MediaStream | null = null
  private audio: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  private sink: GainNode | null = null
  private sampleRate = 16000

  private preRoll: Float32Array[] = []
  private preRollSamples = 0
  private utterance: Float32Array[] = []
  private utteranceSamples = 0
  private inUtterance = false
  private utteranceStartedAt = 0
  private loudBlocks = 0
  private silenceMs = 0
  private calMs = 0
  private calSamples = 0
  private calSq = 0
  private noiseFloor = 0
  private enterThreshold = 0.02
  private exitThreshold = 0.012

  private awaitingUntil: number | null = null
  private awaitTimer: ReturnType<typeof setTimeout> | undefined
  private pendingAbort: AbortController | null = null
  private lastLevel = 0
  private awakeUntil = 0
  private wakeTimer: ReturnType<typeof setInterval> | undefined
  private wakePublishBusy = false
  private wakePublishQueued = false
  private wakeBridgeRetryAt = 0

  constructor(private readonly remote: any) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getSnapshot = (): Snapshot => this.snapshot

  isActive(): boolean {
    return ACTIVE.has(this.snapshot.phase)
  }

  private update(patch: Partial<Snapshot>): void {
    let changed = false
    for (const key of Object.keys(patch) as Array<keyof Snapshot>) {
      if (patch[key] !== this.snapshot[key]) { changed = true; break }
    }
    if (!changed) return
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of [...this.listeners]) listener()
    this.publishWake()
  }

  private wakeState(): { state: 'idle' | 'listening' | 'awake'; level: number; awakeUntil: number } {
    const now = Date.now()
    if (!ACTIVE.has(this.snapshot.phase)) return { state: 'idle', level: 0, awakeUntil: 0 }
    const awake = this.awakeUntil > now || this.snapshot.phase === 'sending'
    return {
      state: awake ? 'awake' : 'listening',
      level: this.lastLevel,
      awakeUntil: awake && this.awakeUntil > now ? this.awakeUntil : 0,
    }
  }

  private publishWake(): void {
    if (Date.now() < this.wakeBridgeRetryAt) return
    this.wakePublishQueued = true
    if (this.wakePublishBusy) return
    this.wakePublishBusy = true
    void (async () => {
      try {
        while (this.wakePublishQueued) {
          this.wakePublishQueued = false
          const body = JSON.stringify(this.wakeState())
          try {
            const response = await fetch(WAKE_BRIDGE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
            if (!response.ok) throw new Error('HTTP ' + response.status)
            this.wakeBridgeRetryAt = 0
          } catch (_error) {
            // Strip Pulse/the bridge is optional. Retry at a low rate instead of logging network errors.
            this.wakeBridgeRetryAt = Date.now() + WAKE_BRIDGE_RETRY_MS
            break
          }
        }
      } finally {
        this.wakePublishBusy = false
        if (this.wakePublishQueued) this.publishWake()
      }
    })()
  }

  private startWakePublisher(): void {
    if (this.wakeTimer !== undefined) return
    this.publishWake()
    this.wakeTimer = setInterval(() => { this.publishWake() }, 100)
  }

  private stopWakePublisher(): void {
    if (this.wakeTimer !== undefined) { clearInterval(this.wakeTimer); this.wakeTimer = undefined }
  }

  private resetCapture(): void {
    this.preRoll = []
    this.preRollSamples = 0
    this.utterance = []
    this.utteranceSamples = 0
    this.inUtterance = false
    this.utteranceStartedAt = 0
    this.loudBlocks = 0
    this.silenceMs = 0
    this.calMs = 0
    this.calSamples = 0
    this.calSq = 0
    this.noiseFloor = 0
    this.enterThreshold = 0.02
    this.exitThreshold = 0.012
    this.lastLevel = 0
  }

  private clearAwaitTimer(): void {
    if (this.awaitTimer !== undefined) { clearTimeout(this.awaitTimer); this.awaitTimer = undefined }
  }

  private armAwaitTimer(): void {
    this.clearAwaitTimer()
    const deadline = this.awaitingUntil
    if (deadline === null) return
    this.awaitTimer = setTimeout(() => {
      this.awaitTimer = undefined
      if (this.awaitingUntil !== deadline) return
      if (Date.now() < deadline) { this.armAwaitTimer(); return }
      // Keep awaitingUntil as the eligibility boundary: an utterance that began
      // before the deadline may still be coming through transcription/sending.
      const inProgress = this.snapshot.phase === 'transcribing' || this.snapshot.phase === 'sending'
        || (this.inUtterance && this.utteranceStartedAt <= deadline)
      if (inProgress) this.update({ awaiting: false })
      else this.update({ awaiting: false, errorKey: 'errorAwaitTimeout', errorDetail: '' })
    }, Math.max(0, deadline - Date.now()))
  }

  private teardownAudio(): void {
    this.stopWakePublisher()
    this.clearAwaitTimer()
    this.awaitingUntil = null
    this.awakeUntil = 0
    if (this.pendingAbort !== null) { this.pendingAbort.abort(); this.pendingAbort = null }
    if (this.processor !== null) { this.processor.onaudioprocess = null; try { this.processor.disconnect() } catch (_error) {}; this.processor = null }
    if (this.source !== null) { try { this.source.disconnect() } catch (_error) {}; this.source = null }
    if (this.sink !== null) { try { this.sink.disconnect() } catch (_error) {}; this.sink = null }
    if (this.stream !== null) { for (const track of this.stream.getTracks()) track.stop(); this.stream = null }
    const audio = this.audio
    this.audio = null
    if (audio !== null && audio.state !== 'closed') { void audio.close().catch(() => undefined) }
    this.resetCapture()
  }

  async toggle(sessionId: string): Promise<void> {
    if (this.isActive()) { this.stop(); return }
    await this.start(sessionId)
  }

  private async start(sessionId: string): Promise<void> {
    if (this.snapshot.phase !== 'idle' && this.snapshot.phase !== 'error') return
    const token = ++this.token
    this.targetSessionId = sessionId
    this.awakeUntil = 0
    this.lastLevel = 0
    this.update({ phase: 'starting', awaiting: false, heard: '', sent: '', errorKey: '', errorDetail: '' })
    this.startWakePublisher()
    try {
      const devices = navigator.mediaDevices
      if (devices === undefined || typeof devices.getUserMedia !== 'function') {
        throw Object.assign(new Error('getUserMedia is unavailable'), { name: 'NotSupportedError' })
      }
      const stream = await devices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false })
      if (token !== this.token) { for (const track of stream.getTracks()) track.stop(); return }
      this.stream = stream

      const Ctor = (window as any).AudioContext ?? (window as any).webkitAudioContext
      if (typeof Ctor !== 'function') throw Object.assign(new Error('Web Audio is unavailable'), { name: 'NotSupportedError' })
      let audio: AudioContext
      try { audio = new Ctor({ sampleRate: 16000 }) as AudioContext }
      catch (_error) { audio = new Ctor() as AudioContext }
      this.audio = audio
      await audio.resume()
      if (token !== this.token) return

      this.sampleRate = audio.sampleRate
      this.source = audio.createMediaStreamSource(stream)
      this.processor = audio.createScriptProcessor(1024, 1, 1)
      this.sink = audio.createGain()
      this.sink.gain.value = 0
      this.source.connect(this.processor)
      this.processor.connect(this.sink)
      this.sink.connect(audio.destination)
      this.processor.onaudioprocess = (event: AudioProcessingEvent) => {
        if (token !== this.token) return
        const block = new Float32Array(event.inputBuffer.getChannelData(0))
        this.onBlock(block)
      }
      this.resetCapture()
      this.update({ phase: 'calibrating' })
    } catch (error) {
      if (token !== this.token) return
      this.fail(classifyError(error), errorMessage(error))
    }
  }

  private fail(errorKey: ErrorKey, errorDetail: string): void {
    this.token += 1
    this.teardownAudio()
    this.targetSessionId = null
    this.update({ phase: 'error', awaiting: false, heard: '', sent: '', errorKey, errorDetail })
  }

  stop(): void {
    this.token += 1
    this.teardownAudio()
    this.targetSessionId = null
    this.update({ phase: 'idle', awaiting: false, heard: '', sent: '', errorKey: '', errorDetail: '' })
  }

  dispose(): void {
    this.token += 1
    this.teardownAudio()
    this.targetSessionId = null
    this.update({ phase: 'idle', awaiting: false, heard: '', sent: '', errorKey: '', errorDetail: '' })
    this.listeners.clear()
  }

  private onBlock(block: Float32Array): void {
    if (block.length === 0) return
    const phase = this.snapshot.phase
    const blockMs = block.length / this.sampleRate * 1000
    let sq = 0
    for (let i = 0; i < block.length; i++) { const x = block[i]!; sq += x * x }
    const rms = Math.sqrt(sq / block.length)
    this.lastLevel = Math.min(1, rms * 8)

    if (phase === 'calibrating') {
      this.calSq += sq
      this.calSamples += block.length
      this.calMs += blockMs
      if (this.calMs >= CALIBRATE_MS) {
        this.noiseFloor = this.calSamples > 0 ? Math.sqrt(this.calSq / this.calSamples) : 0
        this.enterThreshold = Math.min(0.05, Math.max(MIN_ENTER_RMS, this.noiseFloor * 2.2))
        this.exitThreshold = Math.max(0.008, this.noiseFloor * 1.4)
        console.info('[voice-wake] calibrated noiseFloor=', this.noiseFloor.toFixed(4), 'enter=', this.enterThreshold.toFixed(4), 'exit=', this.exitThreshold.toFixed(4))
        this.resetSegmentOnly()
        this.update({ phase: 'listening' })
      }
      return
    }
    if (phase !== 'listening') return

    if (!this.inUtterance) {
      if (rms >= this.enterThreshold) this.loudBlocks += 1
      else this.loudBlocks = 0
      this.preRoll.push(block)
      this.preRollSamples += block.length
      const maxPreRoll = this.sampleRate * PREROLL_MS / 1000
      while (this.preRollSamples > maxPreRoll && this.preRoll.length > 1) {
        const removed = this.preRoll.shift()
        if (removed !== undefined) this.preRollSamples -= removed.length
      }
      if (this.loudBlocks >= 2) {
        this.inUtterance = true
        this.utteranceStartedAt = Date.now() - this.preRollSamples / this.sampleRate * 1000
        this.utterance = this.preRoll.slice()
        this.utteranceSamples = this.preRollSamples
        this.preRoll = []
        this.preRollSamples = 0
        this.loudBlocks = 0
        this.silenceMs = 0
      }
      return
    }

    this.utterance.push(block)
    this.utteranceSamples += block.length
    if (rms >= this.exitThreshold) this.silenceMs = 0
    else this.silenceMs += blockMs
    if (this.silenceMs >= SILENCE_MS || this.utteranceSamples >= this.sampleRate * MAX_UTTERANCE_MS / 1000) {
      const chunks = this.utterance
      const startedAt = this.utteranceStartedAt
      this.utteranceStartedAt = 0
      this.utterance = []
      this.utteranceSamples = 0
      this.inUtterance = false
      this.silenceMs = 0
      this.preRoll = []
      this.preRollSamples = 0
      this.loudBlocks = 0
      this.update({ phase: 'transcribing', sent: '', errorKey: '', errorDetail: '' })
      void this.processUtterance(chunks, startedAt, this.token)
    }
  }

  private resetSegmentOnly(): void {
    this.preRoll = []
    this.preRollSamples = 0
    this.utterance = []
    this.utteranceSamples = 0
    this.inUtterance = false
    this.utteranceStartedAt = 0
    this.loudBlocks = 0
    this.silenceMs = 0
  }

  private async processUtterance(chunks: Float32Array[], startedAt: number, token: number): Promise<void> {
    try {
      const native = concatSamples(chunks)
      const samples = resampleLinear(native, this.sampleRate, 16000)
      if (samples.length < 1600) { this.update({ phase: 'listening' }); return }
      const abort = new AbortController()
      this.pendingAbort = abort
      const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS)
      let result: any
      try {
        result = await this.remote.speech.transcribe({
          audioBase64: encodeWavBase64(samples), providerId: SPEECH_PROVIDER, language: SPEECH_LANGUAGE,
        }, abort.signal)
      } finally {
        clearTimeout(timer)
        if (this.pendingAbort === abort) this.pendingAbort = null
      }
      if (token !== this.token) return
      if (result === null || result === undefined || result.ok !== true) {
        console.error('[voice-wake] speech.transcribe failed:', result?.error ?? result)
        this.update({ phase: 'listening', errorKey: 'errorTranscribe', errorDetail: String(result?.error?.message ?? 'unavailable') })
        return
      }
      const text = String(result.value?.text ?? '').trim()
      const deadline = this.awaitingUntil
      const withinAwakeWindow = deadline !== null && startedAt <= deadline
      if (text === '') {
        if (deadline !== null && Date.now() >= deadline) {
          this.clearAwaitTimer()
          this.awaitingUntil = null
          this.update({ phase: 'listening', awaiting: false, errorKey: 'errorAwaitTimeout', errorDetail: '' })
        } else {
          this.update({ phase: 'listening' })
        }
        return
      }
      const matched = matchWakePrefix(text, WAKE_PHRASES)
      if (matched !== null) {
        if (matched.remainder.length === 0) {
          this.awaitingUntil = Date.now() + AWAIT_COMMAND_MS
          this.awakeUntil = this.awaitingUntil
          this.armAwaitTimer()
          this.update({ phase: 'listening', awaiting: true, heard: text, sent: '', errorKey: '', errorDetail: '' })
          return
        }
        this.awakeUntil = Date.now() + WAKE_AWAKE_AFTER_WAKE_MS
        console.info('[voice-wake] matched; submitting:', matched.remainder)
        await this.sendCommand(matched.remainder, token, text)
        return
      }
      // The window is about starting the command, not finishing its transcription.
      if (withinAwakeWindow) {
        await this.sendCommand(text, token, text)
        return
      }
      if (deadline !== null) {
        this.clearAwaitTimer()
        this.awaitingUntil = null
        this.update({ phase: 'listening', awaiting: false, heard: text, errorKey: 'errorAwaitTimeout', errorDetail: '' })
        return
      }
      this.update({ phase: 'listening', awaiting: false, heard: text })
    } catch (error) {
      if (token !== this.token) return
      console.error('[voice-wake] speech.transcribe threw:', error)
      this.update({ phase: 'listening', errorKey: 'errorTranscribe', errorDetail: errorMessage(error) })
    }
  }

  private async sendCommand(command: string, token: number, heardText: string): Promise<void> {
    if (this.targetSessionId === null) return
    this.awakeUntil = Math.max(this.awakeUntil, Date.now() + WAKE_AWAKE_AFTER_WAKE_MS)
    this.clearAwaitTimer()
    this.awaitingUntil = null
    this.update({ phase: 'sending', awaiting: false, heard: heardText, sent: '', errorKey: '', errorDetail: '' })
    const abort = new AbortController()
    this.pendingAbort = abort
    const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS)
    try {
      let result: any
      try {
        result = await this.remote.session.prompt({
          requestId: crypto.randomUUID(),
          sessionId: this.targetSessionId,
          mode: 'queue',
          content: [{ type: 'text', text: command }],
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }, abort.signal)
      } finally {
        clearTimeout(timer)
        if (this.pendingAbort === abort) this.pendingAbort = null
      }
      if (token !== this.token) return
      if (result === null || result === undefined || result.ok !== true) {
        console.error('[voice-wake] session.prompt rejected:', result?.error ?? result)
        this.update({ phase: 'listening', awaiting: false, errorKey: 'errorSend', errorDetail: String(result?.error?.message ?? 'unavailable') })
        return
      }
      this.awakeUntil = Math.max(this.awakeUntil, Date.now() + WAKE_SEND_LINGER_MS)
      this.update({ phase: 'listening', awaiting: false, heard: heardText, sent: command, errorKey: '', errorDetail: '' })
    } catch (error) {
      if (token !== this.token) return
      console.error('[voice-wake] session.prompt threw:', error)
      this.update({ phase: 'listening', awaiting: false, errorKey: 'errorSend', errorDetail: errorMessage(error) })
    }
  }
}

let React: any

const WAKE_STYLE = [
  '.dsh-voice-wake-button { font: inherit; line-height: 1.4; cursor: pointer; color: inherit; border: 1px solid var(--dsw-alias-border-l1, color-mix(in srgb, currentColor 28%, transparent)); background: transparent; border-radius: 999px; padding: 3px 10px; }',
  '.dsh-voice-wake-button:hover { background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 8%, transparent)); }',
  '.dsh-voice-wake-button:focus-visible { outline: 2px solid var(--dsw-alias-label-secondary, currentColor); outline-offset: 2px; }',
  '.dsh-voice-wake-button[data-active="true"] { background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 12%, transparent)); }',
  '.dsh-voice-wake-status { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 8px; opacity: 0.78; }',
  '.dsh-voice-wake-status[data-error="true"] { opacity: 1; color: var(--dsw-alias-state-error-primary, inherit); }',
  '.dsh-voice-wake-detail { opacity: 0.58; overflow-wrap: anywhere; }',
].join('\n')

function VoiceWakeDock(props: any): any {
  const { sessionId, t, controller } = props
  const snapshot: Snapshot = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  const active = ACTIVE.has(snapshot.phase)
  const isError = snapshot.errorKey !== ''

  const buttonText = snapshot.phase === 'idle' ? t('start') : snapshot.phase === 'error' ? t('retry') : t('stop')
  let status = ''
  if (isError) status = t(snapshot.errorKey, { detail: snapshot.errorDetail })
  else if (snapshot.phase === 'idle') status = t('idleHint', { phrase: WAKE_PHRASES.join(' / ') })
  else if (snapshot.phase === 'error') status = t('errorUnknown', { detail: snapshot.errorDetail })
  else if (snapshot.phase === 'listening' && snapshot.awaiting) status = t('awaiting')
  else if (snapshot.phase === 'listening') status = t('listening')
  else if (snapshot.phase === 'starting') status = t('starting')
  else if (snapshot.phase === 'calibrating') status = t('calibrating')
  else if (snapshot.phase === 'transcribing') status = t('transcribing')
  else if (snapshot.phase === 'sending') status = t('sending')

  let detail = ''
  if (snapshot.sent) detail = t('sent', { text: snapshot.sent })
  else if (snapshot.heard && snapshot.phase === 'listening') detail = t('heard', { text: snapshot.heard })

  const showListeningDot = active && snapshot.phase === 'listening' && !snapshot.awaiting && !isError
  return React.createElement('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', padding: '2px 0', fontSize: '12px', color: 'inherit' } },
    React.createElement('style', null, WAKE_STYLE),
    React.createElement('button', {
      type: 'button',
      className: 'dsh-voice-wake-button',
      'data-active': active ? 'true' : undefined,
      onClick: () => { void controller.toggle(sessionId) },
    }, buttonText),
    React.createElement('span', {
      'aria-live': 'polite',
      role: 'status',
      className: 'dsh-voice-wake-status',
      'data-error': isError ? 'true' : undefined,
    },
      showListeningDot ? React.createElement('span', { 'aria-hidden': true }, '●') : null,
      React.createElement('span', null, status),
      detail ? React.createElement('span', { className: 'dsh-voice-wake-detail' }, detail) : null,
    ),
  )
}

window.__ModuleLoader__?.load({
  id: '@go-kid/dsh-voice-wake',
  factory(require: (name: string) => any) {
    React = require('react')
    return {
      inject: ['slots', 'locale', 'remote'],
      apply(ctx: any): void {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }))
        ctx.inject(['remote.speech', 'remote.session'], (scope: any) => {
          const controller = new WakeController(scope.remote)
          scope.effect(() => () => controller.dispose())
          scope.slots.inject('conversation.composer.dock', () => scope.slots.register({
            name: 'conversation.composer.dock',
            id: 'voice-wake',
            order: 30,
            locale: NS,
            inject: () => ({ controller }),
          }, VoiceWakeDock))
        })
      },
    }
  },
})

export {}