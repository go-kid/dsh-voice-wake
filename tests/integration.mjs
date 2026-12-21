import http from 'node:http'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'esbuild'

const dir = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.dirname(dir)
const chromeCandidates = [
  process.env.VOICE_WAKE_CHROME,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].filter((candidate) => Boolean(candidate))
const chrome = chromeCandidates.find((candidate) => existsSync(candidate))
if (!chrome) throw new Error('Chrome not found; set VOICE_WAKE_CHROME to its executable path')
const audio = path.join(dir, 'fixtures', 'tts_dafeiyu_48k_looped.wav')

await build({
  entryPoints: [path.join(dir, 'harness.ts')], outfile: path.join(dir, 'harness.bundle.js'),
  bundle: true, format: 'iife', platform: 'browser', target: 'chrome120',
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
})

const server = http.createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    let file
    let type = 'text/javascript; charset=utf-8'
    if (pathname === '/favicon.ico') { response.writeHead(204).end(); return }
    if (pathname === '/') { file = path.join(dir, 'harness.html'); type = 'text/html; charset=utf-8' }
    else if (pathname === '/client.js') file = path.join(pluginDir, 'client.js')
    else if (pathname === '/harness.js') file = path.join(dir, 'harness.bundle.js')
    else { response.writeHead(404).end('not found'); return }
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
    response.end(await readFile(file))
  } catch (error) { response.writeHead(500).end(String(error)) }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const origin = 'http://127.0.0.1:' + port
console.log('harness origin', origin)

let browser
let failed = false
try {
  browser = await chromium.launch({
    executablePath: chrome, headless: true,
    args: [
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      '--use-file-for-fake-audio-capture=' + audio,
      '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check',
    ],
  })
  const context = await browser.newContext({ permissions: ['microphone'] })
  // Keep tests isolated from any real Strip Pulse bridge on port 47320 and record
  // the optional voice-wake state stream so its shape/timing can be asserted.
  await context.addInitScript(() => {
    window.__wakePosts = []
    const originalFetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input)
      if (url === 'http://127.0.0.1:47320/client/voice-wake') {
        try { window.__wakePosts.push(JSON.parse(String(init?.body ?? '{}'))) } catch {}
        return new Response('{"ok":true}', { status: 202, headers: { 'content-type': 'application/json' } })
      }
      return originalFetch(input, init)
    }
  })
  const page = await context.newPage()
  page.on('console', (message) => console.log('[page:' + message.type() + ']', message.text()))
  page.on('pageerror', (error) => console.log('[pageerror]', error.message))
  await page.goto(origin + '/?q=' + encodeURIComponent('大肥鱼，今天天气怎么样？'))
  await page.waitForFunction(() => window.__wakeTest?.ready === true, null, { timeout: 15000 })
  await page.getByRole('button', { name: '开启语音唤醒' }).waitFor({ timeout: 5000 })
  console.log('initial UI:', await page.locator('#root').innerText())
  await page.getByRole('button', { name: '开启语音唤醒' }).click()
  await page.waitForFunction(() => {
    const phase = window.__wakeTest.controller.getSnapshot().phase
    return phase === 'listening' || phase === 'error'
  }, null, { timeout: 20000 })
  const afterStart = await page.evaluate(() => ({ state: window.__wakeTest.controller.getSnapshot(), errors: window.__wakeTest.errors, wakePosts: window.__wakePosts.slice(-2) }))
  console.log('after start:', JSON.stringify(afterStart))
  if (afterStart.state.phase === 'error') throw new Error('plugin entered error state: ' + JSON.stringify(afterStart.state))
  if (!afterStart.wakePosts.some((post) => post.state === 'listening')) throw new Error('listening wake state was not published to the Strip Pulse bridge')
  await page.waitForFunction(() => window.__wakeTest.prompts.length >= 1 || window.__wakeTest.controller.getSnapshot().phase === 'error', null, { timeout: 30000 })
  const result = await page.evaluate(() => ({
    prompts: window.__wakeTest.prompts,
    calls: window.__wakeTest.calls.map((call) => call.kind === 'transcribe' ? call : { kind: call.kind }),
    state: window.__wakeTest.controller.getSnapshot(),
    errors: window.__wakeTest.errors,
    status: document.querySelector('[role=status]')?.textContent ?? '',
    buttons: [...document.querySelectorAll('button')].map((button) => button.textContent),
  }))
  console.log('result:', JSON.stringify(result, null, 2))
  if (result.prompts.length < 1) throw new Error('no prompt was submitted')
  const prompt = result.prompts[0]
  if (prompt.sessionId !== 'test-session') throw new Error('wrong target session: ' + prompt.sessionId)
  if (prompt.mode !== 'queue') throw new Error('wrong prompt mode: ' + prompt.mode)
  const text = prompt.content?.[0]?.text
  if (text !== '今天天气怎么样？') throw new Error('wrong command text: ' + JSON.stringify(text))
  if (!result.calls.some((call) => call.kind === 'transcribe' && call.providerId === 'sensevoice-local' && call.wav.sampleRate === 16000 && call.wav.channels === 1 && call.wav.bits === 16)) throw new Error('speech request did not contain canonical 16k mono PCM16')
  await page.waitForFunction(() => window.__wakePosts.some((post) => post.state === 'awake'), null, { timeout: 5000 })
  await page.waitForFunction(() => window.__wakePosts.some((post, index) => post.state === 'listening' && window.__wakePosts.slice(0, index).some((earlier) => earlier.state === 'awake')), null, { timeout: 5000 })
  const wakeStream = await page.evaluate(() => ({ states: [...new Set(window.__wakePosts.map((post) => post.state))], maxLevel: Math.max(...window.__wakePosts.map((post) => post.level)), count: window.__wakePosts.length }))
  console.log('wake-state stream:', JSON.stringify(wakeStream))
  if (!wakeStream.states.includes('awake')) throw new Error('wake-state stream is missing the awake state: ' + JSON.stringify(wakeStream))
  if (!(wakeStream.maxLevel > 0)) throw new Error('wake-state stream never carried microphone level')
  await page.getByText('已发送：今天天气怎么样？').waitFor({ timeout: 3000 })
  await page.screenshot({ path: path.join(dir, 'harness-after-send.png'), fullPage: true })
  await page.getByRole('button', { name: '停止语音唤醒' }).click()
  await page.waitForFunction(() => window.__wakeTest.controller.getSnapshot().phase === 'idle', null, { timeout: 5000 })
  const stopped = await page.evaluate(() => ({
    state: window.__wakeTest.controller.getSnapshot(),
    streamReleased: window.__wakeTest.controller.stream === null,
    audioReleased: window.__wakeTest.controller.audio === null,
    processorReleased: window.__wakeTest.controller.processor === null,
    buttons: [...document.querySelectorAll('button')].map((button) => button.textContent),
    text: document.querySelector('#root')?.textContent ?? '',
  }))
  console.log('after stop:', JSON.stringify(stopped))
  if (!stopped.streamReleased || !stopped.audioReleased || !stopped.processorReleased) throw new Error('stop did not release the microphone/audio resources')
  await page.waitForFunction(() => window.__wakePosts.length > 0 && window.__wakePosts[window.__wakePosts.length - 1].state === 'idle', null, { timeout: 5000 })
  await page.screenshot({ path: path.join(dir, 'harness-stopped.png'), fullPage: true })

  // Second scenario: say only the wake word, then a separate command utterance.
  const page2 = await context.newPage()
  page2.on('console', (message) => console.log('[page2:' + message.type() + ']', message.text()))
  await page2.goto(origin + '/?q=' + encodeURIComponent('大肥鱼') + '&q=' + encodeURIComponent('今天天气怎么样？'))
  await page2.waitForFunction(() => window.__wakeTest?.ready === true, null, { timeout: 15000 })
  await page2.getByRole('button', { name: '开启语音唤醒' }).click()
  await page2.waitForFunction(() => window.__wakeTest.controller.getSnapshot().awaiting === true, null, { timeout: 25000 })
  console.log('two-step awake:', await page2.locator('#root').innerText())
  await page2.screenshot({ path: path.join(dir, 'harness-two-step-awaiting.png'), fullPage: true })
  // Boundary regression: let the next utterance BEGIN before the 10 s window's
  // deadline but END after it. The command must still be accepted because the
  // window is about starting to speak, not about when transcription completes.
  await page2.evaluate(() => {
    const controller = window.__wakeTest.controller
    controller.awaitingUntil = Date.now() + 2000
    controller.armAwaitTimer()
  })
  await page2.waitForFunction(() => window.__wakeTest.controller.inUtterance === true, null, { timeout: 3000 })
  const inFlight = await page2.evaluate(() => ({ inUtterance: window.__wakeTest.controller.inUtterance, beforeDeadline: Date.now() < window.__wakeTest.controller.awaitingUntil, deadline: window.__wakeTest.controller.awaitingUntil, startedAt: window.__wakeTest.controller.utteranceStartedAt }))
  console.log('boundary in-flight:', JSON.stringify(inFlight))
  if (!inFlight.inUtterance || !inFlight.beforeDeadline) throw new Error('boundary setup missed the in-flight utterance')
  await page2.waitForFunction(() => window.__wakeTest.prompts.length >= 1 || window.__wakeTest.controller.getSnapshot().phase === 'error', null, { timeout: 30000 })
  const acceptedAfterDeadline = await page2.evaluate((deadline) => Date.now() > deadline, inFlight.deadline)
  console.log('command accepted after deadline:', acceptedAfterDeadline)
  const result2 = await page2.evaluate(() => ({ prompts: window.__wakeTest.prompts, state: window.__wakeTest.controller.getSnapshot(), errors: window.__wakeTest.errors, text: document.querySelector('#root')?.textContent ?? '' }))
  console.log('two-step result:', JSON.stringify(result2, null, 2))
  if (result2.prompts.length < 1) throw new Error('two-step phase did not submit a prompt')
  if (result2.prompts[0].content?.[0]?.text !== '今天天气怎么样？') throw new Error('two-step command text mismatch: ' + JSON.stringify(result2.prompts[0].content?.[0]?.text))
  if (!acceptedAfterDeadline) throw new Error('the boundary test did not actually cross the deadline')
  await page2.getByRole('button', { name: '停止语音唤醒' }).click()
  await page2.waitForFunction(() => window.__wakeTest.controller.getSnapshot().phase === 'idle', null, { timeout: 5000 })
  await page2.screenshot({ path: path.join(dir, 'harness-two-step-stopped.png'), fullPage: true })

  // Error-state regression: transcription failure must be clear, red-tokened,
  // present in the same live region as the rest of the status, and without the healthy dot.
  const page3 = await context.newPage()
  page3.on('console', (message) => console.log('[page3:' + message.type() + ']', message.text()))
  await page3.goto(origin + '/?q=' + encodeURIComponent('大肥鱼，今天天气怎么样？') + '&fail=transcribe')
  await page3.waitForFunction(() => window.__wakeTest?.ready === true, null, { timeout: 15000 })
  await page3.getByRole('button', { name: '开启语音唤醒' }).click()
  await page3.waitForFunction(() => window.__wakeTest.controller.getSnapshot().errorKey === 'errorTranscribe', null, { timeout: 30000 })
  const errorState = await page3.evaluate(() => {
    const status = document.querySelector('[role=status]')
    const button = document.querySelector('button')
    return {
      snapshot: window.__wakeTest.controller.getSnapshot(),
      statusText: status?.textContent ?? '',
      ariaLabel: status?.getAttribute('aria-label'),
      ariaLive: status?.getAttribute('aria-live'),
      errorAttr: status?.getAttribute('data-error'),
      healthyDots: status ? [...status.querySelectorAll('[aria-hidden="true"]')].length : -1,
      ariaPressedOnButton: button?.getAttribute('aria-pressed'),
      prompts: window.__wakeTest.prompts.length,
    }
  })
  console.log('error-state:', JSON.stringify(errorState))
  if (errorState.snapshot.errorKey !== 'errorTranscribe') throw new Error('error state missing')
  if (!errorState.statusText.includes('语音识别失败：simulated speech failure')) throw new Error('error text missing from live region: ' + errorState.statusText)
  if (errorState.ariaLabel !== null) throw new Error('status live region must not have an overriding aria-label')
  if (errorState.errorAttr !== 'true') throw new Error('error styling attribute missing')
  if (errorState.healthyDots !== 0) throw new Error('healthy listening dot should be hidden on errors')
  if (errorState.ariaPressedOnButton !== null) throw new Error('action button should not expose aria-pressed')
  if (errorState.prompts !== 0) throw new Error('a transcription error must not submit a prompt')
  await page3.screenshot({ path: path.join(dir, 'harness-error.png'), fullPage: true })
  await page3.getByRole('button', { name: '停止语音唤醒' }).click()
  await page3.waitForFunction(() => window.__wakeTest.controller.getSnapshot().phase === 'idle', null, { timeout: 5000 })
  console.log('INTEGRATION TEST PASSED')
} catch (error) {
  failed = true
  console.error('INTEGRATION TEST FAILED:', error)
  try { if (browser) for (const page of browser.contexts().flatMap((context) => context.pages())) await page.screenshot({ path: path.join(dir, 'harness-failure.png'), fullPage: true }) } catch {}
} finally {
  if (browser) await browser.close()
  await new Promise((resolve) => server.close(resolve))
  if (failed) process.exitCode = 1
}