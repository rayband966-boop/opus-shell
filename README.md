# Opus Shell

A calm AI chat workspace with a warm-neutral design: conversations, projects, memory, attachments, settings and a pluggable AI provider system.

Opus Shell never fakes AI. It shows **AI disconnected** until a real provider answers, and the model list always comes live from that provider.

## Quick start

```bash
npm install                 # root: React + Vite + TypeScript + tsx
npm run build               # typecheck + build the client to dist/
npm start                   # http://localhost:3000 (serves dist/ and /api)
```

Requires Node.js 22.5+ (built-in `node:sqlite`). Tested on Node 24.22.1.

Data lives in `server/data/` (`opus.db` + `uploads/`). Set `OPUS_DATA_DIR` to move it, `PORT` to change the port, `HOST` to change the bind address.

## Desktop app (recommended, no install needed)

Ready-to-run desktop builds are on the [Releases page](https://github.com/rayband966-boop/opus-shell/releases) and, when built locally, in `release/`:

| File | System |
| --- | --- |
| `opus-shell_1.4.1_amd64.deb` | Linux Mint and other Debian/Ubuntu x86-64 desktops (recommended) |
| `OpusShell-desktop-linux-x64.tar.gz` | Linux Mint and other x86-64 Linux desktops (no install) |
| `OpusShell-desktop-win32-x64.zip` | Windows 10/11 x86-64 |
| `OpusShell-1.4.1-ios-beta-unsigned.ipa` | iPhone, beta, unsigned (see [iPhone app (beta)](#iphone-app-beta)) |

Each desktop build is a folder with the Electron window, the Opus Shell server and the client. You do not need Node.js, npm, a browser or any other file.

- **Linux Mint (installed app)**: download `opus-shell_1.4.1_amd64.deb` and double-click it (or run `sudo apt install ./opus-shell_1.4.1_amd64.deb`). This installs the app to `/opt/opus-shell`, adds **Opus Shell** to the application menu with its icon, and makes the `chrome-sandbox` helper setuid root so the window starts normally. Start it from the menu or with `opus-shell` in a terminal. Remove it with `sudo apt remove opus-shell-desktop`.
- **Linux Mint (no install)**: extract the `.tar.gz` (right-click → Extract Here, or `tar -xzf OpusShell-desktop-linux-x64.tar.gz`), open the folder `OpusShell-desktop-linux-x64`, then double-click `OpusShell`. If nothing starts, right-click `OpusShell` → Properties → Permissions → allow executing as a program.
- **Windows**: extract the `.zip`, open the folder `OpusShell-desktop-win32-x64`, then double-click `Install OpusShell.cmd`. It copies the app to `%LOCALAPPDATA%\Programs\OpusShell`, adds **Opus Shell** shortcuts to the Desktop and the Start Menu, and starts the app. You can also skip the install and double-click `OpusShell.exe` directly. Windows may show a SmartScreen warning because the file has no paid code-signing certificate. Choose More info, then Run anyway.
- **Just open it.** The app starts its own Opus Shell server on this computer (`http://127.0.0.1:3000/`, or the next free port), connects to it automatically and shows it in its own window. No browser tab and no console window. Closing the window stops the server.
- Open **Settings** in the sidebar (or press `Ctrl+,`) to see the **Server** card: connection state, address, app version and data folder. **Check server** tests the current server again.
- **Remote server (desktop app)**: in Settings → Server → **Server address**, pick **Remote server**, type the address of an Opus Shell server that you host (for example `https://opus.example.com`, with no `/api` at the end), click **Test remote server**, then **Connect and reload**. The window then uses that server for chats, projects, memory, settings and AI keys. Pick **This computer** → **Use local server and reload** to go back. The remote address is saved in `desktop-server.json` in the app data folder. If the remote server cannot be reached at startup, the error screen shows **Use local server** so you can always get back.
- The app always runs its small local server to serve the app window. In remote mode that local server is not used for chats, and only `/api` calls go to the remote server. The remote server must answer `/api/health` with `ok: true` and `apiVersion: 1`, and must allow the app window's origin for `/api` calls (the Opus Shell server already sends `Access-Control-Allow-Origin`).
- **Host a server for remote use**: run the server with `HOST=0.0.0.0 PORT=3000` on the server machine, then put it behind HTTPS (for example Caddy, nginx or a Cloudflare Tunnel). Opus Shell has no login or user accounts. Add a reverse-proxy password or keep the address private, because anyone who can open the address can use the server and its stored AI keys.
- The server is not an AI server. For AI replies, connect an AI provider in Settings → AI provider (for example Ollama, or a free key). **Groq is the default fallback**: when the selected provider (Ollama by default) does not answer, the app uses Groq instead if a Groq key is saved in Settings or in the `GROQ_API_KEY` environment variable. You can change or turn off the fallback in Settings → AI provider → **Default fallback**. Until a real provider answers, the app shows the honest **AI disconnected** state.
- **One-click OpenRouter sign-in (desktop app)**: when the app shows **AI disconnected**, click **Sign in with OpenRouter** (also on the OpenRouter provider card in Settings). Opus Shell opens `openrouter.ai` in your browser. Sign in, or make a free OpenRouter account (no card needed), and authorize Opus Shell. The app then receives its own API key for that account, saves it in the server database (it is never shown again and never sent to the window), and switches to OpenRouter free models. This uses OpenRouter OAuth PKCE with a short-lived callback on `http://localhost:<port>/callback` (the app listens on both `127.0.0.1` and `::1` loopback). Free models have limits: 20 requests a minute and 50 requests a day per account (1,000 a day after buying $10 of credits). A green **AI disconnected** cannot be faked: the app only shows connected after OpenRouter lists real models.
- App data is stored in `~/.local/share/opus-shell/` on Linux and `%APPDATA%\Opus Shell\` on Windows (`opus.db` and `uploads/`). Set `OPUS_DATA_DIR` to use another folder, `PORT` to pick a port, `HOST` is always `127.0.0.1`.
- Only one copy runs at a time. Starting the app again focuses the open window.
- Build the desktop builds with `npm run build:desktop`. They need `npm install` first (Electron and the packager are dev dependencies). Output is written to `opus-shell/release/` with `SHA256SUMS-desktop.txt`. The script also builds `opus-shell_<version>_amd64.deb` (needs `dpkg-deb`, present on Debian/Ubuntu/Mint) and adds `Install OpusShell.cmd` to the Windows folder.

## iPhone app (beta)

A beta iPhone build is on the [Releases page](https://github.com/rayband966-boop/opus-shell/releases) as `OpusShell-<version>-ios-beta-unsigned.ipa`. The GitHub Actions workflow `.github/workflows/ios-beta.yml` builds it on a macOS runner from `ios/project.yml` and `ios/OpusShell/`. You can also run that workflow by hand from the Actions tab.

The iPhone app is a thin WebView shell. The Opus Shell server (Node.js) cannot run on iOS, so the app does not include it:

- Run an Opus Shell server where the iPhone can reach it: on your computer on the same Wi-Fi (`HOST=0.0.0.0 npm start`) or on a server you host behind HTTPS. For AI replies, use **Sign in with OpenRouter** in the iPhone app (see below), or add a provider key in Settings on the server.
- Open the app, type the server address (for example `http://192.168.1.20:3000`), and tap **Connect**. The app saves the address on the device. Tap the small gear button at the top right to change it.
- **Sign in with OpenRouter (iPhone app)**: when the app shows **AI disconnected**, tap **Sign in with OpenRouter** (also on the OpenRouter provider card in Settings). A Safari window opens inside the app. Sign in or make a free OpenRouter account, then authorize Opus Shell. The app receives its own code on a short-lived listener on `127.0.0.1`, exchanges it for an API key with OpenRouter, and saves the key on the Opus Shell server (the phone does not keep the key). The key is never shown again. OpenRouter accepts callback URLs on https or localhost/127.0.0.1 only, so the callback stays on the phone itself and no server or website is needed for it. If you cancel the Safari window, nothing is saved.
- The server has no login. Use it only on a network you trust, or put it behind a password.

The IPA is **unsigned**. iPhone does not install unsigned apps directly. Sign it with an Apple ID on a computer:

- **Sideloadly** (Windows or macOS) or **AltStore**: connect the iPhone, add the IPA, and sign in with an Apple ID. A free Apple ID makes the app expire after 7 days and needs a re-sign; a paid Apple Developer account ($99 a year) lasts a year. TestFlight needs a paid account and an App Store Connect upload.
- Or build and sign on a Mac: `brew install xcodegen`, run `xcodegen generate` in `ios/`, open `ios/OpusShell.xcodeproj` in Xcode, choose your team in Signing & Capabilities, then Run or Archive.

Beta limits:

- The iPhone build was made by the GitHub Actions workflow, not by hand. It was not run on a real iPhone.
- On the local network, iOS asks for local network permission the first time the app connects.
- The iPhone OpenRouter sign-in was compiled by the GitHub Actions workflow. It was not completed with a real OpenRouter account on a real iPhone; the desktop version of the same flow was checked against OpenRouter's auth and exchange endpoints.

## Single-file executables (browser version)

The older single-file builds are on the [Releases page](https://github.com/rayband966-boop/opus-shell/releases) (when built locally, in `release/`). They start the same server and open it in your default browser:

| File | System |
| --- | --- |
| `OpusShell-linux-x64` | Linux Mint and other x86-64 Linux desktops |
| `OpusShell-windows-x64.exe` | Windows 10/11 x86-64 |

Each file contains the Node runtime, the Opus Shell server and the client. You do not need Node.js, npm or any other file.

- **Linux Mint**: right-click the file, open Properties, allow executing as a program, then double-click it. In a terminal: `chmod +x OpusShell-linux-x64 && ./OpusShell-linux-x64`.
- **Windows**: double-click `OpusShell-windows-x64.exe`. Windows may show a SmartScreen warning because the file has no paid code-signing certificate. Choose More info, then Run anyway.
- The app starts at `http://127.0.0.1:3000/` and opens your default browser. If port 3000 is busy, it tries the next free port. If another Opus Shell is already running, it opens that one.
- Keep the console window open while you use the app. Press Ctrl+C to stop it.
- Start options: `--no-open` (do not open the browser), `PORT=3100` (pick a port), `HOST=0.0.0.0` (reach it from other devices on your network), `OPUS_DATA_DIR=/path` (pick the data folder).
- App data is stored in `~/.local/share/opus-shell/` on Linux and `%APPDATA%\Opus Shell\` on Windows (`opus.db` and `uploads/`). The source version still uses `server/data/`.
- Build them again with `npm run build:exe`. The script downloads the official Node.js 24.22.1 Windows binary, checks its SHA-256 checksum, and injects the same app bundle into both runtimes. Output is written to `opus-shell/release/` with `SHA256SUMS.txt`.
- For AI replies, install and start Ollama (or add a free provider key in Settings). The app works without it and shows the honest disconnected state.

### Optional: real local AI with Ollama

1. Install Ollama from https://ollama.com/download and start it.
2. Run `ollama pull qwen2.5:0.5b` (or any model you like).
3. Open Settings → AI provider → Ollama → **Test connection**. The model appears in the chat box model picker.

No Ollama is required to launch the app. Without a provider the app still runs and shows the honest disconnected state.

## Share the app with someone else

There is no unlimited free AI key, and the app ships with no key. Do not put your own key inside the app files: anyone who gets the app can read it, use your quota, and sharing keys breaks most provider terms. Instead:

- Share the installer (`.deb` or `.zip`).
- On the other person's computer, the app shows **AI disconnected** and a **Sign in with OpenRouter** button.
- That person signs in (or makes a free OpenRouter account with email or Google) and clicks allow. The app then works with that person's own free OpenRouter models. No key copying and no server for the sharer to host.
- Each account has its own free limits (20 requests a minute, 50 a day) and can pay for more itself. If many people need much more free use, the alternatives need a server you run or each person's own Groq, Gemini or Ollama setup.

The flow needs internet access to `openrouter.ai` and a browser on the same computer. In browser mode (not the desktop app or the iPhone app) the sign-in button is hidden; paste an OpenRouter key instead. Remote-server mode saves the key on the remote server. The iPhone app has the same **Sign in with OpenRouter** button: OpenRouter only accepts https or localhost callbacks, so the iPhone app receives the callback on a short-lived listener on `127.0.0.1` and saves the key on its Opus Shell server.

## Providers

| Provider | Type | Key |
| --- | --- | --- |
| **Ollama** | Local, runs on your machine | None. Set the URL in Settings (default `http://localhost:11434`). |
| **OpenRouter** | Free models only (filtered to `:free`, zero price) | Free OpenRouter key from https://openrouter.ai/keys |
| **Groq** | Free tier | Free Groq key from https://console.groq.com/keys |
| **Google Gemini** | Free tier | Free key from https://aistudio.google.com/app/apikey |
| **Custom endpoint** | Any OpenAI-compatible server (LM Studio, vLLM, llama.cpp) | Optional key |

**Default fallback**: the saved setting `fallbackProvider` is `groq` by default. When the selected provider is unreachable (for example Ollama is not running), the server tries the fallback provider, picks a live model from it, and writes the reply with that provider and model. If the fallback has no key (or does not answer either), the app stays **AI disconnected** and shows both reasons. Set it to **None** or another provider in Settings → AI provider → **Default fallback**. The fallback only starts when the primary provider is down at the start of a request; a failure halfway through a reply is shown as an error.

Keys can also come from environment variables: `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `CUSTOM_API_KEY`, `CUSTOM_BASE_URL`, `OLLAMA_URL`. Keys saved in Settings are stored in the local SQLite database and are never sent back to the browser (only a "set" marker and hint). The app does not ship with any key; each user adds their own key or environment variable.

The model picker lists only live models from the active provider. There are no hard-coded or placeholder models.

## Features

- **Chat**: streaming replies over SSE, stop, regenerate, retry after error, markdown with copyable code blocks, collapsible reasoning text when a provider sends it.
- **Conversations**: saved in SQLite, auto-titled after the first reply, rename, delete, grouped by date in the sidebar.
- **Projects**: group chats, standing instructions injected into every chat in the project, edit and delete.
- **Memory**: saved facts, on/off per item and a global switch; enabled facts are injected into the system prompt. Verified end to end: saved "My name is Alex", asked "What is my name?", the model answered "Alex".
- **Attachments**: up to 8 files per message, 8 MB each. Text files are included in the prompt, images are forwarded to vision-capable providers, files are stored on disk and served from `/api/attachments/:id`.
- **Settings**: theme (light / dark / system, saved on server and in localStorage), server status card (connection, address, app version, data folder), provider choice, keys, Ollama URL, custom endpoint, reasoning effort (off / low / medium / high, sent only when supported with a graceful fallback), temperature, custom instructions, memory switch.
- **Model selection**: live list in the chat box picker.
- **Mobile**: sidebar becomes a drawer, single-column layout, no horizontal overflow at 390 px.

## API overview

All routes are under `/api`.

- `GET /api/health` — status, including live AI connection state
- `GET /api/providers`, `GET /api/providers/:id/status`, `GET /api/models?provider=`
- `GET|PUT /api/settings`
- `GET|POST /api/conversations`, `GET|PATCH|DELETE /api/conversations/:id`
- `POST /api/conversations/:id/messages` — SSE: `meta`, `delta`, `reasoning`, `done`, `error`
- `POST /api/conversations/:id/regenerate` — SSE
- `GET|POST /api/projects`, `GET|PATCH|DELETE /api/projects/:id`
- `GET|POST /api/memories`, `PATCH|DELETE /api/memories/:id`
- `POST /api/attachments`, `GET|DELETE /api/attachments/:id`

## Project layout

```
opus-shell/
  index.html, src/            React + TypeScript client (Vite)
    App.tsx                   state, hash routes, SSE streaming
    api.ts, types.ts          typed API client
    components/               Sidebar, Composer, MessageItem, ModelPicker, Markdown, Toaster
    views/                    ChatView, SettingsView, ProjectsView, MemoryView
    styles.css                warm-neutral light/dark design
  server/
    src/index.ts              entry
    src/app.ts                HTTP routes, SSE, static files
    src/providers.ts          Ollama + OpenAI-compatible providers
    src/db.ts                 SQLite store (node:sqlite) and uploads
    test/api.test.ts          18 API tests with a local Ollama-compatible stub
  shots/                      screenshots from the verification run
  packaging/standalone.ts     entry for the single-file executables (data folder, port, browser open)
  packaging/desktop/          Electron desktop app entry (window, menu, local server, preload bridge, remote server setting) and icons
  scripts/build-exe.mjs       builds the Linux and Windows single-file executables
  scripts/build-desktop.mjs   builds the Linux and Windows desktop apps + archives
  ios/project.yml             XcodeGen spec for the iPhone beta app
  ios/OpusShell/              SwiftUI WebView shell (server address setup, settings sheet, OpenRouter sign-in)
  .github/workflows/ios-beta.yml  builds the unsigned beta IPA on a macOS runner
  release/                    built desktop apps, single-file executables and checksums
```

## Scripts

```bash
npm run build        # typecheck client + build dist/
npm run typecheck    # client + server typecheck
npm test             # 18 API tests
npm start            # production server on :3000
npm run build:exe    # build client + Linux and Windows single-file executables
npm run build:desktop # build client + Linux and Windows desktop apps
npm run dev          # Vite dev server on :5173 (proxies /api to :3000)
npm run dev:server   # API server in watch mode
```

## Known limits

- The AI connection is only as good as the selected provider. Ollama must be running for local models; hosted free tiers need your own free key.
- Reasoning effort is forwarded only to providers/models that support it. A provider can ignore it or reject it; rejection is retried once without the parameter.
- Chat memory is explicit (facts you add on the Memory page). There is no automatic fact extraction.
- Images work only with vision-capable models. A text-only model receives the file but cannot see it.
- SQLite is single-process local storage. There is no multi-user login.
- The test suite uses a stub provider for deterministic tests; the verification run also used a real local Ollama with `qwen2.5:0.5b` and `smollm2:135m`.
- The desktop Linux build was run on a virtual display. The Windows desktop build and `Install OpusShell.cmd` were built on Linux and not run on a real Windows machine. The `.deb` was built and inspected on Linux; it was not installed on a real Linux Mint desktop.
- The fallback provider was tested with a local OpenAI-compatible stub (not with a real Groq key over the internet). A saved Groq key is required for the Groq fallback; the fallback does not start if the primary provider fails after it has already sent part of a reply.
- OpenRouter sign-in uses OpenRouter's official OAuth PKCE flow. The real auth URL and exchange endpoint were checked: OpenRouter accepts the URL and redirects to its sign-up page, and it rejected a bogus code with HTTP 400 "Invalid code". A full sign-in with a real OpenRouter account was not completed, so the key-saving step and the callback redirect after login were checked only with a local stub. OpenRouter free limits and the sign-in page can change. There is no unlimited free AI key.
- The desktop app runs its own local server for the app window. You can point it at a remote Opus Shell server that you host, but the app does not include AI by itself and has no built-in login for remote servers.
- Remote server mode was checked with a local server on another port (same computer). It was not tested across the internet or behind HTTPS.
- The iPhone app is a beta: a WebView shell that loads the web client from a server address you enter. The IPA is unsigned and needs a signing tool or a paid Apple Developer account to install. It requires a reachable Opus Shell server. OpenRouter sign-in works in the app the same way as on desktop (OAuth PKCE, key saved on the server), but it was only compiled, not tested on a real iPhone. It was built by the GitHub Actions workflow and not yet run on a real iPhone.
