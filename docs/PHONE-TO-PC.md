# Phone to PC: remote server tutorial

This guide shows how to set up Opus Shell on a PC, connect the iPhone app to it,
and let the AI use the PC (files and commands) from your phone, like OpenCode.

The PC runs two parts inside the desktop app: the Opus Shell server and the app
window. Your phone talks to that server. Chats, settings, API keys, memories and
files stay on the PC.

## What you need

- A PC with Windows 10/11 or Linux (Linux Mint 22 / Ubuntu 24.04 or newer), on the same Wi-Fi as the phone for the first setup.
- The Opus Shell desktop app from the Releases page.
- The iPhone app (beta IPA) installed on the phone.
- An AI provider that works on the PC: Ollama (local and free), or a free API key for OpenRouter, Groq or Google Gemini. Add it in **Settings → AI provider** and tap **Test connection**.

## Part 1: Start the server on the PC

1. Open the Opus Shell desktop app on the PC. Keep it open while you use the phone. The server stops when the app closes.
2. The app listens on your local network, port `3000` or the next free port. It has its own window and does not need a browser.
3. In the app open **Settings → Server** and check that the connection dot is green. This shows the running address and the data folder.
4. If the phone cannot reach the PC, allow the port in the PC firewall:
   - Windows: allow `OpusShell.exe` on private networks when Windows Firewall asks, or add an inbound rule for TCP port 3000.
   - Linux (ufw): `sudo ufw allow 3000/tcp`.

> If you start the server from the source code instead, run `HOST=0.0.0.0 PORT=3000 npm start` in the `opus-shell` folder. Then the address is `http://PC-ADDRESS:3000`.

## Part 2: Find the PC address

The phone needs the PC address on your Wi-Fi.

- Windows: open Command Prompt and run `ipconfig`. Look for **IPv4 Address** under your Wi-Fi adapter, for example `192.168.1.20`.
- Linux: run `hostname -I` or `ip addr`. Look for `192.168.x.x` or `10.x.x.x`.

The desktop app also prints the exact pairing command in its log for each address.

## Part 3: Pair the phone with a QR code

1. On the PC, open a terminal in the Opus Shell folder (or install the command once with `npm link`). Run:

   ```bash
   opus-shell pair --remote http://192.168.1.20:3000
   ```

   Replace `192.168.1.20` with your PC address. If the command is not available, run `node scripts/pair.mjs --remote http://192.168.1.20:3000` or `npm run pair -- --remote http://192.168.1.20:3000` in the source folder.

   The command asks the server on `127.0.0.1:3000` for a one-time code. If your server uses another port, add `--server http://127.0.0.1:PORT`.

2. The command shows a QR code, a 6-letter code and the time it expires (10 minutes).
3. Open the iPhone app. On the first screen choose **Connect to a computer or server**, then tap **Scan pairing QR code**. Allow camera access. You can also type the address and the 6-letter code.
4. The phone sends the code to the server and saves a device token. The code works once. A new code replaces the old one.
5. The phone now shows the chats, settings and providers from the PC. Requests from other computers need the device token. Without a token the server answers HTTP 401.

## Part 4: Let the AI use the PC (files and commands)

This is the OpenCode-like part: the AI can read and write files and run commands on the PC, also when you ask from the phone.

1. On the PC open **Settings → PC access (like OpenCode)**.
2. Turn on **Let the AI use this PC**.
3. Type the **Workspace folder**: the full path on the PC that the AI may use.
   - Windows example: `C:\Users\you\projects\my-app`
   - Linux example: `/home/you/projects/my-app`
4. Click **Save changes**.
5. From the phone (or the PC) ask: "List the files in this project and explain what it does." or "Fix the bug in server.js and run the tests."

What happens:

- The server sends the AI four tools: `list_files`, `read_file`, `write_file` and `run_command`.
- The AI can only use paths inside the workspace folder. Other paths are refused.
- Commands run on the PC with your user rights, in the workspace folder (or a folder inside it). The timeout is 30 seconds by default and 120 seconds at the longest.
- Each tool call is shown in the chat as a **PC steps** card with its output. Open a step to see what was read, written or printed.
- The AI stops after 8 tool steps in one reply.

> PC tools work with OpenRouter, Groq, Google Gemini, custom OpenAI-compatible endpoints and Ollama. Not every model can call tools. If the model ignores the tools, pick another model.

Security: a paired phone can start commands on the PC. Only pair devices you trust. Use a workspace folder that holds only the files the AI should touch. Do not run the server as an administrator or root.

## Part 5: Use it over the internet (optional)

The steps above work on the same Wi-Fi. To connect from anywhere, put the server behind HTTPS:

1. Install a tunnel. The easiest free option is Cloudflare Tunnel:

   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```

   Cloudflare prints a public address like `https://your-name.trycloudflare.com`. Keep the tunnel running. Caddy or nginx with a real certificate also works.
2. Make a pairing code for the public address. On the PC run:

   ```bash
   opus-shell pair --remote https://your-name.trycloudflare.com --server http://127.0.0.1:3000
   ```

3. In the iPhone app scan the QR code, or type the HTTPS address and the 6-letter code.
4. Keep the PC on and the desktop app open. The tunnel stops when you close it.

Notes:

- The pairing start endpoint (`POST /api/pair/start`) stays closed to the public internet. It answers the local computer, a private network address, or a request with a valid device token.
- The server itself speaks HTTP. Use HTTPS in front of it when you open it to the internet, so the token and chats are not sent in clear text.
- Requests from a phone that already has a token keep working while the server runs. The token is stored hashed in `pair.json` in the data folder.

## Part 6: Use the PC app directly

The desktop app on the PC is a normal chat app. Turn on PC access as in Part 4 and the AI can work on the PC from the PC window too. You do not need the phone for that.

## Troubleshooting

- **The phone cannot connect**: check that the PC and phone are on the same Wi-Fi, that the desktop app is open, and that the firewall allows port 3000. Try opening `http://PC-ADDRESS:3000/api/health` in the phone browser. It should show `"ok": true`.
- **The QR code expired**: run `opus-shell pair --remote ...` again. A new code is made.
- **The pairing command says it cannot reach the server**: the desktop app uses port 3000 or the next free port. Check the Server card in Settings for the real address, or pass `--server http://127.0.0.1:PORT`.
- **AI disconnected**: connect a provider on the PC in Settings and tap **Test connection**. The phone uses the provider and keys saved on the PC.
- **PC tools do nothing**: set a workspace folder, save, and check that the chosen model supports tool calls. Watch the **PC steps** card in the chat.
- **Tokens**: each reply shows tokens in, out and total. The PC **Settings → Token usage** card shows the sum for all replies. If a provider does not report tokens, the count is an estimate and starts with `~`.
