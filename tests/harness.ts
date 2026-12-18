/** Standalone-browser integration harness for the actual built client.js.
 * It fakes DSH's slot/locale/remote surfaces but uses a real Chromium microphone
 * stream (Chrome's fake capture device playing the TTS WAV), real Web Audio,
 * real React rendering, and the real bundled plugin code.
 */
import * as React from 'react'
import { createRoot } from 'react-dom/client'

declare global {
  interface Window {
    __moduleDefs?: any[]
    __wakeTest?: any
  }
}

const test: any = {
  calls: [],
  prompts: [],
  transcribeCalls: 0,
  transcriptQueue: ['大肥鱼，今天天气怎么样？'],
  errors: [],
  locales: {},
  slotOptions: null,
  injected: null,
  component: null,
  controller: null,
  ready: false,
  failMode: null,
}
const params = new URLSearchParams(location.search)
const cue = params.getAll('q')
if (cue.length > 0) test.transcriptQueue = cue
test.failMode = params.get('fail')
window.__wakeTest = test

function decodeWavInfo(base64: string): any {
  try {
    const raw = atob(base64)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    const view = new DataView(bytes.buffer)
    const channels = view.getUint16(22, true)
    const sampleRate = view.getUint32(24, true)
    const bits = view.getUint16(34, true)
    const bytesPerSec = view.getUint32(28, true)
    return { bytes: bytes.length, channels, sampleRate, bits, seconds: (bytes.length - 44) / bytesPerSec }
  } catch (error) { return { error: String(error) } }
}

const remote: any = {
  speech: {
    async transcribe(request: any, signal: AbortSignal) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
      test.transcribeCalls += 1
      const callIndex = test.transcribeCalls - 1
      const text = test.transcriptQueue[Math.min(callIndex, test.transcriptQueue.length - 1)] ?? ''
      const info: any = { index: callIndex, providerId: request.providerId, language: request.language, text, wav: decodeWavInfo(request.audioBase64) }
      test.calls.push({ kind: 'transcribe', ...info })
      await new Promise((resolve) => setTimeout(resolve, 30))
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
      if (test.failMode === 'transcribe') return { ok: false, error: { message: 'simulated speech failure' } }
      return { ok: true, value: { text } }
    },
  },
  session: {
    async prompt(request: any, signal: AbortSignal) {
      test.calls.push({ kind: 'prompt', request })
      test.prompts.push(request)
      return { ok: true, value: { accepted: true } }
    },
  },
}

let effectsDispose: (() => void) | undefined
const ctx: any = {
  effect(callback: any) {
    const disposer = callback()
    if (typeof disposer === 'function') effectsDispose = disposer
    return () => { if (typeof disposer === 'function') disposer() }
  },
  inject(_deps: any, callback: any) { callback(ctx); return { dispose() {} } },
  locale: {
    register(namespace: string, dictionaries: any) { test.locales[namespace] = dictionaries; return () => undefined },
  },
  remote,
  slots: {
    inject(_owner: string, callback: any) { callback(); return () => undefined },
    register(options: any, component: any) {
      test.slotOptions = { name: options.name, id: options.id, order: options.order, locale: options.locale }
      test.component = component
      test.injected = options.inject()
      test.controller = test.injected.controller
      return () => undefined
    },
  },
}

window.addEventListener('error', (event) => test.errors.push(String(event.error ?? event.message)))
window.addEventListener('unhandledrejection', (event) => test.errors.push(String((event as PromiseRejectionEvent).reason)))

try {
  const def = window.__moduleDefs?.find((entry: any) => entry.id === '@go-kid/dsh-voice-wake')
  if (!def) throw new Error('voice-wake client module was not registered')
  const plugin = def.factory((name: string) => {
    if (name === 'react') return React
    throw new Error('unexpected browser module request: ' + name)
  })
  plugin.apply(ctx)
  if (!test.component) throw new Error('voice-wake did not register its composer dock component')
  const dictionary = test.locales['voice-wake']?.zh ?? {}
  const t = (key: string, args: any = {}) => String(dictionary[key] ?? key).replace(/\{(\w+)\}/g, (_: string, name: string) => String(args[name] ?? ''))
  test.translate = t
  const root = createRoot(document.getElementById('root')!)
  root.render(React.createElement(test.component, { sessionId: 'test-session', t, ...test.injected }))
  test.ready = true
} catch (error) {
  test.errors.push(String(error))
  throw error
}