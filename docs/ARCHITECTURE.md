# Architecture

## Flow

~~~text
DSH renderer (Client plugin)
  VoiceWakeDock (conversation.composer.dock)
        │ click / stop
        ▼
  WakeController ── getUserMedia ── AudioContext (16 kHz preferred)
        │                              │ AudioProcessingEvent blocks
        │                              ▼
        │                         RMS energy gate + 300 ms pre-roll
        │                              │ 650 ms silence / 12 s cap
        │                              ▼
        │                         PCM16 mono 16 kHz WAV (base64, in memory)
        ▼
  ctx.remote.speech.transcribe({ providerId: 'sensevoice-local', language: 'auto' })
        │ Transcript.text
        ▼
  matchWakePrefix()  (pinyin-pro, toneless syllables)
        │ wake only → 10 s window from utterance start; next transcript is the command
        │ wake + text → remainder
        ▼
  ctx.remote.session.prompt({ requestId, sessionId, mode: 'queue', ... })
~~~

The Host half (`index.js`) is intentionally empty; this is a Client capability. The Cordis bundle row only mounts the bundle. The Client module gets the DSH locale, slot, speech Remote and session Remote services through `inject` and `ctx.inject`.

Optional visual telemetry leaves the client through a separate, fail-soft 10 Hz `fetch` POST to `http://127.0.0.1:47320/client/voice-wake` (Strip Pulse's existing bridge): `{state, level, awakeUntil}` only. If the bridge is missing or fails, retry backoff is 15 s and nothing in the wake flow is affected. `awake` is set for 3 s after a wake match, for the whole wake-only command window, while sending, and for 1.8 s after a successful send. Strip Pulse expires the value after 3 s without an update.

## Modules

| File | Role |
|---|---|
| `src/client.ts` | ModuleLoader registration, microphone state machine, DSH Remote calls, React status UI |
| `src/wake.ts` | Normalization, toneless pinyin keys, edit-distance matching, wake-phrase stripping |
| `client.js` | esbuild output (with `pinyin-pro` bundled) — DSH loads this file from the package |
| `index.js` | Host stub required by the bundle patch |
| `cordis.patch.yml` | Inserts the `voice-wake` row for `@go-kid/dsh-voice-wake` |
| `locale/en.json`, `locale/zh.json` | Bundle metadata title/description |

## Capture state machine

1. **idle** → click → **starting**: `getUserMedia` with echo cancellation and noise suppression.
2. **calibrating**: collect 700 ms of RMS samples. Set
   `enter = min(0.05, max(0.015, noiseFloor * 2.2))` and
   `exit = max(0.008, noiseFloor * 1.4)`.
3. **listening**: two consecutive blocks above `enter` start an utterance; the 300 ms pre-roll is included. A block below `exit` for 650 ms ends it, or 12 s total. Blocks during transcribing/sending are ignored.
4. **transcribing**: encode a canonical 16 kHz, mono, signed PCM16 WAV and call the speech Remote. Sample rate is requested at 16 kHz; if the platform gives another rate, linear resampling is applied.
5. **sending**: a wake phrase with a remainder is submitted immediately. A wake-only utterance opens a 10 s window (set `awaiting = true`); the next transcript is accepted as the command when the utterance started before the deadline (it may finish and transcribe after it). The deadline is compared with the recorded utterance start timestamp.
6. After a successful prompt the state returns to **listening**. The source session is fixed at `start(sessionId)`. All UI views share one controller held by the plugin apply scope, so switching conversation does not stop listening or retarget.
7. `stop()` / plugin disposal increments a generation token, aborts any pending request, clears timers, disconnects audio nodes, stops MediaStream tracks, closes the AudioContext and resets state.

## State persistence and privacy

- No audio, transcript or command is persisted by this plugin. `snapshot` holds only the last transcript / last sent command for the status line.
- `providerId: 'sensevoice-local'` is explicit. There is no cloud fallback in this code.
- No new localhost HTTP server, token, child process or TCP listener is created. `session.prompt` uses the normal DSH Client Remote and the owner Peer's existing authorization. The optional visual beacon only POSTs state/level to Strip Pulse's existing loopback bridge; it does not send audio, transcript or command text.
- The widget does not request mic permission at module load; capture starts only from the button click.

## Intentional limits (0.2.0)

- Fixed wake list `['大肥鱼']` and fixed provider.
- Energy gating, not a neural VAD.
- React is required from the DSH browser module table; `pinyin-pro` is bundled.
- The plugin waits for `remote.speech` and `remote.session`; the former is supplied by the official Voice Input client bundle.
- Target session is the one from the slot at start; no cross-session routing or configuration persistence.
- ScriptProcessorNode is deprecated in Chrome, used for a prototype-quality minimal build. The next plausible step is AudioWorklet plus a browser-side Silero VAD.