# Verification

Date: 2026-12-19 (Asia/Shanghai). Environment: Windows 11 Pro, Node.js 20.18.0, DSH Desktop 0.3.0-rc.4, Chrome stable installed locally.

## Automated tests

Run from the repository root:

~~~powershell
npm ci
npm run typecheck
npm run build
npm test
~~~

- `npm run typecheck` (TypeScript, strict) passes.
- `npm run test:wake`: 4/4 `node:test` cases pass — homophone matching, repeated wake-phrase collapse, allowed leading interjection with unrelated text rejected, wake-only remainder.
- `npm run test:integration` passes in headless Chrome with `--use-fake-device-for-media-stream` and fake audio capture:
  - Real built `client.js`, real React 19, real Web Audio and a real MediaStream from Chrome's fake device.
  - The fake microphone plays a synthesized TTS WAV (initial silence for calibration, three “大肥鱼今天天气怎么样？” utterances).
  - Request shape observed: 110,636-byte WAV, 16,000 Hz, mono, 16-bit, 3.456 s; `providerId: 'sensevoice-local'`; `language: 'auto'`.
  - Transcript “大肥鱼，今天天气怎么样？” became a prompt with `sessionId: 'test-session'`, `mode: 'queue'`, text “今天天气怎么样？”, a fresh UUID `requestId` and `clientTimeZone: 'Asia/Shanghai'`.
  - Two-step scenario (`大肥鱼` → awaiting → `今天天气怎么样？`) produced the same single prompt.
  - Deadline boundary regression: the test shortens the window after the wake-only transcript, waits until the next utterance is in-flight before the deadline, confirms that completion/transcription happen after the deadline, and still gets the same single prompt. This locks in “start by the deadline”, not “finish/transcribe before it”.
  - Error-state regression: a mocked `speech.transcribe` failure produces `errorTranscribe`; the single `role=status` live region contains “语音识别失败：simulated speech failure”, has `data-error=true`, no healthy listening dot and no overriding `aria-label`, while the action button has no `aria-pressed`. No prompt is submitted.
  - After stop: `controller.stream === null`, `audio === null`, `processor === null`; button returned to “开启语音唤醒”.
  - DSH's two Remotes are mocked in this harness; the harness validates the plugin's request shape and state machine, not DSH's server behaviour.
- Test screenshots: [harness-after-send.png](screenshots/harness-after-send.png), [harness-two-step-awaiting.png](screenshots/harness-two-step-awaiting.png), [harness-error.png](screenshots/harness-error.png).

## Real DSH Desktop test

1. A plugin was installed into the desktop profile with `plugin_manager`, resulting in `application: applied`. The user clicked **开启语音唤醒** in a real conversation on Windows 11.
2. A screenshot showed the composer line “停止语音唤醒 / ● 正在监听。说「大肥鱼，……」 / 最近听到：大肥鱼收到请继续。”. This proved the real UI, click, real microphone and DSH SenseVoice transcription.
3. The first attempt did not produce a `user/message`. At that point a listening-state error (`errorSend`) was not rendered in the status line, so the UI still looked like normal listening. Fix: errors now precede normal status text; `console.error` is emitted on speech/send failures; the injection also waits for `remote.session` before activating. The rebuilt bundle was reloaded via `set_plugin`.
4. After the retry, the current conversation received a `user/message` event with text **“收到请继续。”** (seq 4971, 2026-12-18T17:02:40Z), `source.kind = user`, a UUID `rpcId` and `clientTimeZone = Asia/Shanghai`. This is the transcript remainder after removing **大肥鱼**. It is the real full path: mic → gate → SenseVoice → pinyin match → `session.prompt`.
5. A second “收到请继续。” arrived later as a fresh `user/message` (seq 5078, 2026-12-18T17:05:27Z), confirming that listening continued after the first send without re-arming.
6. After success the obsolete `@local/dsh-voice-bridge` was removed from the profile (`application: applied`); port 47319 was no longer listening. The voice-wake plugin remained enabled and active.

Evidence images: [real DSH composer line](screenshots/real-dsh-listening.png) (actual DSH window), [harness after prompt](screenshots/harness-after-send.png).

## Not verified yet

- Noisy rooms and threshold tuning.
- Minimized/hidden window or focus loss during long listening.
- Switching sessions while listening (intended: keep the original target).
- Other DSH versions, operating systems, and DSH's other speech providers. The provider is pinned to `sensevoice-local`.
## UX review follow-up

An independent read-only UX review ran before the public v0.1.0 release. Fixed in response:

- **Target wording** — `sending` now says the command goes to “the conversation where listening started”, matching the captured `targetSessionId`.
- **10-second boundary** — the window is evaluated against the utterance start timestamp, survives a pending transcription, and expired windows show an explicit “未发送” timeout notice.
- **Error semantics** — errors use `--dsw-alias-state-error-primary` where the host provides it, suppress the healthy listening dot, and stay in the same status live region.
- **Accessibility** — status, heard text and sent text share one polite live region; no overriding `aria-label`; the action-changing button no longer sets `aria-pressed`; hover/focus styles and host border/hover tokens were added.
- **README install text** — matches DSH 0.3.0-rc.4: “插件 → 添加插件 → 包名或地址” accepts an absolute local directory path, plus a pointer to the official Voice Input prepare flow.
- **Screenshot evidence** — the two-step capture is now taken at the awake-awaiting state, and an error-state screenshot was added.

Still open (documented limitation): if official Voice Input is missing/disabled, the client dependency does not activate and no explanation is shown. Full accessibility audit in the real DSH shell and background-window testing also remain open.
## 0.2.0 wake-state beacon / Strip Pulse (2026-12-21)

- `npm run typecheck` and the full `npm test` pass after adding the optional bridge beacon. The harness stubs `http://127.0.0.1:47320/client/voice-wake` and asserts: a `listening` post after startup, an `awake` post after the wake match, return to `listening` after the post-send hold, a non-zero microphone `level`, and a final `idle` post after Stop. It also still covers the 10-second boundary and error-state regressions.
- The Strip Pulse bridge was reloaded and its `/health` now reports version 0.2.0; `GET /voice-wake` is 401 without the Bearer token and returns `{ok:true, voiceWake:null}` while the voice listener is idle. The Node bridge test covers ingest, CORS, auth, invalid input, `/active.voiceWake`, and the 3-second TTL.
- The live Strip Pulse app (candidate 0.5.0-rc1 build) was restarted and captured via its own `--screenshot` support while the bridge received state heartbeats: `listening` showed only the top-right cyan bubble with the normal load curve; `awake` changed the bubble to 已唤醒, switched the chart to the animated neon voiceprint and restored normal state afterwards. Captures: `docs/screenshots/voice-wake-listening.png` and `voice-wake-awake.png` in the Strip Pulse repository,
- Limitation of this run: the bridge-to-Strip-Pulse screen was driven by explicit HTTP heartbeats, and voice-wake's client→bridge part was verified with the stubbed-fetch harness. A fresh real microphone utterance in the reloaded DSH UI should still be watched once by the user for the combined live path.