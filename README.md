# YT-Gemma-Sub — Local AI YouTube Subtitle Translator

Translate YouTube captions into **Traditional Chinese (or any language)** in real time, using a **fully local** LLM through [Ollama](https://ollama.com). No cloud, no API keys, nothing leaves your machine.

> A [Tampermonkey](https://www.tampermonkey.net/) / [Userscripts](https://github.com/quoid/userscripts) userscript.

*(繁體中文說明在下方 / Chinese docs below)*

---

## Features

- **Two translation modes**
  - **Prefetch mode** (Chrome/Tampermonkey): intercepts YouTube's caption request, grabs the whole transcript, and translates ahead of the playhead → complete sentences, on time, smoothest.
  - **Live mode** (fallback / Safari): reads the on-screen captions and translates sentence-by-sentence.
- **Draggable subtitle box** — drag it anywhere in the player; the position is remembered (per-player-size ratio, survives fullscreen & reloads). Double-click to reset.
- **Fully local & private** — talks only to `localhost:11434` (Ollama).

## Requirements

- **[Ollama](https://ollama.com)** running locally, with a chat model pulled.
- A userscript manager:
  - **Tampermonkey** (Chrome / Edge / Firefox) — supports both modes.
  - **Userscripts** (Safari) — live mode only (Safari can't intercept the caption request).

## Setup

### 1. Install Ollama and pull a model

```bash
# pick any chat model your machine can run
ollama pull gemma2:2b        # small & fast
# or: ollama pull llama3.2 / qwen2.5 / etc.
```

### 2. Allow the browser to reach Ollama (CORS) — **required**

By default Ollama rejects requests coming from `youtube.com` (HTTP 403). Allow it:

```bash
# macOS (Ollama app or brew):
launchctl setenv OLLAMA_ORIGINS "https://www.youtube.com"
# then restart Ollama

# or when running the server manually (any OS):
OLLAMA_ORIGINS="*" ollama serve
```

> On macOS + Homebrew, `brew services restart ollama` may reset this — set it via `launchctl` (as above) or add `OLLAMA_ORIGINS` to the brew service plist.

### 3. Install the userscript

- **Easiest:** install from Greasy Fork → *(link here once published)*
- **Or** open [`yt-gemma-sub.user.js`](./yt-gemma-sub.user.js) in your userscript manager.

### 4. Point it at your model

Open the script and edit the top of the config block:

```js
const MODEL = 'gemma2:2b';   // must match a model from `ollama list`
```

You can also change `SYS_PROMPT` to translate into a different language.

## Usage

1. Open a YouTube video and turn **CC** on.
2. Translated subtitles appear (yellow); a green `[Gemma]` status box shows the current mode.
3. **Drag** the subtitle to reposition it; **double-click** to reset to default.

## How it works

```
YouTube captions ──► (prefetch: intercept /api/timedtext  OR  live: read .ytp-caption-segment)
                 ──► split into sentences ──► Ollama (local LLM) ──► overlay on the player
```

## Limitations

- **Prefetch (smoothest) works in Chrome/Tampermonkey only.** Safari's Userscripts runs in an isolated world and can't intercept the caption request, so Safari gets live mode only.
- Larger models = better translations but more latency; pick a model your hardware can run in near-real-time.
- Reading YouTube's caption data sits in a ToS gray area. This is a personal-use accessibility/translation tool — use responsibly.

## License

[MIT](./LICENSE)

---
---

# 中文說明

用**本機** LLM(透過 [Ollama](https://ollama.com))把 YouTube 字幕**即時翻成繁體中文**(或任何語言)。全離線、不需 API key、聲音與內容都不離開你的電腦。是一支 Tampermonkey / Userscripts 油猴腳本。

## 功能

- **兩種模式**
  - **預抓模式**(Chrome/Tampermonkey):攔截 YouTube 的字幕請求,抓整份逐字稿,提前翻譯 → 完整句、準時、最順。
  - **即時模式**(fallback / Safari):讀畫面上的字幕,逐句翻。
- **字幕框可拖曳**:拖到播放器任何位置,會記住(用相對播放器寬高的比例,全螢幕、重整都記得)。**雙擊**還原預設。
- **全本機、私密**:只連 `localhost:11434`(Ollama)。

## 需求

- 本機執行 **[Ollama](https://ollama.com)**,並下載一個對話模型。
- 油猴管理器:**Tampermonkey**(Chrome/Edge/Firefox,兩種模式都行)或 **Userscripts**(Safari,只有即時模式)。

## 安裝步驟

### 1. 裝 Ollama、下載模型

```bash
ollama pull gemma2:2b        # 小又快，或換成你想要的模型
```

### 2. 讓瀏覽器能連到 Ollama(CORS)—— **必做**

Ollama 預設會擋來自 `youtube.com` 的請求(HTTP 403)。放行:

```bash
# macOS（Ollama app 或 brew）：
launchctl setenv OLLAMA_ORIGINS "https://www.youtube.com"
# 然後重啟 Ollama

# 或手動啟動伺服器時（任何系統）：
OLLAMA_ORIGINS="*" ollama serve
```

> macOS + Homebrew 下,`brew services restart ollama` 可能把這設定洗掉——請用上面的 `launchctl`,或把 `OLLAMA_ORIGINS` 寫進 brew 的 service plist。

### 3. 安裝腳本

- **最簡單**:從 Greasy Fork 一鍵安裝 → *(發佈後補連結)*
- **或**用油猴管理器開 [`yt-gemma-sub.user.js`](./yt-gemma-sub.user.js)。

### 4. 指定你的模型

打開腳本,改設定區最上面:

```js
const MODEL = 'gemma2:2b';   // 要對應 `ollama list` 裡有的模型
```

也可以改 `SYS_PROMPT` 翻成別的語言。

## 使用

1. 開 YouTube 影片、打開 **CC** 字幕。
2. 出現黃色翻譯字幕;左上角綠色 `[Gemma]` 框顯示目前模式。
3. **拖曳**字幕移動位置;**雙擊**還原預設。

## 限制

- **預抓模式(最順)只有 Chrome/Tampermonkey 能用。** Safari 的 Userscripts 跑在隔離環境、攔不到字幕請求,只能即時模式。
- 模型越大翻得越好但延遲越高;挑一個你硬體能接近即時跑的。
- 讀取 YouTube 字幕資料屬服務條款灰色地帶,請自行斟酌、僅供個人使用。

## 授權

[MIT](./LICENSE)
