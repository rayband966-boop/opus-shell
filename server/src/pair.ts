import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface PairingConfig {
  dataDir: string;
  /** Require a device token for every non-localhost request. */
  requirePair?: boolean;
}

interface Device { id: string; name: string; token: string; createdAt: number; }

function devicesPath(dataDir: string): string {
  return path.join(dataDir, 'devices.json');
}

function readDevices(dataDir: string): Device[] {
  try {
    const raw = fs.readFileSync(devicesPath(dataDir), 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeDevices(dataDir: string, devices: Device[]): void {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(devicesPath(dataDir), JSON.stringify(devices, null, 2));
}

export function isLocalRequest(req: IncomingMessage): boolean {
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

export function getDeviceToken(req: IncomingMessage): string | null {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim() || null;
  const header = req.headers['x-opus-device-token'];
  if (typeof header === 'string') return header.trim() || null;
  return null;
}

export function withPairing(handler: (req: IncomingMessage, res: ServerResponse) => void, config: PairingConfig) {
  const dataDir = config.dataDir;
  const requirePair = config.requirePair === true;

  function authorize(req: IncomingMessage): boolean {
    if (!requirePair) return true;
    if (isLocalRequest(req)) return true;
    const token = getDeviceToken(req);
    if (!token) return false;
    const devices = readDevices(dataDir);
    return devices.some((d) => d.token === token);
  }

  function createPairCode(): { code: string; expiresAt: number } {
    const code = crypto.randomBytes(4).toString('hex').toUpperCase();
    const expiresAt = Date.now() + 5 * 60 * 1000;
    const codesPath = path.join(dataDir, 'pair-codes.json');
    let codes: { code: string; expiresAt: number }[] = [];
    try {
      const raw = fs.readFileSync(codesPath, 'utf8');
      codes = JSON.parse(raw);
      if (!Array.isArray(codes)) codes = [];
    } catch {
      codes = [];
    }
    codes = codes.filter((c) => c.expiresAt > Date.now());
    codes.push({ code, expiresAt });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(codesPath, JSON.stringify(codes));
    return { code, expiresAt };
  }

  function redeemPairCode(code: string, deviceName: string): { ok: boolean; token?: string; error?: string } {
    const codesPath = path.join(dataDir, 'pair-codes.json');
    let codes: { code: string; expiresAt: number }[] = [];
    try {
      const raw = fs.readFileSync(codesPath, 'utf8');
      codes = JSON.parse(raw);
      if (!Array.isArray(codes)) codes = [];
    } catch {
      codes = [];
    }
    const now = Date.now();
    const idx = codes.findIndex((c) => c.code === code.toUpperCase() && c.expiresAt > now);
    if (idx < 0) return { ok: false, error: 'invalid or expired code' };
    codes.splice(idx, 1);
    fs.writeFileSync(codesPath, JSON.stringify(codes));
    const token = crypto.randomBytes(32).toString('hex');
    const device: Device = { id: crypto.randomUUID(), name: deviceName || 'phone', token, createdAt: now };
    const devices = readDevices(dataDir);
    devices.push(device);
    writeDevices(dataDir, devices);
    return { ok: true, token };
  }

  function listDevices(): Device[] {
    return readDevices(dataDir);
  }

  function revokeDevice(id: string): boolean {
    const devices = readDevices(dataDir);
    const next = devices.filter((d) => d.id !== id);
    if (next.length === devices.length) return false;
    writeDevices(dataDir, next);
    return true;
  }

  const wrapped = (req: IncomingMessage, res: ServerResponse): void => {
    const url = req.url || '/';
    const pathname = url.split('?')[0];

    // Pairing endpoints are always reachable (localhost only for create).
    if (pathname === '/api/pair/code' && req.method === 'POST') {
      if (!isLocalRequest(req)) {
        res.statusCode = 403;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Pairing code can only be created on the PC.' } }));
        return;
      }
      const { code, expiresAt } = createPairCode();
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ code, expiresAt }));
      return;
    }
    if (pathname === '/api/pair/redeem' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body || '{}');
          const result = redeemPairCode(String(parsed.code || ''), String(parsed.deviceName || 'phone'));
          res.statusCode = result.ok ? 200 : 400;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(result));
        } catch {
          res.statusCode = 400;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'invalid request' }));
        }
      });
      return;
    }
    if (pathname === '/api/pair/devices' && req.method === 'GET') {
      if (!isLocalRequest(req)) {
        res.statusCode = 403;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Device list is PC-only.' } }));
        return;
      }
      const devices = listDevices().map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt }));
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ devices }));
      return;
    }
    if (pathname.startsWith('/api/pair/devices/') && req.method === 'DELETE') {
      if (!isLocalRequest(req)) {
        res.statusCode = 403;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Revoking devices is PC-only.' } }));
        return;
      }
      const id = pathname.slice('/api/pair/devices/'.length);
      const ok = revokeDevice(id);
      res.statusCode = ok ? 200 : 404;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok }));
      return;
    }

    if (!authorize(req)) {
      res.statusCode = 401;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: { code: 'UNPAIRED', message: 'This device is not paired with this PC.' } }));
      return;
    }
    handler(req, res);
  };

  return { handler: wrapped };
}
