# Opus Shell

A calm AI chat workspace with a native desktop app, a true-black dark theme, conversations, projects, memory, file attachments, token usage counts and a pluggable AI provider system. With PC access turned on, it works on your computer like OpenCode: the AI can read and write files and run commands in a folder you choose.

Opus Shell never fakes AI. It shows **AI disconnected** until a real provider answers, and the model list always comes live from that provider.

## Quick start

```bash
npm install                 # root: React + Vite + TypeScript + tsx
npm run build               # typecheck + build the client to dist/
npm start                   # http://localhost:3000 (serves dist/ and /api)
```

Requires Node.js 22.5+ (built-in `node:sqlite`). Tested on Node 24.22.1. Data lives in `server/data/` (`opus.db` + `uploads/`). Set `OPUS_DATA_DIR` to move it, `PORT` to change the port, `HOST` to change the bind address (`0.0.0.0` by default).

## Desktop app (native, no Chrome)

Ready-to-run builds are on the [Releases page](https://github.com/rayband966-boop/opus-shell/releases) and, when built locally, in `release/native/`:

| File | System |
| --- | --- |
| `opus-shell_1.5.0_amd64.deb` | Linux Mint 22 / Ubuntu 24.04 and newer, x86-64 (recommended) |
| `OpusShell-desktop-linux-x64.tar.gz` | Linux x86-64, no install |
| `OpusShell-desktop-win32-x64.zip` | Windows 10/11 x86-64 |
| `OpusShell-1.5.0-ios-beta-unsigned.ipa` | iPhone, beta, unsigned (see [iPhone app](#iphone-app-beta)) |
| `SHA256SUMS-native.txt` | SHA-256 checksums for the desktop files |

The desktop app is a small native window that uses the webview that comes with your system: **WebKitGTK** on Linux and **Microsoft Edge WebView2** on Windows. It is not Electron and it does not bundle Chrome or Chromium. The window starts `opus-server` (the Opus Shell server and client in one executable) from the same folder, opens it, and stops it when the window closes. You do not need Node.js, npm or a browser. No key ships with the app.

- **Linux Mint / Ubuntu (.deb)**: double-click the file, or run `sudo apt install ./opus-shell_1.5.0_amd64.deb`. Start **Opus Shell** from the application menu (Start menu). Remove it with `sudo apt remove opus-shell-desktop`. The package needs `libwebkit2gtk-4.1-0` (most current desktops already have it).
- **Linux (tar.gz)**: extract it, open the `OpusShell-desktop-linux-x64` folder, then run `./install.sh` once. It copies the app to `~/.local/opt/opus-shell` and adds **Opus Shell** to the application menu (Start menu). You can also double-click `OpusShell` directly.
- **Windows**: extract the zip, open `OpusShell-desktop-win32-x64`, then double-click `Install OpusShell.cmd`. It copies the app to `%LOCALAPPDATA%\\Programs\\OpusShell` and adds **Opus Shell** shortcuts to the Desktop and the Start Menu. You can also run `OpusShell.exe` directly. Windows may show a SmartScreen warning because the app has no paid code-signing certificate: choose More info, then Run anyway. WebView2 is already on Windows 10 and 11 in almost all cases; if the window does not open, install the Microsoft Edge WebView2 Runtime.
- **Just open it.** The app starts its own server on this computer (`http://127.0.0.1:3000/`, or the next free port) and shows it in its own window. It listens on your local network. This computer is always allowed; other computers need a device token.
- Open **Settings** (or press `Ctrl+,`) to see the **Server** card: connection state, address, app version and data folder. **Check server** tests the server again.
- App data is stored in `~/.local/share/opus-shell/` on Linux and `%APPDATA%\\Opus Shell\\` on Windows (`opus.db` and `uploads/`). Set `OPUS_DATA_DIR` to use another folder, `OPUS_PORT` to pick a port.
- Build the desktop app on the current system with `npm run build:native` (Linux needs `libwebkit2gtk-4.1-dev` and `libgtk-3-dev`). Output goes to `release/native/`. GitHub Actions builds both systems with `.github/workflows/desktop-native.yml`.

## PC access (files and terminal for every model)

Open **Settings → PC access** on the computer that runs the server:

1. Pick an **Access mode**:
   - **Off** - the AI cannot touch files or run commands. This is the default.
   - **Ask for approval** - the AI asks before every single action, even listing a folder or reading a file. Each request appears in the chat with its own **Approve** and **Deny** buttons. Nothing runs until you tap Approve.
   - **Full access** - the AI reads and writes files and runs commands in the workspace folder without asking.
2. Set the **Workspace folder** to the full path the AI may use, for example `C:\\Users\\you\\projects\\app` or `/home/you/projects/app`.
3. Click **Save changes**.

The mode is a server setting, so it works the same for **every provider and model** you choose (OpenRouter, Groq, Google Gemini, custom endpoints and Ollama). Then ask in any chat: "List the files here and fix the failing test." The server gives the model four tools: `list_files`, `read_file`, `write_file` and `run_command`.

- Paths are relative to the workspace folder. Paths outside it (including links that point outside) are refused.
- Commands run on the server computer with your user rights, in the workspace folder or a folder inside it. Default timeout 30 seconds, maximum 120 seconds.
- Up to 8 tool steps per reply. Every step appears in the chat in a **PC steps** card with its output. Open a step to see the command, file or error.
- The model must support tool calls; if it ignores them, choose another model.
- PC access is off by default. Keep the workspace limited to files the AI may change, and do not run the server as administrator or root.

## Token usage

- Every assistant reply that the provider counts shows `in · out · total tokens` under the reply.
- The chat header shows the token total for that chat.
- **Settings → Token usage** shows the total tokens, input tokens, output tokens and number of replies for the whole server.
- OpenRouter, Groq, Gemini and Ollama report real token counts. When a provider does not report counts (for example some custom endpoints), the count is an estimate (about 4 characters per token), starts with `~`, and the Settings card says how many replies are estimates.

## iPhone app (beta)

A beta iPhone build is on the [Releases page](https://github.com/rayband966-boop/opus-shell/releases) as `OpusShell-<version>-ios-beta-unsigned.ipa`. The GitHub Actions workflow `.github/workflows/ios-beta.yml` builds the web client, copies it into the app as the `web` folder, and builds the unsigned IPA on a macOS runner from `ios/project.yml` and `ios/OpusShell/`.

The iPhone app runs fully on the phone. The web client is built into the app, with a phone layout: dark black screen, a drawer with Chats, Projects and Memory, an orange mark and serif greeting on an empty chat, and a rounded composer at the bottom. Small scripts in the app (`ondevice-1..4.js`) answer the `/api` routes and talk to AI providers directly. Chats, settings, projects, memories and keys stay in the phone's local storage. Sign in with OpenRouter or add a free Groq or Gemini key, or use Ollama on your network. Files attached on the phone can be at most 1 MB. The phone app does not connect to a computer: PC access and token usage do not work on the phone.

The IPA is **unsigned**. Sign it with an Apple ID on a computer using Sideloadly or AltStore. A free Apple ID makes the app expire after 7 days; a paid Apple Developer account lasts a year. Or build and sign on a Mac: `brew install xcodegen`, run `xcodegen generate` in `ios/`, open `ios/OpusShell.xcodeproj` in Xcode, choose your team, then Run or Archive.

## Providers

| Provider | Type | Key |
| --- | --- | --- |
| **Ollama** | Local, runs on your machine | None. Set the URL in Settings (default `http://localhost:11434`). |
| **OpenRouter** | Free models only (filtered to zero price) | Free OpenRouter key from https://openrouter.ai/keys | 
| **Groq** | Free tier | Free Groq key from https://console.groq.com/keys |
| **Google Gemini** | Free tier | Free key from https://aistudio.google.com/app/apikey |
| **Custom endpoint** | Any OpenAI-compatible server (LM Studio, vLLM, llama.cpp) | Optional key |

**Default fallback**: `fallbackProvider` is `groq` by default. When the selected provider is unreachable (for example Ollama is not running), the server tries the fallback provider, picks a live model from it, and writes the reply with that provider and model. If the fallback has no key (or does not answer either), the app stays **AI disconnected** and shows both reasons. Set it to **None** or another provider in Settings → AI provider → **Default fallback**.

Keys can also come from environment variables: `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `CUSTOM_API_KEY`, `CUSTOM_BASE_URL`, `OLLAMA_URL`. Keys saved in Settings are stored in the local SQLite database and are never sent back to the browser (only a "set" marker and hint). The app does not ship with any key. Paste a key in Settings to connect OpenRouter; the old one-click desktop sign-in was part of the removed Electron app.

The model picker lists only live models from the active provider. There are no hard-coded or placeholder models.

### Optional: real local AI with Ollama

1. Install Ollama from https://ollama.com/download and start it.
2. Run `ollama pull qwen2.5:0.5b` (or any model you like, and a model that supports tools for PC access).
3. Open Settings → AI provider → Ollama → **Test connection**. The model appears in the chat box model picker.

## Features

- **Chat**: streaming replies over SSE, stop, regenerate, retry after error, markdown with copyable code blocks, collapsible reasoning text when a provider sends it.
- **Conversations**: saved in SQLite, auto-titled after the first message, rename, delete, grouped by date in the sidebar.
- **Projects**: group chats, standing instructions injected into every chat in the project, edit and delete.
- **Memory**: saved facts, on/off per item and a global switch; enabled facts are injected into the system prompt.
- **Attachments**: up to 8 files per message, 8 MB each on a server (1 MB on the phone). Text files are included in the prompt, images are forwarded to vision-capable providers, files are served from `/api/attachments/:id`.
- **Settings**: theme (light is warm neutral, dark is true black), server status card, PC access mode (Off / Ask for approval / Full access), token usage, provider choice, keys, Ollama URL, custom endpoint, reasoning effort (off / low / medium / high), temperature, custom instructions, memory switch.
- **Mobile**: sidebar becomes a drawer, single-column layout, no horizontal overflow at 390 px.

## API overview

All routes are under `/api`.

- `GET /api/health` — status, including live AI connection state
- `GET /api/providers`, `GET /api/providers/:id/status`, `GET /api/models?provider=`
- `GET|PUT /api/settings` — includes `pcAccess` and `pcWorkspace`
- `GET /api/usage` — token totals over all replies
- `GET|POST /api/conversations`, `GET|PATCH|DELETE /api/conversations/:id`
- `POST /api/conversations/:id/messages` — SSE: `meta`, `delta`, `reasoning`, `tool`, `done`, `error`
- `POST /api/conversations/:id/regenerate` — SSE
- `POST /api/approvals/:id` — approve or deny one waiting PC action (ask mode)
- `GET|POST /api/projects`, `GET|PATCH|DELETE /api/projects/:id`
- `GET|POST /api/memories`, `PATCH|DELETE /api/memories/:id`
- `POST /api/attachments`, `GET|DELETE /api/attachments/:id`

## Project layout

```
opus-shell/
  index.html, src/                React + TypeScript client (Vite)
  server/
    src/index.ts                  entry for "npm start"
    src/app.ts                    HTTP routes, SSE, PC tool loop, static files
    src/pair.ts                   QR pairing (codes, device tokens, request guard)
    src/pc.ts                     PC tools (list/read/write files, run commands)
    src/providers.ts              Ollama + OpenAI-compatible providers, tools, usage
    src/db.ts                     SQLite store (node:sqlite), token totals, uploads
    test/api.test.ts              18 API tests with a local Ollama-compatible stub
    test/pair.test.ts             4 pairing tests
  scripts/build-native.mjs        builds the native desktop app for this OS
  packaging/native-server.ts      server entry bundled as "opus-server"
  packaging/native/main.cpp       native window (system webview, starts the server)
  packaging/native/CMakeLists.txt CMake build for the window
  packaging/desktop/icon.*        app icons
  packaging/standalone.ts         entry for the single-file executables
  scripts/build-exe.mjs           builds single-file executables
  ios/project.yml                 XcodeGen spec for the iPhone beta app
  ios/OpusShell/                  SwiftUI app: WebView, ondevice-1..4.js
  .github/workflows/ios-beta.yml       builds the unsigned beta IPA on macOS
  .github/workflows/desktop-native.yml builds the native desktop apps on Linux and Windows
  release/                        built apps and checksums
```

## Scripts

```bash
npm run build         # typecheck client + build dist/
npm run typecheck     # client + server typecheck
npm test              # 22 API tests
npm start             # production server on :3000
npm run build:native  # build the native desktop app for this OS
npm run build:exe     # build client + Linux and Windows single-file server executables
npm run dev           # Vite dev server on :5173 (proxies /api to :3000)
npm run dev:server    # API server in watch mode
```

## Known limits

- The AI connection is only as good as the selected provider. Ollama must be running for local models; hosted free tiers need your own free key.
- Reasoning effort is forwarded only to providers/models that support it; rejection is retried once without the parameter.
- PC tools need a model that supports tool calls. Tool calls are limited to 8 steps per reply and to one workspace folder. Files larger than 2 MB cannot be read; written content is limited to 400,000 characters; command output is cut at 20,000 characters.
- Chat memory is explicit (facts you add on the Memory page). There is no automatic fact extraction.
- Images work only with vision-capable models. A text-only model receives the file but cannot see it.
- Token counts are exact only when the provider reports them; otherwise they are estimates and marked with `~`.
- SQLite is single-process local storage. There is no multi-user login; a device token guards network access from other computers.
- The desktop builds are made by GitHub Actions. The bundled server executable was run and checked here on Linux; the native window (WebView2 on Windows, WebKitGTK on Linux) was compiled by the workflow but not opened on a real Windows or Linux desktop here. Install it and check the window and the Start Menu shortcut.
- The Linux build needs WebKitGTK 4.1 (Linux Mint 22 / Ubuntu 24.04 or newer). Older systems without `libwebkit2gtk-4.1-0` cannot open the .deb app.
- The phone app does not use the remote pairing command; that flow was removed because it did not work. The iPhone app is a beta: the Swift code is built by the workflow and must be installed and tested on a real iPhone.
