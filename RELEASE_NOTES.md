# Opus Shell 1.5.0

## Native desktop app (no Chrome, no Electron)

- The desktop app is now a small native window that uses the webview that comes with your system: WebKitGTK on Linux and WebView2 on Windows. Chrome, Chromium and Electron are no longer bundled.
- The window starts the bundled `opus-server` executable and stops it when the window closes. You do not need Node.js, npm or a browser.
- Files: `opus-shell_1.5.0_amd64.deb` and `OpusShell-desktop-linux-x64.tar.gz` for Linux, `OpusShell-desktop-win32-x64.zip` for Windows, plus `SHA256SUMS-native.txt`.
- Start menu entries: the Linux .deb adds **Opus Shell** to the application menu, and `install.sh` adds it for the current user. The Windows `Install OpusShell.cmd` adds **Opus Shell** shortcuts to the Desktop and the Start Menu.

## True-black dark theme

- The dark theme now uses a pure black background with black panels, grey borders and an orange accent.

## PC access (use your PC like OpenCode)

- New Settings card **PC access (like OpenCode)**: turn on **Let the AI use this PC** and set a workspace folder.
- The AI gets four tools: `list_files`, `read_file`, `write_file` and `run_command`. Paths outside the workspace are refused, commands have a timeout, and every step appears in the chat in a **PC steps** card with its output.
- Works with OpenRouter, Groq, Google Gemini, custom OpenAI-compatible endpoints and Ollama (the model must support tool calls).
- PC access is off by default. It now has an access mode: **Off**, **Ask for approval** (the AI asks before every single action, even listing a folder or reading a file) and **Full access** (no asking). It works the same for every provider and model.

## Token usage

- Every reply shows tokens in, out and total. The chat header shows the chat total. **Settings → Token usage** shows totals for the whole server (`GET /api/usage`).
- Real counts come from OpenRouter, Groq, Gemini and Ollama. Other providers get an estimate, marked with `~`.

## Phone UI

- The iPhone app opens straight into the on-phone experience (no setup screen, no QR pairing). The removed `opus-shell pair --remote` flow did not work.
- Phone layout follows the calm look: dark black screen, drawer with Chats, Projects and Memory, orange mark and serif greeting on an empty chat, and a rounded composer pill at the bottom. No upgrade pill.
- PC actions in **Ask for approval** mode show an Approve / Deny card in the chat.

## Other

- Version 1.5.0. 22 API tests pass. The bundled desktop server was built and checked on Linux; the native window is compiled by GitHub Actions and must be checked on a real desktop.
