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

Each desktop build is a folder with the Electron window, the Opus Shell server and the client. You do not need Node.js, npm or a browser.

- **Linux Mint (.deb)**: double-click the file, or run `sudo apt install ./opus-shell_1.4.1_amd64.deb`. Start **Opus Shell** from the app menu. Remove it with `sudo apt remove opus-shell-desktop`.
- **Linux (tar.gz)**: extract, open the `OpusShell-desktop-linux-x64` folder, then double-click `OpusShell`.
- **Windows**: extract the zip, open `OpusShell-desktop-win32-x64`, then double-click `Install OpusShell.cmd` (or run `OpusShell.exe` directly). Windows may show a SmartScreen warning because the app has no paid code-signing certificate: choose More info, then Run anyway.
- **Just open it.** The app starts its own server on this computer (`http://127.0.0.1:3000/`, or the next free port) and shows it in its own window. Closing the window stops the server. Only one copy runs at a time.
- Open **Settings** (or press `Ctrl+,`) to see the **Server** card: connection state, address, app version and data folder. **Check server** tests the server again.
- **Remote server (desktop app)**: in Settings → Server → **Server address**, pick **Remote server**, type the address of a server you host (for example `https://opus.example.com`, no `/api` at the end), click **Test remote server**, then **Connect and reload**. Pick **This computer** → **Use local server and reload** to go back. If the remote server cannot be reached at startup, the error screen shows **Use local server**.
- **Host a server for remote use**: run with `HOST=0.0.0.0 PORT=3000` and put it behind HTTPS (Caddy, nginx or a Cloudflare Tunnel). For a phone, add QR pairing (below). Requests from other computers need a paired device token; the computer itself (127.0.0.1) needs none.
- App data is stored in `~/.local/share/opus-shell/` on Linux and `%APPDATA%\Opus Shell\` on Windows (`opus.db` and `uploads/`). Set `OPUS_DATA_DIR` to use another folder, `PORT` to pick a port.
- Build the desktop builds with `npm run build:desktop` (needs `npm install` first). Output goes to `opus-shell/release/` with `SHA256SUMS-desktop.txt`.

## QR pairing (phone to computer)

The laptop or computer that runs the desktop app (or the Node server) can pair with the iPhone app by QR code:

1. Start the desktop app on the computer (it now listens on all network interfaces, port 3000 or the next free port), or run the server with `HOST=0.0.0.0 PORT=3000 npm start`.
2. On the computer run:

   ```bash
   opus-shell pair --remote http://192.168.1.20:3000
   ```

   Use the computer's address on your Wi-Fi. If the package is not installed globally, run `node scripts/pair.mjs --remote http://192.168.1.20:3000` or `npm run pair -- --remote http://192.168.1.20:3000` in the `opus-shell` folder. For a server you host, add `--server http://127.0.0.1:3000` (the address this computer uses to reach the server). `OPUS_PAIR_TOKEN` can hold a paired token if you pair from a device.
3. The command prints a QR code (link `opus-shell://pair?server=...&code=...`), a 6-letter code and the expiry. In the iPhone app tap **Scan pairing QR code** (or type the address and tap **Connect with this address**).
4. The phone sends the code to `POST /api/pair/claim` and saves the device token. The code works once and expires after 10 minutes. A new code replaces the old one. Tokens are stored hashed in `<dataDir>/pair.json`. Wrong codes are limited (30 per 10 minutes).
5. The phone then sends the token with each request (`X-Opus-Token` header or `opus_token` cookie). Other computers without a token get HTTP 401.

`POST /api/pair/start` makes a code. It is allowed from the computer itself (loopback), from a private network address, or with a valid token; it is refused from the public internet. `/api/health` stays open.

## iPhone app (beta)

A beta iPhone build is on the [Releases page](https://github.com/rayband966-boop/opus-shell/releases) as `OpusShell-<version>-ios-beta-unsigned.ipa`. The GitHub Actions workflow `.github/workflows/ios-beta.yml` builds the web client, copies it into the app as the `web` folder, and builds the unsigned IPA on a macOS runner from `ios/project.yml` and `ios/OpusShell/`. You can also run the workflow by hand from the Actions tab.

The iPhone app has two modes. Pick one on the first screen (tap the gear button at the top right to change it later):

- **Open Opus Shell on this iPhone (no computer)**: the web client is built into the app and runs on the phone. The Node.js server is not on the iPhone; instead small scripts in the app (`ondevice-1..4.js`) answer the same `/api` routes and talk to AI providers directly. Chats, settings, projects, memories and keys stay in the phone's local storage. In Settings, tap **Sign in with OpenRouter** (the key stays on the phone), or add a free Groq or Gemini key, or use Ollama on your network. Files attached on the phone can be at most 1 MB.
- **Connect to a computer or server**: scan the pairing QR code from `opus-shell pair --remote ...`, or type the server address and tap **Connect with this address** (for example `http://192.168.1.20:3000`).
- **Sign in with OpenRouter (server mode)**: the Safari window, localhost callback and key exchange are the same as on desktop. The key is saved on the paired server, not on the phone. If you cancel, nothing is saved.

The IPA is **unsigned**. Sign it with an Apple ID on a computer:

- **Sideloadly** (Windows or macOS) or **AltStore**: connect the iPhone, add the IPA, and sign in with an Apple ID. A free Apple ID makes the app expire after 7 days and needs a re-sign; a paid Apple Developer account ($99 a year) lasts a year. TestFlight needs a paid account and an App Store Connect upload.
- Or build and sign on a Mac: `brew install xcodegen`, run `xcodegen generate` in `ios/`, open `ios/OpusShell.xcodeproj` in Xcode, choose your team in Signing & Capabilities, then Run or Archive.

Beta limits:

- The iPhone build is made by the GitHub Actions workflow and was not run on a real iPhone. The Swift code (QR scanner, pairing, on-phone loader) is not compiled or tested here.
- On the local network, iOS asks for local network permission the first time the app connects. The camera is used only to scan the pairing QR code.
- The on-phone scripts were tested in a Node harness with a stub OpenAI-compatible server, not in Safari on an iPhone.
- OpenRouter sign-in was tested on desktop endpoints; a full sign-in on a real iPhone was not done here.

## Providers

| Provider | Type | Key |
| --- | --- | --- |
| **Ollama** | Local, runs on your machine | None. Set the URL in Settings (default `http://localhost:11434`). |
| **OpenRouter** | Free models only (filtered to zero price) | Free OpenRouter key from https://openrouter.ai/keys, or **Sign in with OpenRouter** |
| **Groq** | Free tier | Free Groq key from https://console.groq.com/keys |
| **Google Gemini** | Free tier | Free key from https://aistudio.google.com/app/apikey |
| **Custom endpoint** | Any OpenAI-compatible server (LM Studio, vLLM, llama.cpp) | Optional key |

**Default fallback**: `fallbackProvider` is `groq` by default. When the selected provider is unreachable (for example Ollama is not running), the server tries the fallback provider, picks a live model from it, and writes the reply with that provider and model. If the fallback has no key (or does not answer either), the app stays **AI disconnected** and shows both reasons. Set it to **None** or another provider in Settings → AI provider → **Default fallback**. The fallback only starts when the primary provider is down at the start of a request; a failure halfway through a reply is shown as an error.

Keys can also come from environment variables: `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `CUSTOM_API_KEY`, `CUSTOM_BASE_URL`, `OLLAMA_URL`. Keys saved in Settings are stored in the local SQLite database and are never sent back to the browser (only a "set" marker and hint). The app does not ship with any key.

The model picker lists only live models from the active provider. There are no hard-coded or placeholder models.

### Optional: real local AI with Ollama

1. Install Ollama from https://ollama.com/download and start it.
2. Run `ollama pull qwen2.5:0.5b` (or any model you like).
3. Open Settings → AI provider → Ollama → **Test connection**. The model appears in the chat box model picker.

## Features

- **Chat**: streaming replies over SSE, stop, regenerate, retry after error, markdown with copyable code blocks, collapsible reasoning text when a provider sends it.
- **Conversations**: saved in SQLite, auto-titled after the first message, rename, delete, grouped by date in the sidebar.
- **Projects**: group chats, standing instructions injected into every chat in the project, edit and delete.
- **Memory**: saved facts, on/off per item and a global switch; enabled facts are injected into the system prompt.
- **Attachments**: up to 8 files per message, 8 MB each on a server (1 MB on the phone). Text files are included in the prompt, images are forwarded to vision-capable providers, files are served from `/api/attachments/:id`.
- **Settings**: theme, server status card, provider choice, keys, Ollama URL, custom endpoint, reasoning effort (off / low / medium / high), temperature, custom instructions, memory switch.
- **Mobile**: sidebar becomes a drawer, single-column layout, no horizontal overflow at 390 px.

## API overview

All routes are under `/api`.

- `GET /api/health` — status, including live AI connection state
- `POST /api/pair/start`, `POST /api/pair/claim` — QR pairing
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
  server/
    src/index.ts              entry
    src/app.ts                HTTP routes, SSE, static files
    src/pair.ts               QR pairing (codes, device tokens, request guard)
    src/providers.ts          Ollama + OpenAI-compatible providers
    src/db.ts                 SQLite store (node:sqlite) and uploads
    test/api.test.ts          18 API tests with a local Ollama-compatible stub
    test/pair.test.ts         4 pairing tests
  scripts/pair.mjs            `opus-shell pair --remote <url>` QR command
  scripts/lib/qr.mjs          small QR encoder (no dependencies)
  packaging/standalone.ts     entry for the single-file executables
  packaging/desktop/          Electron desktop app entry (window, menu, local server, preload bridge)
  scripts/build-exe.mjs       builds single-file executables
  scripts/build-desktop.mjs   builds desktop apps + archives
  ios/project.yml             XcodeGen spec for the iPhone beta app
  ios/OpusShell/              SwiftUI app: SetupView, PairScanner, WebView, ondevice-1..4.js
  .github/workflows/ios-beta.yml  builds the unsigned beta IPA on a macOS runner
  release/                    built desktop apps, executables and checksums
```

## Scripts

```bash
npm run build         # typecheck client + build dist/
npm run typecheck     # client + server typecheck
npm test              # 22 API tests (18 + 4 pairing)
npm start             # production server on :3000
npm run pair -- --remote http://192.168.1.20:3000   # show pairing QR code
npm run build:exe     # build client + Linux and Windows single-file executables
npm run build:desktop # build client + Linux and Windows desktop apps
npm run dev           # Vite dev server on :5173 (proxies /api to :3000)
npm run dev:server    # API server in watch mode
```

## Known limits

- The AI connection is only as good as the selected provider. Ollama must be running for local models; hosted free tiers need your own free key.
- Reasoning effort is forwarded only to providers/models that support it; rejection is retried once without the parameter.
- Chat memory is explicit (facts you add on the Memory page). There is no automatic fact extraction.
- Images work only with vision-capable models. A text-only model receives the file but cannot see it.
- SQLite is single-process local storage. There is no multi-user login; the pairing token guards network access.
- The desktop Linux build was run on a virtual display. The Windows desktop build and `Install OpusShell.cmd` were built on Linux and not run on a real Windows machine. The `.deb` was built and inspected on Linux; it was not installed on a real Linux Mint desktop.
- Remote server mode was checked with a local server on another port (same computer). It was not tested across the internet or behind HTTPS.
- OpenRouter sign-in uses OpenRouter's official OAuth PKCE flow. The real auth URL and exchange endpoint were checked; a full sign-in with a real OpenRouter account was not completed.
- The iPhone app is a beta with two modes: on-phone mode (bundled web client, data in phone local storage) and server mode (QR pairing or server address). The Swift code, the QR scanner and the pairing flow were not compiled or run here; the IPA is built by the GitHub Actions workflow and must be installed and tested on a real iPhone. The on-phone scripts were tested in a Node harness with a stub OpenAI-compatible server, not in Safari on an iPhone.
