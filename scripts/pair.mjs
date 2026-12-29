#!/usr/bin/env node
// Shows a QR code that pairs the Opus Shell iPhone app with this server.
//
// Usage:
//   opus-shell pair --remote http://192.168.1.20:3000
//   opus-shell pair --remote https://opus.example.com --server http://127.0.0.1:3000
//
// --remote  The server address that the iPhone will use.
// --server  The address this computer uses to talk to the server (to ask for a
//           pairing code). Default: the remote address. If pairing is refused,
//           use the server's local address, for example http://127.0.0.1:3000.
import { encodeQr } from './lib/qr.mjs';

function usage() {
  console.log('Usage: opus-shell pair --remote <server-url-for-the-phone> [--server <server-url-for-this-computer>]');
  console.log('Example: opus-shell pair --remote http://192.168.1.20:3000');
}

function parseArgs(argv) {
  const out = { remote: '', server: '' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (arg === '--remote' || arg === '-r') {
      out.remote = argv[++i] || '';
      continue;
    }
    if (arg === '--server' || arg === '-s') {
      out.server = argv[++i] || '';
      continue;
    }
    if (arg.startsWith('--remote=')) {
      out.remote = arg.slice('--remote='.length);
      continue;
    }
    if (arg.startsWith('--server=')) {
      out.server = arg.slice('--server='.length);
      continue;
    }
    console.error(`Unknown option: ${arg}`);
    usage();
    process.exit(1);
  }
  return out;
}

function cleanUrl(raw, label) {
  let value = String(raw || '').trim();
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) value = 'http://' + value;
  let url;
  try {
    url = new URL(value);
  } catch {
    console.error(`The ${label} address is not valid: ${raw}`);
    process.exit(1);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    console.error(`The ${label} address must start with http:// or https://`);
    process.exit(1);
  }
  return url.origin;
}

function defaultServerUrl(remoteUrl) {
  const url = new URL(remoteUrl);
  const host = url.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (isLocal) return url.origin;
  // Try the same machine: same port on 127.0.0.1. This works when the server
  // runs on this computer (desktop app or local server).
  return `http://127.0.0.1:${url.port || (url.protocol === 'https:' ? 443 : 80)}`;
}

// Draw the QR code with two rows per text line (upper half block / lower half).
function renderQr(text) {
  let qr;
  try {
    qr = encodeQr(text);
  } catch (err) {
    return null;
  }
  const { size, modules } = qr;
  const quiet = 2;
  const lines = [];
  const dark = (r, c) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return false;
    return modules[r][c];
  };
  const width = size + quiet * 2;
  // Light background: use the full block for two rows. Terminals are often
  // dark, so draw light modules as "█" instead? No: standard QR is dark on light.
  // Here light = space (terminal background), dark = "█". If the terminal has a
  // dark background, the code is inverted; most phones read inverted codes too.
  // To be safe, draw the quiet zone and light modules as "█" in a light color?
  // Keep it simple and standard: dark modules as "█", everything else as space.
  const render = (invert) => {
    const out = [];
    for (let r = -quiet; r < size + quiet; r += 2) {
      let line = '';
      for (let c = -quiet; c < size + quiet; c++) {
        const top = dark(r, c);
        const bottom = dark(r + 1, c);
        const t = invert ? !top : top;
        const b = invert ? !bottom : bottom;
        line += t && b ? '█' : t ? '▀' : b ? '▄' : ' ';
      }
      out.push(line);
    }
    return out;
  };
  void width;
  for (const line of render(false)) lines.push(line);
  return lines.join('\n');
}

async function requestStart(serverUrl, remoteUrl, token) {
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${serverUrl}/api/pair/start`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ client: remoteUrl }),
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { status: res.status, data, text };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const remote = cleanUrl(args.remote || 'http://localhost:3000', 'remote');
  if (!args.remote) {
    console.log('No --remote address given. Using localhost:3000.');
  }
  const server = cleanUrl(args.server || defaultServerUrl(remote), 'server');
  const adminToken = (process.env.OPUS_PAIR_TOKEN || '').trim();

  let result;
  try {
    result = await requestStart(server, remote, adminToken);
  } catch (err) {
    console.error(`Cannot reach the Opus Shell server at ${server}.`);
    console.error('Start the desktop app or the server first, then run this command again.');
    process.exit(1);
  }
  if (result.status !== 200 || !result.data?.code) {
    const message = result.data?.error?.message || result.text || `HTTP ${result.status}`;
    console.error(`Pairing could not start: ${message}`);
    if (result.status === 403 && !args.server && server !== remote) {
      console.error('');
      console.error('Try the server address on this computer, for example:');
      console.error(`  opus-shell pair --remote ${remote} --server ${server}`);
    }
    process.exit(1);
  }

  const code = String(result.data.code);
  const pairUrl = `opus-shell://pair?server=${encodeURIComponent(remote)}&code=${encodeURIComponent(code)}`;
  console.log('');
  console.log('Scan this QR code with the Opus Shell iPhone app (open Setup, then "Scan QR code"):');
  console.log('');
  const art = renderQr(pairUrl);
  if (art) console.log(art);
  console.log('');
  console.log(`Pairing code: ${code}`);
  console.log(`Server:       ${remote}`);
  console.log(`Pairing link: ${pairUrl}`);
  const minutes = Math.max(1, Math.round((result.data.expiresInSeconds || 600) / 60));
  console.log(`The code works once and expires in ${minutes} minutes.`);
}

main().catch((err) => {
  console.error('Pairing failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
