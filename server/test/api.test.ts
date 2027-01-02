import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, type App } from '../src/app';

type SseEvent = { event: string; data: any };

interface StubState {
  requests: any[];
  thinkReject: boolean;
  nextError: number | null;
  chunks: string[];
  repeatChunks: number;
  chunkDelayMs: number;
  toolCall: { name: string; arguments: string } | null;
}

interface Stub {
  url: string;
  state: StubState;
  reset: () => void;
  close: () => Promise<void>;
}

async function startStub(): Promise<Stub> {
  const state: StubState = {
    requests: [],
    thinkReject: false,
    nextError: null,
    chunks: ['Hello', ' from', ' the', ' stub.'],
    repeatChunks: 1,
    chunkDelayMs: 4,
    toolCall: null,
  };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/tags') {
      const body = JSON.stringify({
        models: [{ name: 'stub-model:latest', model: 'stub-model:latest', details: { parameter_size: '1B', family: 'stub' } }],
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
      return;
    }
    if (req.method === 'POST' && req.url === '/api/chat') {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
      req.on('end', () => {
        let parsed: any;
        try {
          parsed = JSON.parse(raw);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'bad json' }));
          return;
        }
        state.requests.push(parsed);
        if (state.thinkReject && parsed.think) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `"${parsed.model}" does not support thinking` }));
          return;
        }
        if (state.nextError !== null) {
          const code = state.nextError;
          state.nextError = null;
          res.writeHead(code, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `stub failure ${code}` } }));
          return;
        }
        if (Array.isArray(parsed.tools) && state.toolCall) {
          const call = state.toolCall;
          state.toolCall = null;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{ function: { name: call.name, arguments: call.arguments } }],
              },
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        let closed = false;
        res.on('close', () => (closed = true));
        const lines: any[] = [];
        if (parsed.think) {
          lines.push({ message: { role: 'assistant', content: '', thinking: 'Considering the request. ' }, done: false });
        }
        for (let i = 0; i < state.repeatChunks; i++) {
          for (const chunk of state.chunks) {
            lines.push({ message: { role: 'assistant', content: chunk }, done: false });
          }
        }
        lines.push({ message: { role: 'assistant', content: '' }, done: true });
        let index = 0;
        const tick = (): void => {
          if (closed || res.destroyed) return;
          if (index >= lines.length) {
            if (!res.writableEnded) res.end();
            return;
          }
          res.write(JSON.stringify(lines[index++]) + '\n');
          setTimeout(tick, state.chunkDelayMs);
        };
        tick();
      });
      return;
    }
    // OpenAI-compatible endpoints, used to test the fallback provider.
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fallback-model' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
      req.on('end', () => {
        let parsed: any = {};
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = {};
        }
        state.requests.push(parsed);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Fallback ' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'reply.' } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${address.port}`,
    state,
    reset: () => {
      state.requests = [];
      state.thinkReject = false;
      state.nextError = null;
      state.chunks = ['Hello', ' from', ' the', ' stub.'];
      state.repeatChunks = 1;
      state.chunkDelayMs = 4;
      state.toolCall = null;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function readSse(res: Response): Promise<SseEvent[]> {
  assert.ok(res.body, 'response has a body');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: SseEvent[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      let event = 'message';
      const dataLines: string[] = [];
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length) events.push({ event, data: JSON.parse(dataLines.join('\n')) });
    }
  }
  return events;
}

let stub: Stub;
let app: App;
let server: http.Server;
let base: string;
let dataDir: string;

async function api(method: string, route: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(base + route, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, json, text };
}

async function sendMessage(conversationId: string, body: Record<string, unknown>): Promise<{ status: number; events: SseEvent[]; json: any }> {
  const res = await fetch(`${base}/api/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.headers.get('content-type')?.includes('text/event-stream')) {
    const text = await res.text();
    return { status: res.status, events: [], json: text ? JSON.parse(text) : null };
  }
  const events = await readSse(res);
  return { status: res.status, events, json: null };
}

async function regenerate(conversationId: string): Promise<{ status: number; events: SseEvent[]; json: any }> {
  const res = await fetch(`${base}/api/conversations/${conversationId}/regenerate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!res.headers.get('content-type')?.includes('text/event-stream')) {
    const text = await res.text();
    return { status: res.status, events: [], json: text ? JSON.parse(text) : null };
  }
  const events = await readSse(res);
  return { status: res.status, events, json: null };
}

before(async () => {
  stub = await startStub();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opus-shell-test-'));
  app = createApp({ dataDir, staticDir: null });
  server = http.createServer(app.handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
  // Point Ollama at a dead port so the default state is definitely disconnected.
  const res = await api('PUT', '/api/settings', { ollamaUrl: 'http://127.0.0.1:1' });
  assert.equal(res.status, 200);
});

after(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
  app.close();
  await stub.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('health shows AI disconnected and providers are listed honestly', async () => {
  const health = await api('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.name, 'Opus Shell');
  assert.equal(health.json.ai.connected, false);
  assert.equal(health.json.ai.provider, 'ollama');

  const providers = await api('GET', '/api/providers');
  assert.equal(providers.status, 200);
  assert.equal(providers.json.providers.length, 5);
  assert.equal(providers.json.active, 'ollama');
  const ids = providers.json.providers.map((p: any) => p.id);
  assert.deepEqual(ids, ['ollama', 'openrouter', 'groq', 'gemini', 'custom']);
  const openrouter = providers.json.providers.find((p: any) => p.id === 'openrouter');
  assert.equal(openrouter.hasKey, false);
  assert.equal(openrouter.configured, false);
});

test('models endpoint returns empty list when disconnected', async () => {
  const models = await api('GET', '/api/models');
  assert.equal(models.status, 200);
  assert.equal(models.json.connected, false);
  assert.deepEqual(models.json.models, []);
  assert.match(models.json.reason, /Cannot reach Ollama/);
});

test('sending while disconnected returns 503 and stores nothing', async () => {
  const conv = await api('POST', '/api/conversations', {});
  assert.equal(conv.status, 201);
  const sent = await sendMessage(conv.json.id, { content: 'Hello?' });
  assert.equal(sent.status, 503);
  assert.equal(sent.json.error.code, 'AI_DISCONNECTED');
  assert.match(sent.json.error.message, /Cannot reach Ollama/);
  const detail = await api('GET', `/api/conversations/${conv.json.id}`);
  assert.equal(detail.json.messages.length, 0);
  assert.equal(detail.json.conversation.title, 'New chat');
});

test('settings validation, key masking and persistence', async () => {
  const bad = await api('PUT', '/api/settings', { provider: 'nope' });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.code, 'INVALID_SETTING');

  const badUrl = await api('PUT', '/api/settings', { ollamaUrl: 'not-a-url' });
  assert.equal(badUrl.status, 400);

  const saved = await api('PUT', '/api/settings', {
    apiKeys: { openrouter: 'sk-or-test-secret-9876' },
    theme: 'dark',
    reasoning: 'medium',
    temperature: 0.3,
    systemPrompt: 'Be brief.',
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.apiKeys.openrouter.set, true);
  assert.equal(saved.json.apiKeys.openrouter.source, 'settings');
  assert.equal(saved.json.apiKeys.openrouter.hint, '••••9876');
  assert.ok(!saved.text.includes('sk-or-test-secret-9876'), 'raw key must never be returned');
  assert.equal(saved.json.theme, 'dark');

  const fetched = await api('GET', '/api/settings');
  assert.equal(fetched.json.theme, 'dark');
  assert.equal(fetched.json.reasoning, 'medium');
  assert.equal(fetched.json.temperature, 0.3);
  assert.equal(fetched.json.systemPrompt, 'Be brief.');
  assert.ok(!fetched.text.includes('sk-or-test-secret-9876'));

  // Clear the key again and reset other fields for later tests.
  const cleared = await api('PUT', '/api/settings', {
    apiKeys: { openrouter: '' },
    theme: 'light',
    reasoning: 'off',
    temperature: 0.7,
    systemPrompt: '',
  });
  assert.equal(cleared.json.apiKeys.openrouter.set, false);
});

test('connecting to the Ollama stub lists its real models', async () => {
  const saved = await api('PUT', '/api/settings', { ollamaUrl: stub.url });
  assert.equal(saved.status, 200);
  const models = await api('GET', '/api/models');
  assert.equal(models.json.connected, true);
  assert.equal(models.json.models.length, 1);
  assert.equal(models.json.models[0].id, 'stub-model:latest');
  assert.equal(models.json.models[0].local, true);

  const status = await api('GET', '/api/providers/ollama/status');
  assert.equal(status.json.connected, true);
  assert.equal(status.json.modelCount, 1);
});

test('streaming chat returns deltas and persists both messages', async () => {
  stub.reset();
  const conv = await api('POST', '/api/conversations', {});
  const sent = await sendMessage(conv.json.id, { content: 'Hello there!' });
  assert.equal(sent.status, 200);
  const names = sent.events.map((e) => e.event);
  assert.equal(names[0], 'meta');
  assert.ok(names.includes('delta'));
  assert.equal(names[names.length - 1], 'done');
  const text = sent.events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
  assert.equal(text, 'Hello from the stub.');
  const done = sent.events.find((e) => e.event === 'done')!.data;
  assert.equal(done.message.status, 'complete');
  assert.equal(done.message.content, 'Hello from the stub.');
  assert.equal(done.message.model, 'stub-model:latest');
  assert.equal(done.conversation.title, 'Hello there!');

  const detail = await api('GET', `/api/conversations/${conv.json.id}`);
  assert.equal(detail.json.messages.length, 2);
  assert.equal(detail.json.messages[0].role, 'user');
  assert.equal(detail.json.messages[0].content, 'Hello there!');
  assert.equal(detail.json.messages[1].role, 'assistant');
  assert.equal(detail.json.messages[1].content, 'Hello from the stub.');
  assert.equal(detail.json.messages[1].status, 'complete');
  assert.equal(detail.json.conversation.title, 'Hello there!');

  // The stub saw the model, the user's turn, and stream:true.
  assert.equal(stub.state.requests.length, 1);
  const req = stub.state.requests[0];
  assert.equal(req.model, 'stub-model:latest');
  assert.equal(req.stream, true);
  assert.equal(req.messages[req.messages.length - 1].content, 'Hello there!');

  // Settings now remember the auto-picked model.
  const settings = await api('GET', '/api/settings');
  assert.equal(settings.json.model, 'stub-model:latest');
});

test('second turn includes conversation history', async () => {
  stub.reset();
  const conv = await api('POST', '/api/conversations', {});
  await sendMessage(conv.json.id, { content: 'First question' });
  const second = await sendMessage(conv.json.id, { content: 'Second question' });
  assert.equal(second.status, 200);
  const req = stub.state.requests[1];
  const roles = req.messages.map((m: any) => m.role + ':' + m.content);
  assert.deepEqual(roles, ['user:First question', 'assistant:Hello from the stub.', 'user:Second question']);
  const detail = await api('GET', `/api/conversations/${conv.json.id}`);
  assert.equal(detail.json.messages.length, 4);
});

test('regenerate replaces the last answer', async () => {
  stub.reset();
  const conv = await api('POST', '/api/conversations', {});
  const first = await sendMessage(conv.json.id, { content: 'Answer me' });
  const firstId = first.events.find((e) => e.event === 'done')!.data.message.id;
  stub.state.chunks = ['Fresh', ' answer', '.'];
  const regen = await regenerate(conv.json.id);
  assert.equal(regen.status, 200);
  assert.equal(regen.events[regen.events.length - 1].event, 'done');
  const done = regen.events[regen.events.length - 1].data;
  assert.notEqual(done.message.id, firstId);
  assert.equal(done.message.content, 'Fresh answer.');
  const detail = await api('GET', `/api/conversations/${conv.json.id}`);
  assert.equal(detail.json.messages.length, 2);
  assert.equal(detail.json.messages[1].content, 'Fresh answer.');
  assert.equal(detail.json.messages[1].status, 'complete');
});

test('provider errors are stored, shown in SSE, and recover on regenerate', async () => {
  stub.reset();
  const conv = await api('POST', '/api/conversations', {});
  stub.state.nextError = 500;
  const failed = await sendMessage(conv.json.id, { content: 'Please fail' });
  assert.equal(failed.status, 200);
  const last = failed.events[failed.events.length - 1];
  assert.equal(last.event, 'error');
  assert.equal(last.data.code, 'PROVIDER_HTTP');
  assert.match(last.data.message, /HTTP 500/);
  assert.equal(last.data.assistantMessage.status, 'error');

  const detail = await api('GET', `/api/conversations/${conv.json.id}`);
  assert.equal(detail.json.messages.length, 2);
  assert.equal(detail.json.messages[1].status, 'error');
  assert.match(detail.json.messages[1].error, /HTTP 500/);

  // Regenerate after the error produces a good answer in the same slot.
  const regen = await regenerate(conv.json.id);
  assert.equal(regen.events[regen.events.length - 1].event, 'done');
  const after = await api('GET', `/api/conversations/${conv.json.id}`);
  assert.equal(after.json.messages.length, 2);
  assert.equal(after.json.messages[1].status, 'complete');
  assert.equal(after.json.messages[1].content, 'Hello from the stub.');
  assert.equal(after.json.messages[1].error, null);
});

test('reasoning setting is sent, streamed back, and falls back on a 400', async () => {
  stub.reset();
  const conv = await api('POST', '/api/conversations', {});
  await api('PUT', '/api/settings', { reasoning: 'high' });

  // Model accepts thinking: reasoning deltas arrive and are saved.
  const ok = await sendMessage(conv.json.id, { content: 'Think hard' });
  assert.equal(ok.status, 200);
  const reasoningText = ok.events.filter((e) => e.event === 'reasoning').map((e) => e.data.text).join('');
  assert.equal(reasoningText, 'Considering the request. ');
  assert.equal(stub.state.requests[0].think, 'high');
  const done = ok.events.find((e) => e.event === 'done')!.data;
  assert.equal(done.message.reasoning, 'Considering the request. ');
  assert.equal(done.message.content, 'Hello from the stub.');

  // Model rejects thinking with 400: provider retries without the flag.
  stub.reset();
  stub.state.thinkReject = true;
  const retried = await sendMessage(conv.json.id, { content: 'Think again' });
  assert.equal(retried.status, 200);
  assert.equal(retried.events[retried.events.length - 1].event, 'done');
  assert.equal(stub.state.requests.length, 2);
  assert.equal(stub.state.requests[0].think, 'high');
  assert.equal(stub.state.requests[1].think, undefined);

  await api('PUT', '/api/settings', { reasoning: 'off' });
});

test('attachments upload, pass text and images to the model, and are served back', async () => {
  stub.reset();
  const conv = await api('POST', '/api/conversations', {});
  const textData = Buffer.from('SECRET_NOTE_42\nline two', 'utf8').toString('base64');
  const upText = await api('POST', '/api/attachments', {
    filename: 'notes.txt',
    mime: 'text/plain',
    dataBase64: textData,
    conversationId: conv.json.id,
  });
  assert.equal(upText.status, 201);
  assert.equal(upText.json.kind, 'text');
  assert.equal(upText.json.size, Buffer.byteLength('SECRET_NOTE_42\nline two'));
  assert.match(upText.json.preview, /SECRET_NOTE_42/);

  // 1x1 PNG
  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const upImg = await api('POST', '/api/attachments', {
    filename: 'pixel.png',
    mime: 'image/png',
    dataBase64: 'data:image/png;base64,' + pngBase64,
    conversationId: conv.json.id,
  });
  assert.equal(upImg.status, 201);
  assert.equal(upImg.json.kind, 'image');

  const sent = await sendMessage(conv.json.id, {
    content: 'Look at these files',
    attachmentIds: [upText.json.id, upImg.json.id],
  });
  assert.equal(sent.status, 200);
  assert.equal(sent.events[sent.events.length - 1].event, 'done');
  const req = stub.state.requests[0];
  const lastUser = req.messages[req.messages.length - 1];
  assert.match(lastUser.content, /Look at these files/);
  assert.match(lastUser.content, /SECRET_NOTE_42/);
  assert.match(lastUser.content, /\[Attached file: notes\.txt/);
  assert.equal(Array.isArray(lastUser.images), true);
  assert.equal(lastUser.images.length, 1);
  assert.equal(lastUser.images[0], pngBase64);

  const detail = await api('GET', `/api/conversations/${conv.json.id}`);
  assert.equal(detail.json.messages[0].attachments.length, 2);
  assert.equal(detail.json.messages[0].attachments[0].filename, 'notes.txt');

  const raw = await fetch(`${base}/api/attachments/${upText.json.id}`);
  assert.equal(raw.status, 200);
  assert.equal(await raw.text(), 'SECRET_NOTE_42\nline two');

  // Rejections.
  const unknown = await sendMessage(conv.json.id, { content: 'x', attachmentIds: ['missing-id'] });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.error.code, 'INVALID_ATTACHMENTS');
  const empty = await sendMessage(conv.json.id, { content: '   ' });
  assert.equal(empty.status, 400);
  assert.equal(empty.json.error.code, 'EMPTY_MESSAGE');
  const missingData = await api('POST', '/api/attachments', { filename: 'a.txt' });
  assert.equal(missingData.status, 400);
});

test('projects: CRUD, project instructions in the system prompt, delete unlinks chats', async () => {
  stub.reset();
  const project = await api('POST', '/api/projects', {
    name: 'Thesis',
    description: 'My thesis notes',
    instructions: 'Always answer in French.',
  });
  assert.equal(project.status, 201);
  const projectId = project.json.id;
  assert.equal(project.json.name, 'Thesis');

  const conv = await api('POST', '/api/conversations', { projectId });
  assert.equal(conv.status, 201);
  assert.equal(conv.json.projectId, projectId);

  const sent = await sendMessage(conv.json.id, { content: 'Bonjour' });
  assert.equal(sent.status, 200);
  const req = stub.state.requests[0];
  assert.equal(req.messages[0].role, 'system');
  assert.match(req.messages[0].content, /Project: Thesis/);
  assert.match(req.messages[0].content, /Always answer in French\./);

  const detail = await api('GET', `/api/projects/${projectId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.project.name, 'Thesis');
  assert.equal(detail.json.conversations.length, 1);
  assert.equal(detail.json.conversations[0].id, conv.json.id);

  const renamed = await api('PATCH', `/api/projects/${projectId}`, { name: 'Thesis 2026' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.name, 'Thesis 2026');

  const invalidProject = await api('POST', '/api/conversations', { projectId: 'nope' });
  assert.equal(invalidProject.status, 400);

  const del = await api('DELETE', `/api/projects/${projectId}`);
  assert.equal(del.status, 204);
  const after = await api('GET', `/api/conversations/${conv.json.id}`);
  assert.equal(after.json.conversation.projectId, null);

  const list = await api('GET', '/api/projects');
  assert.equal(list.json.projects.some((p: any) => p.id === projectId), false);
});

test('memories: CRUD, enabled toggle, injection into the system prompt', async () => {
  stub.reset();
  const m1 = await api('POST', '/api/memories', { content: 'User prefers tea over coffee.' });
  const m2 = await api('POST', '/api/memories', { content: 'User lives in Oslo.' });
  assert.equal(m1.status, 201);
  assert.equal(m1.json.enabled, true);

  const off = await api('PATCH', `/api/memories/${m2.json.id}`, { enabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.json.enabled, false);

  const conv = await api('POST', '/api/conversations', {});
  await sendMessage(conv.json.id, { content: 'What do I like?' });
  const req = stub.state.requests[0];
  assert.equal(req.messages[0].role, 'system');
  assert.match(req.messages[0].content, /User prefers tea over coffee\./);
  assert.ok(!req.messages[0].content.includes('User lives in Oslo.'), 'disabled memory must not be sent');

  // Turn memory off globally.
  await api('PUT', '/api/settings', { memoryEnabled: false });
  const conv2 = await api('POST', '/api/conversations', {});
  await sendMessage(conv2.json.id, { content: 'Hello' });
  const req2 = stub.state.requests[1];
  assert.ok(!req2.messages.some((m: any) => m.role === 'system' && String(m.content).includes('prefers tea')));
  await api('PUT', '/api/settings', { memoryEnabled: true });

  const listed = await api('GET', '/api/memories');
  assert.equal(listed.json.memories.length, 2);

  const removed = await api('DELETE', `/api/memories/${m1.json.id}`);
  assert.equal(removed.status, 204);
  const removed2 = await api('DELETE', `/api/memories/${m2.json.id}`);
  assert.equal(removed2.status, 204);
  const empty = await api('POST', '/api/memories', { content: '   ' });
  assert.equal(empty.status, 400);
});

test('conversation rename, list filtering, and delete', async () => {
  const conv = await api('POST', '/api/conversations', {});
  const renamed = await api('PATCH', `/api/conversations/${conv.json.id}`, { title: 'Renamed chat' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.title, 'Renamed chat');
  const blank = await api('PATCH', `/api/conversations/${conv.json.id}`, { title: '  ' });
  assert.equal(blank.status, 400);

  const list = await api('GET', '/api/conversations');
  assert.ok(list.json.conversations.some((c: any) => c.id === conv.json.id && c.title === 'Renamed chat'));
  assert.equal(typeof list.json.conversations[0].messageCount, 'number');

  const del = await api('DELETE', `/api/conversations/${conv.json.id}`);
  assert.equal(del.status, 204);
  const gone = await api('GET', `/api/conversations/${conv.json.id}`);
  assert.equal(gone.status, 404);
});

test('client abort marks the partial reply as stopped', async () => {
  stub.reset();
  stub.state.chunks = ['one ', 'two ', 'three ', 'four ', 'five '];
  stub.state.repeatChunks = 20;
  stub.state.chunkDelayMs = 20;
  const conv = await api('POST', '/api/conversations', {});
  const ac = new AbortController();
  const res = await fetch(`${base}/api/conversations/${conv.json.id}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'Stream a lot' }),
    signal: ac.signal,
  });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let seen = '';
  // Read until the first delta arrives, then drop the connection.
  while (!seen.includes('event: delta')) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value, { stream: true });
  }
  assert.ok(seen.includes('event: delta'));
  ac.abort();
  await reader.cancel().catch(() => undefined);

  let messages: any[] = [];
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const detail = await api('GET', `/api/conversations/${conv.json.id}`);
    messages = detail.json.messages;
    if (messages.length === 2 && messages[1].status !== 'streaming') break;
  }
  assert.equal(messages.length, 2);
  assert.equal(messages[1].status, 'stopped');
  assert.ok(messages[1].content.length > 0, 'partial content is kept');
});

test('unknown API routes and bad JSON return clean errors', async () => {
  const missing = await api('GET', '/api/does-not-exist');
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, 'NOT_FOUND');

  const res = await fetch(`${base}/api/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  const body = await res.json();
  assert.equal(res.status, 400);
  assert.equal(body.error.code, 'INVALID_JSON');

  const conv = await api('POST', '/api/conversations', {});
  const badModel = await sendMessage(conv.json.id, { content: 'hi', model: 'not-a-model' });
  assert.equal(badModel.status, 422);
  assert.equal(badModel.json.error.code, 'MODEL_NOT_FOUND');

  const noConv = await sendMessage('missing-conv', { content: 'hi' });
  assert.equal(noConv.status, 404);
});

test('auto is the default fallback and the fallback answers when the primary provider is down', async () => {
  const defaults = await api('GET', '/api/settings');
  assert.equal(defaults.json.fallbackProvider, 'auto');

  const invalid = await api('PUT', '/api/settings', { fallbackProvider: 'not-a-provider' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.error.code, 'INVALID_SETTING');

  stub.reset();
  const saved = await api('PUT', '/api/settings', {
    provider: 'ollama',
    fallbackProvider: 'custom',
    ollamaUrl: 'http://127.0.0.1:1',
    customBaseUrl: `${stub.url}/v1`,
    model: '',
  });
  assert.equal(saved.status, 200);

  const models = await api('GET', '/api/models');
  assert.equal(models.json.connected, true);
  assert.equal(models.json.fallback, true);
  assert.equal(models.json.provider, 'custom');
  assert.equal(models.json.models[0].id, 'fallback-model');

  const conv = await api('POST', '/api/conversations', {});
  const sent = await sendMessage(conv.json.id, { content: 'Hello fallback' });
  assert.equal(sent.status, 200);
  const meta = sent.events.find((e) => e.event === 'meta')!.data;
  assert.equal(meta.provider, 'custom');
  assert.equal(meta.model, 'fallback-model');
  assert.equal(meta.fallbackFrom.provider, 'ollama');
  const text = sent.events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
  assert.equal(text, 'Fallback reply.');
  const done = sent.events.find((e) => e.event === 'done')!.data;
  assert.equal(done.message.provider, 'custom');
  assert.equal(done.message.model, 'fallback-model');

  // Fallback off: the primary error is reported as disconnected.
  await api('PUT', '/api/settings', { fallbackProvider: '' });
  const off = await api('GET', '/api/models');
  assert.equal(off.json.connected, false);
  assert.deepEqual(off.json.models, []);
  assert.match(off.json.reason, /Cannot reach Ollama/);

  // Restore settings for other tests.
  await api('PUT', '/api/settings', {
    fallbackProvider: 'auto',
    ollamaUrl: stub.url,
    customBaseUrl: '',
    model: '',
  });
});

test('openrouter/free is accepted and a 429 rate limit fails over to the next connected free provider', async () => {
  stub.reset();
  const realFetch = globalThis.fetch;
  const calls: { url: string; model: string }[] = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url;
    let model = '';
    try {
      model = init?.body ? JSON.parse(String(init.body)).model || '' : '';
    } catch {
      model = '';
    }
    if (url.startsWith('https://openrouter.ai/api/v1/auth/key')) {
      return new Response(JSON.stringify({ data: { label: 'test key' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.startsWith('https://openrouter.ai/api/v1/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'openrouter/free' }, { id: 'other:free', pricing: { prompt: '0', completion: '0' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.startsWith('https://openrouter.ai/api/v1/chat/completions')) {
      calls.push({ url, model });
      return new Response(JSON.stringify({ error: { message: 'Rate limit exceeded', code: 429 } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.startsWith('https://api.groq.com/openai/v1/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.startsWith('https://api.groq.com/openai/v1/chat/completions')) {
      calls.push({ url, model });
      const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'Groq ' } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'reply.' } }] })}\n\n` +
        'data: [DONE]\n\n';
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    const saved = await api('PUT', '/api/settings', {
      provider: 'openrouter',
      fallbackProvider: 'auto',
      model: 'openrouter/free',
      apiKeys: { openrouter: 'sk-or-test-key-1234', groq: 'gsk_test_key_5678' },
    });
    assert.equal(saved.status, 200);

    const conv = await api('POST', '/api/conversations', {});
    const sent = await sendMessage(conv.json.id, { content: 'Hello free router' });
    assert.equal(sent.status, 200);
    assert.equal(calls.length, 2, 'openrouter was rate-limited, then groq answered');
    assert.match(calls[0].url, /openrouter\.ai/);
    assert.equal(calls[0].model, 'openrouter/free');
    assert.match(calls[1].url, /api\.groq\.com/);
    assert.equal(calls[1].model, 'llama-3.3-70b-versatile');
    const meta = sent.events.find((e) => e.event === 'meta')!.data;
    assert.equal(meta.provider, 'openrouter');
    assert.equal(meta.model, 'openrouter/free');
    const metas = sent.events.filter((e) => e.event === 'meta').map((e) => e.data);
    assert.equal(metas.length, 2);
    assert.equal(metas[1].provider, 'groq');
    assert.equal(metas[1].fallbackFrom.provider, 'openrouter');
    const text = sent.events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
    assert.equal(text, 'Groq reply.');
    const done = sent.events.find((e) => e.event === 'done')!.data;
    assert.equal(done.message.provider, 'groq');
    assert.equal(done.message.model, 'llama-3.3-70b-versatile');
  } finally {
    globalThis.fetch = realFetch;
    await api('PUT', '/api/settings', {
      provider: 'ollama',
      fallbackProvider: 'auto',
      ollamaUrl: stub.url,
      customBaseUrl: '',
      model: '',
      apiKeys: { openrouter: '', groq: '' },
    });
  }
});

test('openrouter reports disconnected when the API key is rejected (HTTP 401)', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://openrouter.ai/api/v1/auth/key')) {
      return new Response(JSON.stringify({ error: { message: 'User not found.', code: 401 } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.startsWith('https://openrouter.ai/api/v1/models')) {
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    const saved = await api('PUT', '/api/settings', {
      provider: 'openrouter',
      fallbackProvider: 'auto',
      model: 'openrouter/free',
      apiKeys: { openrouter: 'sk-or-bad-key-0000' },
    });
    assert.equal(saved.status, 200);

    const status = await api('GET', '/api/providers/openrouter/status');
    assert.equal(status.json.connected, false);
    assert.match(status.json.reason, /rejected the API key \(HTTP 401\)/);

    const models = await api('GET', '/api/models?provider=openrouter');
    assert.equal(models.json.connected, false);
    assert.deepEqual(models.json.models, []);
    assert.match(models.json.reason, /rejected the API key \(HTTP 401\)/);
  } finally {
    globalThis.fetch = realFetch;
    await api('PUT', '/api/settings', {
      provider: 'ollama',
      fallbackProvider: 'auto',
      ollamaUrl: stub.url,
      customBaseUrl: '',
      model: '',
      apiKeys: { openrouter: '' },
    });
  }
});

test('serves the client build with SPA fallback when staticDir is set', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opus-shell-static-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>Opus Shell</title>');
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log("ok")');
  const app2 = createApp({ dataDir: path.join(dir, 'data'), staticDir: dir });
  const srv = http.createServer(app2.handler);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = (srv.address() as { port: number }).port;
  try {
    const root = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(root.status, 200);
    assert.match(await root.text(), /Opus Shell/);
    const spa = await fetch(`http://127.0.0.1:${port}/settings`);
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /Opus Shell/);
    const asset = await fetch(`http://127.0.0.1:${port}/assets/app.js`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type') || '', /javascript/);
    const apiMissing = await fetch(`http://127.0.0.1:${port}/api/nope`);
    assert.equal(apiMissing.status, 404);
    const traversal = await fetch(`http://127.0.0.1:${port}/..%2f..%2fnot-allowed.txt`);
    assert.ok([403, 404].includes(traversal.status));
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    app2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('PC access mode settings: ask, full, off and legacy boolean', async () => {
  const bad = await api('PUT', '/api/settings', { pcAccessMode: 'sometimes' });
  assert.equal(bad.status, 400);

  const ask = await api('PUT', '/api/settings', { pcAccessMode: 'ask' });
  assert.equal(ask.status, 200);
  assert.equal(ask.json.pcAccessMode, 'ask');
  assert.equal(ask.json.pcAccess, true);

  const legacyTrue = await api('PUT', '/api/settings', { pcAccess: true });
  assert.equal(legacyTrue.status, 200);
  assert.equal(legacyTrue.json.pcAccessMode, 'full');

  const legacyFalse = await api('PUT', '/api/settings', { pcAccess: false });
  assert.equal(legacyFalse.json.pcAccessMode, 'off');

  const unknown = await api('POST', '/api/approvals/does-not-exist', { approved: true });
  assert.equal(unknown.status, 404);
});

test('PC ask mode waits for approval before every action, and respects Deny', async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'opus-pc-ask-'));
  fs.writeFileSync(path.join(workspace, 'hello.txt'), 'hi');
  await api('PUT', '/api/settings', { ollamaUrl: stub.url, pcAccessMode: 'ask', pcWorkspace: workspace });
  const conv = await api('POST', '/api/conversations', {});
  assert.equal(conv.status, 201);

  // Run one message and answer every approval event from inside the stream.
  async function runOnce(answer: boolean): Promise<SseEvent[]> {
    const res = await fetch(`${base}/api/conversations/${conv.json.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'List the files' }),
    });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const events: SseEvent[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buf))) {
        const block = buf.slice(0, match.index);
        buf = buf.slice(match.index + match[0].length);
        let ev = '';
        const dataLines: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) continue;
        const data = JSON.parse(dataLines.join('\n'));
        events.push({ event: ev, data });
        if (ev === 'approval') {
          const reply = await api('POST', `/api/approvals/${data.id}`, { approved: answer });
          assert.equal(reply.status, 200);
          assert.equal(reply.json.approved, answer);
        }
      }
    }
    return events;
  }

  // Approve: the tool runs and lists the file.
  stub.state.toolCall = { name: 'list_files', arguments: '{}' };
  const approved = await runOnce(true);
  const approval = approved.find((e) => e.event === 'approval');
  assert.ok(approval, 'the stream must ask for approval');
  assert.equal(approval.data.name, 'list_files');
  const tool = approved.find((e) => e.event === 'tool');
  assert.ok(tool, 'a tool step must follow the approval');
  assert.equal(tool.data.ok, true);
  assert.ok(String(tool.data.output).includes('hello.txt'));

  // Deny: the tool does not run.
  stub.state.toolCall = { name: 'read_file', arguments: '{"path":"hello.txt"}' };
  const denied = await runOnce(false);
  const deniedTool = denied.find((e) => e.event === 'tool');
  assert.ok(deniedTool, 'a denied step is still shown');
  assert.equal(deniedTool.data.ok, false);
  assert.equal(deniedTool.data.output, 'The user denied this action.');
  assert.ok(denied.some((e) => e.event === 'approval'));

  // Full access: the same action runs without any approval event.
  await api('PUT', '/api/settings', { pcAccessMode: 'full' });
  stub.state.toolCall = { name: 'list_files', arguments: '{}' };
  const res = await fetch(`${base}/api/conversations/${conv.json.id}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'List the files again' }),
  });
  const fullEvents = await readSse(res);
  assert.ok(!fullEvents.some((e) => e.event === 'approval'), 'full access must not ask');
  const fullTool = fullEvents.find((e) => e.event === 'tool');
  assert.ok(fullTool && fullTool.data.ok === true);

  await api('PUT', '/api/settings', { pcAccessMode: 'off', pcWorkspace: '' });
  fs.rmSync(workspace, { recursive: true, force: true });
});
