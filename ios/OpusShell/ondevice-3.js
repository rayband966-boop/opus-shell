// Opus Shell on-phone mode, part 2a: chat storage, stream handling and helpers.
// Loaded after ondevice-core.js and before ondevice-api.js.
(function () {
  'use strict';
  var OD = window.__opusOD;
  if (!OD || window.__opusODChat) return;

  var APP_VERSION = '1.4.1';
  var IMAGE_MIMES = { 'image/png': 1, 'image/jpeg': 1, 'image/jpg': 1, 'image/gif': 1, 'image/webp': 1 };
  var TEXT_EXT = 'txt md markdown json jsonl csv tsv log xml yaml yml toml ini cfg conf ts tsx js jsx mjs cjs py java kt c h cpp hpp cs go rs rb php css scss less html htm svg sh sh bash zsh ps1 bat sql lua r swift dart gradle properties'.split(' ');

  /* ---------- database (localStorage) ---------- */

  var db = null;

  function loadDb() {
    if (db) return db;
    var d = OD.readJson(OD.DB_KEY, {});
    db = {
      conversations: Array.isArray(d.conversations) ? d.conversations : [],
      messages: d.messages && typeof d.messages === 'object' ? d.messages : {},
      projects: Array.isArray(d.projects) ? d.projects : [],
      memories: Array.isArray(d.memories) ? d.memories : [],
      attachments: d.attachments && typeof d.attachments === 'object' ? d.attachments : {}
    };
    var changed = false;
    Object.keys(db.messages).forEach(function (cid) {
      (db.messages[cid] || []).forEach(function (m) {
        if (m.status === 'streaming') { m.status = 'stopped'; changed = true; }
      });
    });
    if (changed) saveDb();
    return db;
  }

  function saveDb() {
    OD.writeJson(OD.DB_KEY, db);
  }

  function findConversation(id) {
    var list = loadDb().conversations;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function messagesOf(id) {
    var all = loadDb().messages;
    if (!all[id]) all[id] = [];
    return all[id];
  }

  function convOut(c) {
    var msgs = messagesOf(c.id);
    var last = msgs.length ? msgs[msgs.length - 1] : null;
    return {
      id: c.id, title: c.title, projectId: c.projectId == null ? null : c.projectId,
      createdAt: c.createdAt, updatedAt: c.updatedAt, messageCount: msgs.length,
      lastMessagePreview: last ? String(last.content || '').slice(0, 140) : null
    };
  }

  function autoTitle(content, attachments) {
    var clean = String(content || '').replace(/\s+/g, ' ').trim();
    if (clean) {
      var first = clean.split(/(?<=[.!?])\s/)[0] || clean;
      var short = first.length > 56 ? first.slice(0, 55).trimEnd() + '…' : first;
      return short || 'New chat';
    }
    if (attachments.length) return ('File: ' + attachments[0].filename).slice(0, 60);
    return 'New chat';
  }

  function classify(filename, mime) {
    var m = String(mime || '').toLowerCase();
    var ext = String(filename || '').toLowerCase().split('.').pop();
    if (IMAGE_MIMES[m]) return 'image';
    if (m.indexOf('text/') === 0 || /json|xml|yaml|javascript|typescript|x-sh|x-python|sql|csv|x-latex/.test(m)) return 'text';
    if (TEXT_EXT.indexOf(ext) >= 0) return 'text';
    if (!m && ['png', 'jpg', 'jpeg', 'gif', 'webp'].indexOf(ext) >= 0) return 'image';
    return 'binary';
  }

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToText(bytes) {
    try { return new TextDecoder().decode(bytes); } catch (e) { return ''; }
  }

  function attachmentMeta(a) {
    return { id: a.id, filename: a.filename, mime: a.mime, size: a.size, kind: a.kind, preview: a.preview, createdAt: a.createdAt };
  }

  /* ---------- helpers ---------- */

  function json(status, body) {
    return new Response(JSON.stringify(body), { status: status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  }

  function err(status, code, message) {
    return json(status, { error: { code: code, message: message } });
  }

  function toErrorResponse(e) {
    if (e && typeof e.status === 'number' && e.code) return err(e.status || 500, e.code, e.message || 'Request failed.');
    return err(500, 'INTERNAL', e && e.message ? e.message : 'Unexpected error.');
  }

  function parseBody(init) {
    if (!init || init.body == null) return {};
    var raw = init.body;
    if (typeof raw !== 'string') return {};
    if (!raw.trim()) return {};
    var parsed;
    try { parsed = JSON.parse(raw); } catch (e) { throw OD.httpError(400, 'INVALID_JSON', 'The request body is not valid JSON.'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw OD.httpError(400, 'INVALID_JSON', 'The request body must be a JSON object.');
    return parsed;
  }

  function buildSystemPrompt(s, conversation) {
    var parts = [];
    if (s.systemPrompt.trim()) parts.push(s.systemPrompt.trim());
    if (conversation && conversation.projectId) {
      var project = null;
      loadDb().projects.forEach(function (p) { if (p.id === conversation.projectId) project = p; });
      if (project && project.instructions && project.instructions.trim()) parts.push('Project: ' + project.name + '\nProject instructions:\n' + project.instructions.trim());
    }
    if (s.memoryEnabled) {
      var mems = loadDb().memories.filter(function (m) { return m.enabled; });
      if (mems.length) parts.push('Long-term memory about the user. The user saved these facts in the app settings:\n' + mems.map(function (m) { return '- ' + m.content; }).join('\n'));
    }
    return parts.join('\n\n');
  }

  function buildTurns(conversationId, excludeMessageId) {
    var all = messagesOf(conversationId);
    var turns = [];
    for (var i = 0; i < all.length; i++) {
      var msg = all[i];
      if (msg.id === excludeMessageId) continue;
      if (msg.role === 'assistant') {
        if (msg.status === 'error' && !String(msg.content || '').trim()) continue;
        if (msg.status === 'streaming') continue;
        if (!String(msg.content || '').trim()) continue;
        turns.push({ role: 'assistant', content: msg.content });
        continue;
      }
      var attachments = [];
      for (var j = 0; j < (msg.attachments || []).length; j++) {
        var meta = msg.attachments[j];
        var stored = loadDb().attachments[meta.id];
        if (!stored) continue;
        if (stored.kind === 'text') attachments.push({ kind: 'text', filename: stored.filename, mime: stored.mime, text: stored.textContent || '' });
        else if (stored.kind === 'image') attachments.push({ kind: 'image', filename: stored.filename, mime: stored.mime, dataUrl: 'data:' + stored.mime + ';base64,' + stored.dataBase64 });
        else attachments.push({ kind: 'binary', filename: stored.filename, mime: stored.mime, size: stored.size });
      }
      if (!String(msg.content || '').trim() && attachments.length === 0) continue;
      turns.push({ role: 'user', content: msg.content, attachments: attachments });
    }
    return turns.length > 60 ? turns.slice(turns.length - 60) : turns;
  }

  async function pickModel(s, provider, explicitModel) {
    var models = await OD.listModels(provider, s).catch(function () { return []; });
    var ids = models.map(function (m) { return m.id; });
    // OpenRouter's free-models router always works, even when the model list is slow to include it.
    function allowed(id) { return ids.indexOf(id) >= 0 || (provider === 'openrouter' && id === 'openrouter/free'); }
    if (explicitModel) {
      if (!allowed(explicitModel)) throw OD.httpError(422, 'MODEL_NOT_FOUND', 'The model "' + explicitModel + '" is not offered by the active provider.');
      return explicitModel;
    }
    if (s.model && allowed(s.model)) return s.model;
    var model = (provider === 'openrouter' && ids.indexOf('openrouter/free') < 0) ? 'openrouter/free' : (ids[0] || '');
    if (!model) throw OD.httpError(422, 'NO_MODEL', 'The active provider did not list any models.');
    s.model = model;
    OD.saveSettings(s);
    return model;
  }

  async function resolveModel(s, explicitModel) {
    var provider = s.provider;
    var status = await OD.checkProvider(provider, s);
    if (status.connected) return { provider: provider, model: await pickModel(s, provider, explicitModel), status: status };
    // Try each fallback in order: the picked provider (or, with 'auto', connected free tiers).
    var candidates = OD.fallbackCandidates(s, provider);
    var lastReason = '';
    for (var i = 0; i < candidates.length; i++) {
      var fb = candidates[i];
      var fbStatus = await OD.checkProvider(fb, s);
      if (!fbStatus.connected) { lastReason = fbStatus.reason; continue; }
      return { provider: fb, model: await pickModel(s, fb, explicitModel), status: fbStatus, fallbackFrom: { provider: provider, reason: status.reason } };
    }
    if (candidates.length > 0) {
      var names = candidates.map(function (id) { return OD.META[id].name; }).join(', ');
      throw OD.httpError(503, 'AI_DISCONNECTED', status.reason + ' The fallback provider (' + names + ') also did not answer: ' + lastReason);
    }
    throw OD.httpError(503, 'AI_DISCONNECTED', status.reason);
  }

  /* ---------- chat stream (SSE) ---------- */

  function runAssistantStream(conversation, userMessage, assistantId, resolved, clientSignal) {
    var s = OD.settings();
    var ac = new AbortController();
    var enc = new TextEncoder();
    var text = '';
    var reasoning = '';
    var finished = false;
    var curProvider = resolved.provider;
    var curModel = resolved.model;

    function finalize(status, errorMessage) {
      if (finished) return null;
      finished = true;
      var msgs = messagesOf(conversation.id);
      var msg = null;
      for (var i = 0; i < msgs.length; i++) if (msgs[i].id === assistantId) msg = msgs[i];
      if (!msg) return null;
      msg.content = msg.content || text;
      msg.reasoning = msg.reasoning || reasoning;
      msg.status = status;
      msg.error = errorMessage || null;
      msg.model = curModel;
      msg.provider = curProvider;
      conversation.updatedAt = Date.now();
      try { saveDb(); } catch (e) { /* storage full: keep the stream going */ }
      return msg;
    }

    if (clientSignal) {
      if (clientSignal.aborted) ac.abort();
      else clientSignal.addEventListener('abort', function () { ac.abort(); });
    }

    return new Response(new ReadableStream({
      start: function (controller) {
        var closed = false;
        function emit(event, data) {
          if (closed) return;
          try { controller.enqueue(enc.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')); } catch (e) { /* stream closed */ }
        }
        function end() {
          if (closed) return;
          closed = true;
          try { controller.close(); } catch (e) { /* ignore */ }
        }
        function stopByUser() {
          finalize('stopped', null);
          end();
        }
        if (clientSignal) clientSignal.addEventListener('abort', stopByUser);
        ac.signal.addEventListener('abort', function () {
          // Provider aborted because the user tapped Stop (handled above) or by cancel().
          if (!closed) stopByUser();
        });

        emit('meta', {
          conversationId: conversation.id, userMessage: userMessage, assistantMessageId: assistantId,
          provider: curProvider, model: curModel, fallbackFrom: resolved.fallbackFrom || null
        });

        (async function () {
          try {
            var history = buildTurns(conversation.id, assistantId);
            var systemPrompt = buildSystemPrompt(s, conversation);
            var tried = [curProvider];
            var result = null;
            for (;;) {
              try {
                result = await OD.streamChat(curProvider, {
                  settings: s, model: curModel, systemPrompt: systemPrompt, turns: history, signal: ac.signal,
                  onDelta: function (delta) {
                    if (delta.reasoning) { reasoning += delta.reasoning; emit('reasoning', { text: delta.reasoning }); }
                    if (delta.text) { text += delta.text; emit('delta', { text: delta.text }); }
                  }
                });
                break;
              } catch (err) {
                if (finished) return;
                if (ac.signal.aborted || (err && err.name === 'AbortError')) throw err;
                // Free-tier failover: on HTTP 429 before any text, try the other connected free providers.
                var rateLimited = err && (err.status === 429 || err.code === 'RATE_LIMIT');
                if (!rateLimited || text || reasoning) throw err;
                var cands = OD.fallbackCandidates(s, curProvider);
                var switched = false;
                for (var ci = 0; ci < cands.length; ci++) {
                  var cid = cands[ci];
                  if (tried.indexOf(cid) >= 0) continue;
                  tried.push(cid);
                  var cst = await OD.checkProvider(cid, s);
                  if (!cst.connected) continue;
                  try {
                    var nm = await pickModel(s, cid, undefined);
                    var from = { provider: curProvider, reason: err && err.message ? err.message : 'Rate limited.' };
                    curProvider = cid;
                    curModel = nm;
                    emit('meta', { conversationId: conversation.id, assistantMessageId: assistantId, provider: curProvider, model: curModel, fallbackFrom: from });
                    switched = true;
                    break;
                  } catch (pe) { /* try the next provider */ }
                }
                if (!switched) throw err;
              }
            }
            if (!text && result.text) { text = result.text; emit('delta', { text: result.text }); }
            if (!reasoning && result.reasoning) { reasoning = result.reasoning; emit('reasoning', { text: result.reasoning }); }
            if (finished || ac.signal.aborted) { finalize('stopped', null); end(); return; }
            text = result.text || text;
            reasoning = result.reasoning || reasoning;
            var finalMsg = finalize('complete', null);
            emit('done', { message: finalMsg, conversation: convOut(conversation) });
            end();
          } catch (e) {
            if (finished) return;
            if (ac.signal.aborted || (e && e.name === 'AbortError')) {
              finalize('stopped', null);
              end();
              return;
            }
            var message = e && e.message ? e.message : 'The AI provider returned an error.';
            var code = e && e.code ? e.code : 'PROVIDER_ERROR';
            var errMsg = finalize('error', message);
            emit('error', { code: code, message: message, assistantMessage: errMsg });
            end();
          }
        })();
      },
      cancel: function () { ac.abort(); finalize('stopped', null); }
    }), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform' }
    });
  }


  async function handleMessages(cid, body, signal) {
    var conversation = findConversation(cid);
    if (!conversation) throw OD.httpError(404, 'NOT_FOUND', 'Conversation not found.');
    var content = typeof body.content === 'string' ? body.content : '';
    if (content.length > 100000) throw OD.httpError(413, 'MESSAGE_TOO_LONG', 'The message is longer than 100,000 characters.');
    var attachmentIds = [];
    if (body.attachmentIds !== undefined) {
      if (!Array.isArray(body.attachmentIds) || body.attachmentIds.some(function (x) { return typeof x !== 'string'; })) throw OD.httpError(400, 'INVALID_ATTACHMENTS', 'attachmentIds must be an array of attachment ids.');
      if (body.attachmentIds.length > 8) throw OD.httpError(400, 'TOO_MANY_ATTACHMENTS', 'A message can carry at most 8 attachments.');
      for (var i = 0; i < body.attachmentIds.length; i++) {
        var id = body.attachmentIds[i];
        var a = loadDb().attachments[id];
        if (!a) throw OD.httpError(400, 'INVALID_ATTACHMENTS', 'Attachment ' + id + ' does not exist.');
        if (a.conversationId && a.conversationId !== cid) throw OD.httpError(400, 'INVALID_ATTACHMENTS', 'Attachment ' + id + ' belongs to another conversation.');
        attachmentIds.push(id);
      }
    }
    var attachments = attachmentIds.map(function (id) { return attachmentMeta(loadDb().attachments[id]); }).filter(Boolean);
    if (!content.trim() && attachments.length === 0) throw OD.httpError(400, 'EMPTY_MESSAGE', 'Write a message or attach a file before sending.');

    var s = OD.settings();
    var explicitModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
    var resolved = await resolveModel(s, explicitModel);

    var msgs = messagesOf(cid);
    var firstUser = !msgs.some(function (m) { return m.role === 'user'; });
    var now = Date.now();
    var userMessage = { id: OD.newId(), conversationId: cid, role: 'user', content: content, reasoning: '', status: 'complete', error: null, model: null, provider: null, attachments: attachments, createdAt: now };
    msgs.push(userMessage);
    if (firstUser && (!conversation.title || conversation.title === 'New chat' || !conversation.title.trim())) {
      conversation.title = autoTitle(content, attachments);
    }
    var assistant = { id: OD.newId(), conversationId: cid, role: 'assistant', content: '', reasoning: '', status: 'streaming', error: null, model: resolved.model, provider: resolved.provider, attachments: [], createdAt: now + 1 };
    msgs.push(assistant);
    conversation.updatedAt = now;
    saveDb();
    return runAssistantStream(conversation, userMessage, assistant.id, resolved, signal);
  }

  async function handleRegenerate(cid, body, signal) {
    var conversation = findConversation(cid);
    if (!conversation) throw OD.httpError(404, 'NOT_FOUND', 'Conversation not found.');
    var msgs = messagesOf(cid);
    var lastUser = null;
    for (var i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUser = msgs[i]; break; }
    if (!lastUser) throw OD.httpError(409, 'NO_USER_MESSAGE', 'There is no user message to answer yet.');
    var s = OD.settings();
    var explicitModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
    var resolved = await resolveModel(s, explicitModel);
    var idx = msgs.indexOf(lastUser);
    msgs.splice(idx + 1);
    var assistant = { id: OD.newId(), conversationId: cid, role: 'assistant', content: '', reasoning: '', status: 'streaming', error: null, model: resolved.model, provider: resolved.provider, attachments: [], createdAt: Date.now() };
    msgs.push(assistant);
    conversation.updatedAt = Date.now();
    saveDb();
    return runAssistantStream(conversation, lastUser, assistant.id, resolved, signal);
  }

  /* ---------- shared with ondevice-api.js ---------- */
  window.__opusODChat = {
    loadDb: loadDb, saveDb: saveDb, findConversation: findConversation, messagesOf: messagesOf, convOut: convOut,
    autoTitle: autoTitle, classify: classify, b64ToBytes: b64ToBytes, bytesToText: bytesToText, attachmentMeta: attachmentMeta,
    json: json, err: err, toErrorResponse: toErrorResponse, parseBody: parseBody,
    handleMessages: handleMessages, handleRegenerate: handleRegenerate
  };
})();
