# DSH Voice Wake

中文 | [English](README.md)

[![ci](https://github.com/go-kid/dsh-voice-wake/actions/workflows/ci.yml/badge.svg)](https://github.com/go-kid/dsh-voice-wake/actions/workflows/ci.yml)

**DeepSeek Harness（DSH）的常开唤醒词语音输入插件，原生 TypeScript Client 插件实现。**

在当前对话里说 **“大肥鱼，……”**，DSH 会把唤醒词之后的内容发送出去；只说 **“大肥鱼”** 时，10 秒内的下一句会作为指令。音频在 DSH 窗口内采集，交给 DSH 自己的本地 SenseVoice 语音服务转写，并通过 DSH 自己的 Session Remote 提交。没有 localhost bridge、token、子进程，也不重复加载模型。

![DSH composer dock 里的语音唤醒控件](docs/screenshots/real-dsh-listening.png)

## 功能

- 在每个对话的 composer dock 中提供一个紧凑的开关和状态行。
- 一句式：“大肥鱼，今天天气怎么样？” → 只发送“今天天气怎么样？”。
- 两段式：先说“大肥鱼”，等提示后在 10 秒内**开始**说指令（可以说完得比截止时间晚，转写不会丢掉）。
- 拼音匹配容忍同音字（大肥鱼 / 大飞鱼），重复的“大肥鱼大肥鱼”折叠为一次唤醒。
- 一次发送成功后继续监听，可以直接再次唤醒；不需要重新点按钮。
- 显示最近听到的内容、已发送的内容，以及麦克风/转写/提交错误。
- 停止或禁用插件时释放 MediaStream、AudioContext、ScriptProcessorNode、定时器和 pending 请求。
- 没有新增网络端口或凭据：直接调用 DSH 的 speech 与 session Remote。

## 要求

- **DeepSeek Harness Desktop 0.3.0-rc.4**，已在 Windows 11 上实测。更新版本可能可用；这里使用的 Client API 仍是实验性的。
- DSH 官方的 **语音输入（Voice Input）** bundle 已安装并开启，且本地 **sensevoice-local** provider 已准备好。本插件只调用该 provider，不负责准备或打包模型。
- Node.js 20 或更新版本只用于构建和测试；运行时不需要额外的本地编译工具。

## 安装

~~~powershell
git clone https://github.com/go-kid/dsh-voice-wake.git
~~~

在 DSH 中打开 **插件 → 添加插件**。在对话框的**包名或地址**里填入克隆目录的绝对路径（也支持包名或 Git 仓库地址）。安装后启用 **语音唤醒**（bundle 名 `@go-kid/dsh-voice-wake`），并确认官方语音输入 bundle 已开启。目前还没有 npm 或插件市场发布。

启用后，输入框下方会出现 **开启语音唤醒 · 唤醒词：大肥鱼**。

## 用法

1. 点 **开启语音唤醒**，等状态变为 **正在监听**。开始时会有 0.7 秒安静环境校准。
2. 说 **“大肥鱼，今天天气怎么样？”** → DSH 语音服务转写 → 匹配开头的“大肥鱼” → 去掉唤醒词 → 只把 **今天天气怎么样？** 提交到**点开启按钮时所在的会话**。
3. 也可以只说 **大肥鱼**；状态会显示 **已唤醒，请在 10 秒内说指令**，下一句只要在这 10 秒内**开始**说，就会整体提交；超时会明确提示未发送，需要重新唤醒。
4. 发送完成后回到监听。再点 **停止语音唤醒** 或禁用插件即可关闭麦克风。

监听开始后目标会话固定；即使此时切换到其它会话，指令仍会发到开始监听的那个会话。

## 实现方式

- `src/client.ts` 是 DSH Client 模块，通过 `window.__ModuleLoader__.load` 加载。bundle 包含 host stub、Client 入口、挂载用的 Cordis patch 与 locale 元数据。
- UI 注册到 `conversation.composer.dock`，等待 `remote.speech` 和 `remote.session`，使用标准的 session-scope `sessionId` prop。
- `getUserMedia` 进入 Web Audio（优先 16 kHz）。`ScriptProcessorNode` 上的能量门限先校准环境噪声，保留 300 ms pre-roll；650 ms 静音或 12 s 上限后切句。音频在内存中重采样成 16 kHz 单声道 PCM16 WAV。
- `ctx.remote.speech.transcribe({ providerId: 'sensevoice-local', language: 'auto' }, signal)` 得到转录文本。
- `src/wake.ts` 用 `pinyin-pro` 的无调拼音匹配唤醒词，容忍同音词和重复唤醒词，再提取原始文本里剩下的部分。
- `ctx.remote.session.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text }], clientTimeZone }, signal)` 提交指令；`queue` 不会打断正在运行的一轮。
- 音频不离开本机：provider 明确固定为 `sensevoice-local`，本插件不会回退到云端 provider。

## 验证

- `npm run typecheck`、`npm run build` 通过。
- `npm test` 运行拼音唤醒测试，以及 Headless Chrome 集成测试。后者用真实的打包 `client.js`、真实 React / Web Audio 和假麦克风（播放 TTS WAV），DSH 的两个 Remote 为 mock；覆盖 16 kHz 单声道 PCM16 请求格式、一句式、两段式、`sessionId`/`mode`、`requestId` 与停止后的资源释放。 测试还包括 10 秒窗口的“开始说 / 说完”边界用例，以及错误态（错误色 token、隐藏健康监听点、单一 live region、无 aria-label 覆盖）。
- 也在真实 DSH Desktop 窗口、Windows 11 上实测：按钮、“正在监听”、真实 SenseVoice 转写“大肥鱼收到请继续。”，以及只包含“收到请继续。”的 `user/message` 都被观察到；第二条 `user/message` 确认发送后仍继续监听。
- 详细记录与截图见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

## 当前限制

- 唤醒词固定为 **大肥鱼**；还没有设置页、麦克风选择、托盘图标或登录后自启。
- 如果 DSH 官方语音输入 bundle 缺失/未启用，本 Client bundle 的依赖不可用，整个插件不会激活，界面也不会显示解释占位。
- 切句用能量门限，不是 Silero VAD；噪声环境可能需要调阈值。
- `ScriptProcessorNode` 在 Chrome 中已 deprecated（仍可用），控制台会有 warning。
- 两段式的 10 秒从“开始说出一句”起算；截止后只是转写未完成不会丢掉按时开始的指令。
- 窗口最小化/隐藏、失焦时的表现尚未实测；插件不会在失焦时主动停止。
- 一次只有一个目标会话；监听时切换会话不会改目标。
- 早期实验性插件，使用中的 DSH Client API 仍可能变化。

## 开发

~~~powershell
npm ci
npm run typecheck
npm run build
npm test
~~~

`npm test` 通过 `playwright-core` 启动本机 Chrome；可用 `VOICE_WAKE_CHROME` 指定路径。`tests/fixtures/tts_dafeiyu_48k_looped.wav` 是合成的 TTS 假麦克风测试音频。DSH 直接加载打包产物，因此 `client.js` 会提交进仓库。

发现问题请开 issue：https://github.com/go-kid/dsh-voice-wake/issues

## License

[Apache-2.0](LICENSE)