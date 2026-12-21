# Changelog

## 0.2.0 — 2026-12-21

- Add an optional fail-soft wake-state beacon for Strip Pulse's existing loopback bridge: state `idle|listening|awake`, normalized microphone RMS level, and an awake visual deadline; about 10 Hz only while listening, 15-second retry backoff when the bridge is absent, no audio or text.
- `awake` is published only after a wake-phrase match and kept through the 10-second follow-up window, during sending, and 1.8 seconds after success; mere listening stays in `listening`.
- Extend the headless harness fetch stub to assert `listening → awake → listening → idle`, non-zero levels and final idle. Document the Strip Pulse 0.5 visual integration.

## 0.1.0 — 2026-12-19

Initial public release.

- Added a TypeScript DSH Client plugin that listens for the wake phrase **大肥鱼** from a composer-dock toggle.
- One-shot and two-step command handling, pinyin homophone tolerance, repeated wake-word collapse and continuous re-arming after a prompt.
- Uses DSH's existing `sensevoice-local` speech Remote and `session.prompt` with `mode: 'queue'`; no bridge, token or extra process.
- Shows hearing/sending/error feedback and releases all microphone/audio resources on stop or plugin disposal.
- UX review fixes: accurate listening-session wording, utterance-start deadline semantics with an explicit timeout notice, host error colouring with no healthy dot, one polite live region, token-based hover/focus styles and accurate Add plugin install instructions.
- Added strict type checking, pinyin unit tests, a headless Chrome fake-microphone integration test, CI, docs and screenshots.