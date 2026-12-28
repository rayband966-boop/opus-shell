// Desktop entry point for the Opus Shell executables.
// The client files are embedded at build time, so the executable runs alone.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createApp } from '../server/src/app';
import { EMBEDDED_ASSETS } from './.build/embedded-assets';

const APP_NAME = 'Opus Shell';
const HOST = process.env.HOST || '127.0.0.1';
const NO_OPEN = process.argv.includes('--no-open') || process.env.OPUS_NO_OPEN === '1';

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
const server = http.createServer(app.handler);

function openBrowser(url: string): void {
  if (NO_OPEN) return;
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    }
  } catch {
    // Opening the browser is a convenience. The URL is printed below.
  }
}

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
  const explicitPort = process.env.PORT ? Number(process.env.PORT) : null;
  const candidates: number[] = [];
  if (explicitPort !== null) {
    if (!Number.isInteger(explicitPort) || explicitPort < 1 || explicitPort > 65535) {
      console.error(`[opus-shell] PORT must be a number from 1 to 65535. Got: ${process.env.PORT}`);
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
    // Port is busy. If it is another Opus Shell, open that one instead.
    if (await isExistingOpusShell(port)) {
      const url = `http://127.0.0.1:${port}/`;
      console.log(`[opus-shell] already running at ${url}`);
      console.log(`[opus-shell] data dir: ${dataDir}`);
      openBrowser(url);
      finish(0);
      return;
    }
  }

  if (chosen === null) {
    console.error(`[opus-shell] no free port found (${candidates[0]}-${candidates[candidates.length - 1]}).`);
    console.error('[opus-shell] close the app that uses the port, or set PORT to a free port.');
    finish(1);
    return;
  }

  // If HOST is a wildcard, open the loopback address in the browser.
  const browserHost = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST;
  const url = `http://${browserHost}:${chosen}/`;
  console.log('');
  console.log(`  ${APP_NAME} is running:  ${url}`);
  console.log(`  Data folder: ${dataDir}`);
  console.log('  Keep this window open. Press Ctrl+C to stop.');
  console.log('');
  setTimeout(() => openBrowser(url), 250);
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
