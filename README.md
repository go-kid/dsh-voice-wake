# DSH Voice Wake

[中文](README.zh-CN.md) | English

[![ci](https://github.com/go-kid/dsh-voice-wake/actions/workflows/ci.yml/badge.svg)](https://github.com/go-kid/dsh-voice-wake/actions/workflows/ci.yml)

**Always-on wake-word voice input for DeepSeek Harness, implemented as a native DSH TypeScript client plugin.**

Say **“大肥鱼, …”** in your current conversation and DSH sends everything after the wake phrase. Say only **“大肥鱼”** and the next utterance is taken as the command within ten seconds. Audio is captured in the DSH window, transcribed by DSH's own local SenseVoice speech provider, and submitted through DSH's own session Remote. The core path needs no localhost bridge, bearer token, child process or duplicate model; an optional one-way beacon can feed Strip Pulse's existing bridge.

![The voice-wake control in the DSH composer dock](docs/screenshots/real-dsh-listening.png)

## Features

- A compact toggle and status line in the composer dock of every conversation.
- One-shot commands: “大肥鱼，今天天气怎么样？” sends only “今天天气怎么样？”.
- Two-step commands: say “大肥鱼”, wait for the awake hint, then **start** the command within 10 seconds (it may finish after the deadline).
- Pinyin-based matching tolerates homophones such as 大肥鱼 / 大飞鱼, and collapses a repeated “大肥鱼大肥鱼” into one wake.
- After a command is accepted, listening continues; repeated voice turns work without re-arming the button.
- Continuously shows what was heard, what was sent, and any microphone/transcription/submission error.
- Stopping the plugin releases the MediaStream, AudioContext, ScriptProcessorNode, timers and pending requests.
- No new server or credentials: speech and session use DSH's Remotes directly. An optional tiny state beacon (state + normalized level, no audio) feeds Strip Pulse's top-right listening bubble and wake-only neon voiceprint.

## Requirements

- Optional: [Strip Pulse](https://github.com/go-kid/strip-pulse) 0.5+ with its DSH bridge 0.2.0+ for the visual sync described under [Strip Pulse visuals](#strip-pulse-visuals). Without it the plugin works normally.

- **DeepSeek Harness Desktop 0.3.0-rc.4**, tested on Windows 11. Newer versions may work; the Client APIs used here are still experimental.
- DSH's official **Voice Input** bundle installed and enabled, with the local **sensevoice-local** provider prepared (on Voice Input's details page, use its **下载并准备** / download-and-prepare flow on first use). This plugin calls the provider; it does not prepare or bundle the model.
- Node.js 20 or newer only for building and tests. There are no native build tools and no runtime dependencies beyond DSH.

## Install from this repository

~~~powershell
git clone https://github.com/go-kid/dsh-voice-wake.git
~~~

Then open DSH → **Plugins → Add plugin**. In the dialog's **Package name or address** field, enter the absolute path of the cloned directory (the dialog accepts a package name, a Git repository address, or a local directory path). After installation, enable **Voice Wake** (bundle name `@go-kid/dsh-voice-wake`). Make sure the official Voice Input bundle is enabled as well. There is no npm or plugin-market release yet.

After enabling, the composer area shows **开启语音唤醒 · 唤醒词：大肥鱼**.

## Use

1. Click **开启语音唤醒** and wait until the status reads **正在监听**. The first 0.7 s is a quiet-room calibration.
2. Say **“大肥鱼，今天天气怎么样？”**. The plugin transcribes it with DSH Speech to Text, finds **大肥鱼** at the start, removes the wake phrase, and submits only **今天天气怎么样？** to the conversation where you started listening.
3. Or say **大肥鱼** alone. The status shows **已唤醒，请在 10 秒内说指令**. The next utterance is submitted as-is if it **starts** within those 10 seconds; otherwise the UI reports that nothing was sent.
4. The plugin returns to listening after the send. Click **停止语音唤醒** or disable the plugin to stop the microphone.

The target is the session whose composer button was clicked. It stays fixed while listening even if another conversation is selected.

## How it works

- `src/client.ts` is a DSH Client module loaded through `window.__ModuleLoader__.load`. Its bundle exports a host stub, a Client entry, a Cordis patch that mounts the row, and locale metadata.
- The UI registers in `conversation.composer.dock`, waits for `remote.speech` and `remote.session`, and uses the normal session-scoped `sessionId` prop.
- `getUserMedia` feeds a Web Audio graph at 16 kHz when available. A ScriptProcessorNode-level energy gate calibrates the noise floor, keeps a 300 ms pre-roll, and closes an utterance after 650 ms of silence (or at 12 s). Audio is resampled to 16 kHz linear PCM16 WAV in memory.
- `ctx.remote.speech.transcribe({ providerId: 'sensevoice-local', language: 'auto' }, signal)` returns the transcript.
- `src/wake.ts` compares toneless pinyin (via `pinyin-pro`) against the wake phrase, allowing homophones and repeated wake words, then extracts the remaining original text.
- `ctx.remote.session.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text }], clientTimeZone }, signal)` submits the command. “queue” does not interrupt an active turn.
- No audio leaves this machine: the provider is explicitly pinned to `sensevoice-local`; no cloud provider fallback is made by this plugin.

### Strip Pulse visuals

While listening, the client also beacons a tiny state snapshot to Strip Pulse's existing loopback bridge (`POST http://127.0.0.1:47320/client/voice-wake`): `state` is `idle`, `listening` or `awake`, `level` is normalized microphone RMS (0..1), and `awakeUntil` is the visual hold deadline. It sends at most ~10 Hz while the listener is active, and silently retries every 15 seconds if Strip Pulse's bridge is absent. No speech, transcript, command or raw audio is included. `awake` is set only after the wake phrase matches (3 s for an immediate command; the full 10 s command window when waiting; during sending; and 1.8 s after a successful send) — merely listening sends no glow state. Strip Pulse expires the state after 3 seconds of silence.

## Verification

- `npm run typecheck` and `npm run build` pass.
- `npm test` runs pinyin wake tests and a headless Chrome harness. The harness runs the real built `client.js` with real React, Web Audio and a fake microphone playing a TTS WAV; DSH's two Remotes are mocked. It verifies the 16 kHz mono PCM16 request shape, one-shot and two-step commands, `sessionId`/`mode`, `requestId`, and resource release after stop. The suite also checks the start-vs-finish boundary of the 10-second window and the error state (host error token, no healthy dot, one live region, no overriding aria-label). The harness stubs the optional bridge fetch and asserts the `listening → awake → listening → idle` state stream, non-zero levels and final idle after stop; the real bridge-to-Strip-Pulse UI was validated against live 47320 heartbeats (see docs/VERIFICATION.md).
- The plugin was also exercised in a real DSH Desktop window on Windows 11: the button, “正在监听”, a real SenseVoice transcript (“大肥鱼收到请继续。”), and the accepted `user/message` containing only “收到请继续。” were observed. A second `user/message` verified that listening continued after the first send.
- See [docs/VERIFICATION.md](docs/VERIFICATION.md) for details and screenshots.

## Limitations

- Wake phrase is currently fixed to **大肥鱼**; there is no settings page, microphone picker, tray icon or login auto-start.
- If DSH's official Voice Input bundle is missing/disabled, this Client bundle does not activate (its dependency is unavailable), so no explanatory placeholder is shown.
- Utterance segmentation is an energy gate, not Silero VAD. Thresholds may need tuning in noisy rooms.
- The ScriptProcessorNode usage is deprecated in Chrome (still functional) and produces a console warning.
- The two-step window is measured from the start of an utterance; transcription latency after the deadline does not discard a command that began in time.
- Behaviour when the window is minimized/hidden or loses focus has not been measured yet. The plugin deliberately does not stop on blur.
- One target session at a time; switching conversations while listening does not retarget.
- Early plugin, experimental DSH Client APIs. No version compatibility matrix yet.

## Development

~~~powershell
npm ci
npm run typecheck
npm run build
npm test
~~~

`npm test` launches an installed Chrome through `playwright-core`. Override its path with `VOICE_WAKE_CHROME` if needed. The fixture `tests/fixtures/tts_dafeiyu_48k_looped.wav` is synthesized speech used only as the fake microphone input. Build output `client.js` is committed because DSH loads it directly from the bundle.

Open an issue at https://github.com/go-kid/dsh-voice-wake/issues.

## License

[Apache-2.0](LICENSE)