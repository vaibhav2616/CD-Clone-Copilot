# CD Clone Copilot

A unified, **100% free (BYOK free-tier + offline local)** personal Windows AI desktop copilot combining the strongest capabilities of **cheating-daddy** (live-call teleprompter coaching, Gemini Live audio streaming, session history with Conversation/Screen/Context tabs, resume & JD personalization) and **OpenCluely** (stealth multi-window HUD, WinRT OCR text fast-path, region snipper, Code Sidebar with comment-free code rules, humanized Auto-Typer & Tap-to-Type, multi-provider failover routing, and panic wipe).

- **Zero subscriptions, zero mandatory accounts, zero telemetry.**
- **Windows DPAPI encryption** (`safeStorage`) for all saved API keys in `%APPDATA%\cd-clone-copilot\secrets.enc.json` (never stored in plain text or sent via URL query strings).
- **100% free-tier & local engines supported out of the box:** Google Gemini Free Tier, Groq Free Tier, OpenRouter `:free`, Ollama (offline local), LM Studio / llama.cpp / OpenAI-compatible endpoints, plus optional OpenAI/Anthropic BYOK fallbacks.
- **Standard Windows process behavior:** No taskbar icons (`skipTaskbar: true`), remains visible as a normal process in Task Manager, does **not** start at Windows login unless you opt in under **Settings → Stealth & Shortcuts**, and shuts down cleanly via **Quit** (`Settings` header) or `Ctrl+Alt+Q` (Panic Wipe hides HUD & clears active session; Quit exits the process completely).

---

## Unified Feature Highlights

### Windows HUD & Capture Exclusion (4 Coordinated Windows)
- **CommandPill** — Non-activating top-center floating control bar (`648×54` collapsed, auto-expands cleanly for banners and 14-skill dropdowns) excluded from standard Windows screen capture (`setContentProtection(true)` / `WDA_EXCLUDEFROMCAPTURE = 0x11` on Windows 10 2004+ / Windows 11).
- **AnswerDeck** — Non-activating markdown/KaTeX answer & follow-up window with multi-chat `< >` switching, entry navigation (`Ctrl+[` / `Ctrl+]`), live captions strip, and click-to-unlock follow-up input.
- **SnipperOverlay** — Multi-monitor cursor-display drag region capture (`Esc` or right-click cancels).
- **Settings & Onboarding Wizard** — **Quick Setup** (default 1-screen setup for non-technical users with show/hide key and auto-save on **Save & Start**), **Advanced 3-Step Setup**, and 7-tab modal (`AI Models`, `Audio & Voice`, `Skills & Context`, `History`, `Stealth & Shortcuts`, `Logs`, `About`).
- **Click-Through (`Alt+A`)**, **Hide/Show (`Ctrl+\`)**, **Opaque Solid Mode**, **HUD Opacity & Font Size**, **Launch at Windows Login** (off by default), and **Panic Wipe (`Ctrl+Alt+Q`)**.

> **Screen-Share Note:** `WDA_EXCLUDEFROMCAPTURE` hides the app's windows from standard Windows Desktop Window Manager capture APIs (DXGI / Windows Graphics Capture) used by Zoom, Google Meet, Microsoft Teams, Discord, OBS, and Snipping Tool on Windows 10 build 19041+ and Windows 11. On older Windows builds (< 19041), Windows falls back to a black rectangle (`WDA_MONITOR`). It does not prevent hardware capture cards, external cameras, or kernel-level capture tools from seeing the screen, and the app remains visible as a normal process in Task Manager (it does not hide processes, wipe OS traces, or bypass exam/proctoring lockdown browsers).

### Capture, OCR & Drag-and-Drop
- **WinRT OCR Fast-Path** — Persistent PowerShell worker running native Windows OCR (`Windows.Media.Ocr.OcrEngine`). Extracted text ≥ 24 characters skips uploading images to cut latency and free-tier token usage; otherwise seamlessly falls back to resized JPEG Vision capture.
- **Live Watch Mode** — Periodic screen polling with SHA-256 frame deduplication so unchanged frames never trigger duplicate API calls.
- **Drag-and-Drop** — Drop screenshots (`.png`, `.jpg`, `.jpeg`, `.webp`, `.bmp`, `.gif`) or code/text files (up to 512 KB) directly onto the CommandPill via Electron 35 `webUtils.getPathForFile`.

### 14 Unified Skills & 15 Coding Languages
- **Technical:** `DSA & Coding`, `System Design`, `SQL & Data`, `Web Dev & Debug`, `Quiz / MCQ`
- **Live Call & Coaching:** `Live Interview`, `Behavioral (STAR)`, `Sales Call`, `Team Meeting`, `Presentation / Pitch`, `Negotiation`, `Exam Assistant`
- **General & Custom:** `General Copilot`, `Custom Prompt`
- **Custom Prompt Overrides** — Edit and save Markdown overrides per skill (`<dataDir>/skills/<skillId>.md`) right inside **Settings → Skills & Context**.
- **Candidate Context** — Local `profile.json` storing Target Role, Resume Summary (supports drag-dropping `.txt`/`.md` resumes), and Job Description.

### Dual-Channel Audio & STT
- **Dual / System Loopback (WASAPI) / Microphone** capture owned solely by `CommandPill` (16 kHz mono PCM16, 100 ms chunks).
- **Gemini Live WebSocket** — Both `stt_then_router` (transcription + proactive 10-minute session renewal + clean drain) and `direct_qa` (direct multimodal streaming with thought-part filtering & context restoration on reconnect). Uses `x-goog-api-key` header (never query params).
- **Groq Whisper Turbo** (`whisper-large-v3-turbo`) with acoustic RMS VAD, 300 ms pre-roll, silence hangover, and hallucination filtering.
- **Local Whisper HTTP** (`whisper.cpp` `/inference` or OpenAI-compatible `/v1/audio/transcriptions`) for 100% offline transcription.

### Code Sidebar & Humanized Auto-Typer
- Extracts fenced code blocks into the **Code Sidebar** with one-click **Copy**, **Auto-Type** (`SendInput` with WPM control, countdown delay + skip, pause/resume/cancel, auto-indent trimming, bracket pairing), and **Tap-to-Type** (`WH_KEYBOARD_LL` one-char-per-keystroke mode, `Esc` cancels).
- **UIPI Safety Fallback** — If a target elevated/Administrator window blocks `SendInput`, remaining code is automatically copied to your clipboard with a notification banner.

### Free Multi-Provider AI Router
- Priority-ordered failover across enabled routes (`pre-token` failover only so partial streams are never spliced).
- Automatic reasoning-tag stripping (`<think>`, `<thinking>`, `<reasoning>`, `<thought>`) on both backend and renderer.
- Live **Fetch Models**, **Verify Key**, **Test Route**, and advisory daily free-tier usage tracking (requests/chars are never blocked locally).
- Placeholder Custom URL (`https://api.example.com/v1`) is blocked with an explicit warning.

---

## Quick Start

### Prerequisites
- Windows 10/11 (x64)
- Node.js 20+ and npm

### Install & Run
```powershell
npm install
npm start
```

For hot-reload development:
```powershell
npm run dev
```

### Choose Your Free AI Setup (Onboarding Wizard or Settings → AI Models)
1. **Google Gemini (Free Tier)** — Create a free key in Google AI Studio, paste it into **AI Models**, click **Save Key** & **Verify Key**.
2. **Groq (Free Tier)** — Free ultra-fast inference (`openai/gpt-oss-120b`, `qwen/qwen3.6-27b`) and `whisper-large-v3-turbo` STT.
3. **OpenRouter (`:free`)** — Use zero-cost `:free` community models behind a single free BYOK key.
4. **Ollama (100% Offline Local)** — Install Ollama locally, pull a model (e.g. `ollama pull qwen2.5-coder:7b`), enable **Ollama** at `http://127.0.0.1:11434`. Zero API key required.
5. **Local / OpenAI-Compatible** — Point to LM Studio (`http://127.0.0.1:1234/v1`), `llama.cpp`, or `vLLM`.
6. **Optional Offline STT** — Run `whisper.cpp` server (`http://127.0.0.1:8080/inference`) and select **Local Whisper** under **Audio & Voice**.

---

## Default Global Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+S` | Snap Full Screen & Solve (OCR fast-path or Vision) |
| `Ctrl+Shift+A` | Snip Screen Region |
| `Ctrl+Enter` | Next Step / Quick Snap |
| `Alt+R` | Toggle Voice Listening |
| `Ctrl+Shift+C` | Open Answer Deck & Focus Follow-Up Input |
| `Ctrl+[` / `Ctrl+]` | Previous / Next Response in Active Chat |
| `Ctrl+Shift+Up` / `Down` | Scroll Answer Deck Up / Down |
| `Ctrl+\` | Hide / Show HUD |
| `Alt+A` | Toggle Click-Through Overlay |
| `Ctrl+Up` / `Down` / `Left` / `Right` | Nudge HUD Windows |
| `Ctrl+,` | Open / Close Settings & History |
| `Ctrl+Alt+Q` | Panic Wipe (Hide all, stop audio/typer, clear active session) |

All shortcuts are customizable in **Settings → Stealth & Shortcuts**.

---

## Scripts & Verification

```powershell
npm run typecheck   # Strict TypeScript check for renderer + electron main
npm run test        # Vitest unit & component tests (47 tests)
npm run build       # Vite renderer + esbuild main/preload bundles
npm run test:e2e    # Headless Electron smoke test (4 windows, Win32 0x11 affinity, bootstrap)
npm run dist:win    # Build Windows portable + NSIS installer .exe into release/
```

### Windows `.exe` Packaging
`npm run dist:win` outputs unsigned local binaries to `release/`:
- `CD-Clone-Copilot-1.0.3-portable.exe` — Run directly with no installer.
- `CD-Clone-Copilot-1.0.3-setup.exe` — Standard NSIS installer (does not auto-launch after install or register login startup).

Because binaries are unsigned local builds, Windows SmartScreen may show an unrecognized-app prompt the first time you run them on another PC.

---

## Contributors
- **vaibhav2616** — Project owner
- **Antigravity** — Architecture, bug fixes, packaging, and QA automation

---

## Local Data Location & Privacy
All data lives strictly on your machine under `%APPDATA%\cd-clone-copilot\`:
- `settings.json` — Preferences, provider route priority, keybinds (`clickThrough` always resets to `false` on launch).
- `secrets.enc.json` — DPAPI-encrypted API keys (redacted in all logs and error messages).
- `chats.json` — Multi-session history (raw screenshot bytes are never persisted on disk).
- `profile.json` — Local Target Role, Resume Summary, and Job Description.
- `limits.json` — Advisory daily free-tier request/character counters.
- `skills/<skillId>.md` — Optional user-authored custom system prompt overrides.

Use **Settings → Stealth & Shortcuts → Clear All Data** at any time to wipe keys, chats, profile, limits, logs, and reset settings.
