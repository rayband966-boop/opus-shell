import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, type App } from '../src/app';
import { withPairing, createPairManager } from '../src/pair';

let app: App;
let server: http.Server;
let base: string;
let dataDir: string;
let wrapped: ReturnType<typeof withPairing>;

async function api(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + route, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json', ...headers } : headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opus-shell-pair-'));
  app = createApp({ dataDir, staticDir: null });
  wrapped = withPairing(app.handler, { dataDir, requirePair: true });
  server = http.createServer(wrapped.handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
  app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('pair start makes a one-time code and claim returns a device token', async () => {
  const start = await api('POST', '/api/pair/start', {});
  assert.equal(start.status, 200);
  assert.match(start.json.code, /^[A-Z2-9]{6}$/);
  assert.equal(start.json.expiresInSeconds, 600);

  const wrong = await api('POST', '/api/pair/claim', { code: 'ZZZZZZ', deviceName: 'Test iPhone' });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.json.error.code, 'INVALID_CODE');

  const claim = await api('POST', '/api/pair/claim', { code: start.json.code.toLowerCase(), deviceName: 'Test iPhone' });
  assert.equal(claim.status, 200);
  assert.equal(typeof claim.json.token, 'string');
  assert.ok(claim.json.token.length >= 32);
  assert.equal(claim.json.device.name, 'Test iPhone');
  assert.ok(claim.json.device.id);

  // The code works only once.
  const again = await api('POST', '/api/pair/claim', { code: start.json.code });
  assert.equal(again.status, 400);
  assert.equal(again.json.error.code, 'INVALID_CODE');

  // A new code replaces the old one.
  const first = await api('POST', '/api/pair/start', {});
  const second = await api('POST', '/api/pair/start', {});
  assert.notEqual(first.json.code, second.json.code);
  const oldCode = await api('POST', '/api/pair/claim', { code: first.json.code });
  assert.equal(oldCode.status, 400);
  const newCode = await api('POST', '/api/pair/claim', { code: second.json.code });
  assert.equal(newCode.status, 200);
});

test('the token is saved and survives a server restart', () => {
  const again = createPairManager(dataDir);
  assert.equal(again.hasDevices(), true);
  // A fresh manager loads the same device list from disk.
  const tokens = JSON.parse(fs.readFileSync(path.join(dataDir, 'pair.json'), 'utf8')).devices;
  assert.ok(tokens.length >= 2);
  assert.equal(tokens.every((d: any) => typeof d.tokenHash === 'string' && d.tokenHash.length === 64), true);
  assert.equal(JSON.stringify(tokens).includes('"token"'), false, 'raw tokens are never stored');
});

// Calls the wrapped handler directly with a fake request from another computer.
function callAs(address: string, method: string, url: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const req = { method, url, headers, socket: { remoteAddress: address } } as unknown as http.IncomingMessage;
    const chunks: string[] = [];
    let statusCode = 200;
    const res = {
      headersSent: false,
      setHeader() {},
      writeHead(status: number) {
        statusCode = status;
        return this;
      },
      end(data?: string) {
        if (data) chunks.push(data);
        resolve({ status: statusCode, body: chunks.join('') ? JSON.parse(chunks.join('')) : null });
      },
    } as unknown as http.ServerResponse;
    wrapped.handler(req, res);
  });
}

test('other computers need a token, this computer does not', async () => {
  // A request from a LAN address without a token is refused.
  const noToken = await callAs('192.168.1.50', 'GET', '/api/settings');
  assert.equal(noToken.status, 401);
  assert.equal(noToken.body.error.code, 'PAIR_REQUIRED');

  // Health stays open so the app can check that the server answers.
  const health = await callAs('192.168.1.50', 'GET', '/api/health');
  assert.equal(health.status, 200);

  // Pairing start is allowed from a private network address, refused from the internet.
  const lanStart = await callAs('192.168.1.50', 'POST', '/api/pair/start');
  assert.equal(lanStart.status, 200);
  const wanStart = await callAs('8.8.8.8', 'POST', '/api/pair/start');
  assert.equal(wanStart.status, 403);
  assert.equal(wanStart.body.error.code, 'PAIR_FORBIDDEN');

  // Loopback is always allowed.
  const local = await callAs('127.0.0.1', 'GET', '/api/settings');
  assert.equal(local.status, 200);

  // A paired token works as header or cookie.
  const start = await api('POST', '/api/pair/start', {});
  const claim = await api('POST', '/api/pair/claim', { code: start.json.code, deviceName: 'Phone' });
  const token = claim.json.token as string;
  const withBearer = await callAs('192.168.1.50', 'GET', '/api/settings', { authorization: `Bearer ${token}` });
  assert.equal(withBearer.status, 200);
  const withHeader = await callAs('192.168.1.50', 'GET', '/api/settings', { 'x-opus-token': token });
  assert.equal(withHeader.status, 200);
  const withCookie = await callAs('192.168.1.50', 'GET', '/api/settings', { cookie: `other=1; opus_token=${token}` });
  assert.equal(withCookie.status, 200);
  const withBad = await callAs('192.168.1.50', 'GET', '/api/settings', { authorization: 'Bearer nope' });
  assert.equal(withBad.status, 401);
});

test('claim refuses bad JSON and wrong method', async () => {
  const res = await fetch(`${base}/api/pair/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(res.status, 400);
  const wrongMethod = await fetch(`${base}/api/pair/start`, { method: 'GET' });
  assert.equal(wrongMethod.status, 405);
});
