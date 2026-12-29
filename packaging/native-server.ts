// Server entry for the native Opus Shell desktop app.
// The native window starts this file (bundled as "opus-server" next to the app)
// and opens the URL printed on the OPUS_SERVER_URL line. No browser is needed.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/src/app';
import { withPairing } from '../server/src/pair';
import { EMBEDDED_ASSETS } from './.build/embedded-assets';

const APP_NAME = 'Opus Shell';
// Tell the server it runs inside the desktop app (shown in Settings).
process.env.OPUS_DESKTOP = '1';
const HOST = process.env.OPUS_DESKTOP_HOST || '0.0.0.0';

function defaultDataDir(): string {
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), APP_NAME);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_NAME);
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opus-shell');
}

const dataDir = process.env.OPUS_DATA_DIR ? path.resolve(process.env.OPUS_DATA_DIR) : defaultDataDir();

const staticAssets: Record<string, { body: Buffer; mime: string }> = {};
for (const [key, value] of Object.entries(EMBEDDED_ASSETS)) {
  staticAssets[key] = { body: Buffer.from(value.b64, 'base64'), mime: value.mime };
}

const app = createApp({ dataDir, staticAssets });
// Listen on all network interfaces so a phone on the same network can pair with
// a QR code. Other computers need a paired device token; 127.0.0.1 is always allowed.
const pairing = withPairing(app.handler, { dataDir, requirePair: true });
const server = http.createServer(pairing.handler);

function listen(port: number): Promise<'ok' | 'in-use'> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      if (err.code === 'EADDRINUSE') resolve('in-use');
      else reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve('ok');
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

async function isExistingOpusShell(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) return false;
    const body = (await res.json()) as { name?: string; apiVersion?: number };
    return body.name === APP_NAME && body.apiVersion === 1;
  } catch {
    return false;
  }
}

function finish(code: number): void {
  try {
    app.close();
  } catch {
    // already closed
  }
  process.exit(code);
}

async function main(): Promise<void> {
  const explicitPort = process.env.OPUS_PORT ? Number(process.env.OPUS_PORT) : null;
  const candidates: number[] = [];
  if (explicitPort !== null) {
    if (!Number.isInteger(explicitPort) || explicitPort < 1 || explicitPort > 65535) {
      console.error(`[opus-shell] OPUS_PORT must be a number from 1 to 65535. Got: ${process.env.OPUS_PORT}`);
      finish(1);
      return;
    }
    candidates.push(explicitPort);
  } else {
    for (let p = 3000; p < 3020; p++) candidates.push(p);
  }

  let chosen: number | null = null;
  for (const port of candidates) {
    const result = await listen(port);
    if (result === 'ok') {
      chosen = port;
      break;
    }
    // Port is busy. If another Opus Shell answers there, use it (single shared data folder).
    if (await isExistingOpusShell(port)) {
      const url = `http://127.0.0.1:${port}/`;
      console.log(`OPUS_SERVER_URL=${url}`);
      console.log(`[opus-shell] already running at ${url}`);
      finish(0);
      return;
    }
  }

  if (chosen === null) {
    console.error(`[opus-shell] no free port found (${candidates[0]}-${candidates[candidates.length - 1]}).`);
    finish(1);
    return;
  }

  const url = `http://127.0.0.1:${chosen}/`;
  console.log(`OPUS_SERVER_URL=${url}`);
  console.log(`[opus-shell] desktop server running at ${url}`);
  console.log(`[opus-shell] data dir: ${dataDir}`);
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const info of addresses ?? []) {
      if (info.family === 'IPv4' && !info.internal) {
        console.log(`[opus-shell] pair a phone: opus-shell pair --remote http://${info.address}:${chosen}`);
      }
    }
  }
}

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[opus-shell] ${signal} received, closing...`);
  server.close(() => finish(0));
  setTimeout(() => finish(0), 2000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((err) => {
  console.error('[opus-shell] failed to start:', err);
  finish(1);
});
