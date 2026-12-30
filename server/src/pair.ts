// QR pairing for Opus Shell.
//
// The server creates a one-time pairing code (valid for 10 minutes). The CLI
// `opus-shell pair --remote <url>` prints that code as a QR code. The iPhone
// app scans the QR code, sends the code to POST /api/pair/claim, and receives a
// device token. Requests from other computers must then carry the token
// (Authorization: Bearer, X-Opus-Token, or the opus_token cookie).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';

export interface PairStartResult {
  code: string;
  expiresAt: number;
  expiresInSeconds: number;
}

export type PairClaimResult =
  | { ok: true; token: string; device: { id: string; name: string; createdAt: number } }
  | { ok: false; code: string; message: string };

export interface PairManager {
  start(): PairStartResult;
  claim(code: string, deviceName?: string): PairClaimResult;
  verifyToken(token: string | null | undefined): boolean;
  hasDevices(): boolean;
}

interface DeviceRecord {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: number;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_FAILED_CLAIMS = 30;
const FAILED_WINDOW_MS = 10 * 60 * 1000;

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createPairManager(dataDir: string): PairManager {
  const file = path.join(dataDir, 'pair.json');
  fs.mkdirSync(dataDir, { recursive: true });

  let devices: DeviceRecord[] = [];
  try {
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(raw?.devices)) {
        devices = raw.devices.filter(
          (d: unknown): d is DeviceRecord =>
            Boolean(d) && typeof (d as DeviceRecord).id === 'string' && typeof (d as DeviceRecord).tokenHash === 'string',
        );
      }
    }
  } catch {
    devices = [];
  }

  function save(): void {
    fs.writeFileSync(file, JSON.stringify({ devices }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  }

  const pending = new Map<string, number>();
  const failedClaims: number[] = [];

  function prunePending(now: number): void {
    for (const [code, expiresAt] of pending) {
      if (expiresAt <= now) pending.delete(code);
    }
  }

  function newCode(now: number): string {
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      if (!pending.has(code)) return code;
    }
    throw new Error('Could not create a pairing code.');
  }

  // One pending code at a time: a new code replaces the old one.
  function start(): PairStartResult {
    const now = Date.now();
    pending.clear();
    prunePending(now);
    const code = newCode(now);
    const expiresAt = now + CODE_TTL_MS;
    pending.set(code, expiresAt);
    return { code, expiresAt, expiresInSeconds: Math.floor(CODE_TTL_MS / 1000) };
  }

  function claim(rawCode: string, rawName?: string): PairClaimResult {
    const now = Date.now();
    prunePending(now);
    while (failedClaims.length && failedClaims[0] < now - FAILED_WINDOW_MS) failedClaims.shift();
    if (failedClaims.length >= MAX_FAILED_CLAIMS) {
      return { ok: false, code: 'TOO_MANY_ATTEMPTS', message: 'Too many wrong pairing codes. Wait a few minutes, then start pairing again.' };
    }
    const code = String(rawCode || '').trim().toUpperCase();
    const expiresAt = pending.get(code);
    if (!expiresAt || expiresAt <= now) {
      failedClaims.push(now);
      return { ok: false, code: 'INVALID_CODE', message: 'The pairing code is not valid or it has expired. Start pairing again on your computer.' };
    }
    pending.delete(code);
    const token = crypto.randomBytes(32).toString('base64url');
    const name = String(rawName || '').trim().slice(0, 60) || 'iPhone';
    const device: DeviceRecord = {
      id: crypto.randomBytes(8).toString('hex'),
      name,
      tokenHash: hashToken(token),
      createdAt: now,
    };
    devices.push(device);
    save();
    return { ok: true, token, device: { id: device.id, name: device.name, createdAt: device.createdAt } };
  }

  function verifyToken(token: string | null | undefined): boolean {
    if (!token) return false;
    const hash = Buffer.from(hashToken(token));
    for (const device of devices) {
      const known = Buffer.from(device.tokenHash);
      if (known.length === hash.length && crypto.timingSafeEqual(known, hash)) return true;
    }
    return false;
  }

  return {
    start,
    claim,
    verifyToken,
    hasDevices: () => devices.length > 0,
  };
}

function remoteAddress(req: http.IncomingMessage): string {
  let addr = req.socket.remoteAddress || '';
  if (addr.startsWith('::ffff:')) addr = addr.slice(7);
  return addr;
}

export function isLoopbackRequest(req: http.IncomingMessage): boolean {
  const addr = remoteAddress(req);
  return addr === '127.0.0.1' || addr === '::1' || addr.startsWith('127.');
}

export function isPrivateRequest(req: http.IncomingMessage): boolean {
  const addr = remoteAddress(req);
  if (isLoopbackRequest(req)) return true;
  if (addr.startsWith('10.') || addr.startsWith('192.168.')) return true;
  const m = addr.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(addr)) return true; // IPv6 unique local
  return false;
}

export function tokenFromRequest(req: http.IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m) return m[1].trim();
  }
  const header = req.headers['x-opus-token'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const cookie = req.headers.cookie;
  if (typeof cookie === 'string') {
    for (const part of cookie.split(';')) {
      const idx = part.indexOf('=');
      if (idx < 0) continue;
      if (part.slice(0, idx).trim() === 'opus_token') {
        const value = decodeURIComponent(part.slice(idx + 1).trim());
        if (value) return value;
      }
    }
  }
  return null;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function sendError(res: http.ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

function readJsonBody(req: http.IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let failed = false;
    req.on('data', (chunk: Buffer) => {
      if (failed) return;
      total += chunk.length;
      if (total > limit) {
        failed = true;
        reject(new Error('TOO_LARGE'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(new Error('BAD_JSON'));
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error('BAD_JSON'));
      }
    });
    req.on('error', reject);
  });
}

export interface PairingOptions {
  dataDir: string;
  /** Require a device token for non-local requests even before any device pairs. */
  requirePair?: boolean;
  /** Require a device token even on this computer. */
  requirePairAlways?: boolean;
}

export interface Pairing {
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  pair: PairManager;
}

export function withPairing(
  appHandler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  options: PairingOptions,
): Pairing {
  const pair = createPairManager(options.dataDir);

  const handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const method = (req.method || 'GET').toUpperCase();
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      pathname = '/';
    }

    if (pathname === '/api/pair/start' || pathname === '/api/pair/claim') {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '*';
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Opus-Token');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      if (method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (method !== 'POST') {
        sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Use POST for this address.');
        return;
      }
      if (pathname === '/api/pair/start') {
        const allowed = isPrivateRequest(req) || pair.verifyToken(tokenFromRequest(req));
        if (!allowed) {
          sendError(
            res,
            403,
            'PAIR_FORBIDDEN',
            'Pairing can only start on the computer that runs the server, or from a device that is already paired.',
          );
          return;
        }
        sendJson(res, 200, pair.start());
        return;
      }
      readJsonBody(req)
        .then((body) => {
          const code = typeof body.code === 'string' ? body.code : '';
          const name = typeof body.deviceName === 'string' ? body.deviceName : undefined;
          const result = pair.claim(code, name);
          if (!result.ok) {
            sendError(res, 400, result.code, result.message);
            return;
          }
          sendJson(res, 200, { token: result.token, device: result.device });
        })
        .catch((err: unknown) => {
          const bad = err instanceof Error && (err.message === 'BAD_JSON' || err.message === 'TOO_LARGE');
          sendError(res, bad ? 400 : 500, bad ? 'INVALID_JSON' : 'INTERNAL', bad ? 'The request body is not valid JSON.' : 'Unexpected server error.');
        });
      return;
    }

    if (pathname.startsWith('/api/') && pathname !== '/api/health') {
      const mustAuth = options.requirePairAlways === true || (!isLoopbackRequest(req) && (options.requirePair === true || pair.hasDevices()));
      if (mustAuth && !pair.verifyToken(tokenFromRequest(req))) {
        const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '*';
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Opus-Token');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
        sendError(
          res,
          401,
          'PAIR_REQUIRED',
          'This Opus Shell server needs a paired device. Pair again with the QR code, or open the server on the computer that runs it.',
        );
        return;
      }
    }

    appHandler(req, res);
  };

  return { handler, pair };
}
