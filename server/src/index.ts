import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app';
import { withPairing } from './pair';

function findStaticDir(): string | null {
  if (process.env.OPUS_STATIC_DIR) return path.resolve(process.env.OPUS_STATIC_DIR);
  const candidates = [
    path.resolve(import.meta.dirname, '..', '..', 'dist'),
    path.resolve(import.meta.dirname, '..', '..', '..', 'dist'),
    path.resolve(process.cwd(), 'dist'),
    path.resolve(process.cwd(), 'opus-shell', 'dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
  }
  return null;
}

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const dataDir = process.env.OPUS_DATA_DIR
  ? path.resolve(process.env.OPUS_DATA_DIR)
  : path.resolve(import.meta.dirname, '..', 'data');
const staticDir = findStaticDir();

const app = createApp({ dataDir, staticDir });
// Pairing: once a phone is paired, requests from other computers need its token.
// Set OPUS_PAIR_AUTH=1 to require a token for other computers from the start.
const pairAuth = process.env.OPUS_PAIR_AUTH === '1' || process.env.OPUS_PAIR_AUTH === 'true';
const pairing = withPairing(app.handler, { dataDir, requirePair: pairAuth });
const server = http.createServer(pairing.handler);

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[opus-shell] port ${port} is already in use. Stop the other process or set PORT to a free port.`);
  } else {
    console.error('[opus-shell] server error:', err);
  }
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(`[opus-shell] server listening on http://localhost:${port}`);
  console.log(`[opus-shell] data dir: ${dataDir}`);
  console.log(`[opus-shell] static dir: ${staticDir ?? '(none yet - build the client to opus-shell/dist)'}`);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[opus-shell] ${signal} received, closing...`);
  server.close(() => {
    app.close();
    process.exit(0);
  });
  // Force exit if connections hold the server open.
  setTimeout(() => {
    app.close();
    process.exit(0);
  }, 2000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
