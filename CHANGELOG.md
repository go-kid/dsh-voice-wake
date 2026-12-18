# Changelog

## 0.1.0 — 2026-12-19

Initial public release.

- Added a TypeScript DSH Client plugin that listens for the wake phrase **大肥鱼** from a composer-dock toggle.
- One-shot and two-step command handling, pinyin homophone tolerance, repeated wake-word collapse and continuous re-arming after a prompt.
- Uses DSH's existing `sensevoice-local` speech Remote and `session.prompt` with `mode: 'queue'`; no bridge, token or extra process.
- Shows hearing/sending/error feedback and releases all microphone/audio resources on stop or plugin disposal.
- UX review fixes: accurate listening-session wording, utterance-start deadline semantics with an explicit timeout notice, host error colouring with no healthy dot, one polite live region, token-based hover/focus styles and accurate Add plugin install instructions.
- Added strict type checking, pinyin unit tests, a headless Chrome fake-microphone integration test, CI, docs and screenshots.