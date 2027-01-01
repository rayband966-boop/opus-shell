// Opus Shell on-phone mode, part 2: AI providers (list models, check status, stream chat).
// Loaded after ondevice-1.js. Adds the provider functions to window.__opusOD.
(function () {
  'use strict';
  var OD = window.__opusOD;
  if (!OD || OD.checkProvider) return;
  var KEY_IDS = OD.KEY_IDS, PROVIDER_IDS = OD.PROVIDER_IDS, MAX_ATTACHMENT_BYTES = OD.MAX_ATTACHMENT_BYTES;
  var trimSlash = OD.trimSlash;
  var httpError = OD.httpError;
  var TIMEOUT_MS = 5000;
  var META = OD.META;

  /* ---------- providers ---------- */

  function baseUrl(id, s) {
    if (id === 'ollama') return trimSlash(s.ollamaUrl || META.ollama.defaultBaseUrl);
    if (id === 'custom') return trimSlash(s.customBaseUrl || '');
    return META[id].defaultBaseUrl;
  }

  function apiKey(id, s) {
    if (id === 'ollama') return '';
    return String((s.apiKeys && s.apiKeys[id]) || '').trim();
  }

  function providerInfos(s) {
    return PROVIDER_IDS.map(function (id) {
      var m = META[id];
      var base = baseUrl(id, s);
      var hasKey = Boolean(apiKey(id, s));
      var configured = id === 'ollama' ? Boolean(base) : m.needsKey ? hasKey && Boolean(base) : Boolean(base);
      return {
        id: id, name: m.name, kind: m.kind, description: m.description, needsKey: m.needsKey, free: m.free,
        defaultBaseUrl: m.defaultBaseUrl, docsUrl: m.docsUrl, baseUrl: base, hasKey: hasKey, configured: configured
      };
    });
  }

  function timeoutSignal(ms, external) {
    var c = new AbortController();
    var timer = setTimeout(function () { c.abort(); }, ms);
    function onAbort() { clearTimeout(timer); c.abort(); }
    if (external) {
      if (external.aborted) c.abort();
      else external.addEventListener('abort', onAbort);
    }
    return { signal: c.signal, clear: function () { clearTimeout(timer); if (external) external.removeEventListener('abort', onAbort); } };
  }

  function isAbortError(err) {
    return Boolean(err) && (err.name === 'AbortError' || /aborted/i.test(String(err.message || '')));
  }

  function networkError(id, base, err) {
    if (err && err.code) return err;
    return httpError(0, 'UNREACHABLE', 'Cannot reach ' + META[id].name + ' at ' + (base || '(no base URL)') + '. ' + META[id].downHint);
  }

  function authError(id, status, detail) {
    var name = META[id].name;
    if (status === 401 || status === 403) return httpError(status, 'AUTH', name + ' rejected the API key (HTTP ' + status + '). Check the key in Settings.');
    if (status === 429) return httpError(status, 'RATE_LIMIT', name + ' is rate-limiting requests (HTTP 429). Wait a moment, then try again.');
    return httpError(status, 'PROVIDER_HTTP', name + ' returned HTTP ' + status + (detail ? ': ' + detail : ''));
  }

  function openrouterFree(m) {
    var p = m && m.pricing;
    if (!p) return false;
    var prompt = Number(p.prompt), completion = Number(p.completion);
    return isFinite(prompt) && isFinite(completion) && prompt === 0 && completion === 0;
  }

  async function readErrorDetail(res) {
    try {
      var text = await res.text();
      try {
        var json = JSON.parse(text);
        var msg = json && json.error && json.error.message || json && json.message || json && json.detail;
        if (typeof msg === 'string' && msg) return msg.slice(0, 400);
      } catch (e) { /* not JSON */ }
      return text.slice(0, 300);
    } catch (e) {
      return '';
    }
  }

  async function listModels(id, s) {
    var base = baseUrl(id, s);
    var m = META[id];
    var key = apiKey(id, s);
    if (id === 'ollama') {
      var ts = timeoutSignal(TIMEOUT_MS);
      var res;
      try {
        res = await fetch(base + '/api/tags', { signal: ts.signal });
      } catch (err) {
        ts.clear();
        throw networkError(id, base, err);
      }
      ts.clear();
      if (!res.ok) throw authError(id, res.status, await readErrorDetail(res));
      var json = await res.json().catch(function () { return {}; });
      return (json.models || []).map(function (x) {
        var mid = x.name || x.model || '';
        return { id: mid, name: mid, provider: 'ollama', description: x.details ? [x.details.parameter_size, x.details.quantization_level].filter(Boolean).join(' · ') || undefined : undefined, local: true };
      }).filter(function (x) { return x.id; });
    }
    if (m.needsKey && !key) throw httpError(401, 'NO_KEY', m.name + ' needs a free API key. Add one in Settings.');
    if (!base) throw httpError(400, 'NO_BASE_URL', m.name + ' needs a base URL. Add one in Settings.');
    var headers = { Accept: 'application/json' };
    if (key) headers.Authorization = 'Bearer ' + key;
    var ts2 = timeoutSignal(TIMEOUT_MS);
    var res2;
    try {
      res2 = await fetch(base + '/models', { headers: headers, signal: ts2.signal });
    } catch (err2) {
      ts2.clear();
      throw networkError(id, base, err2);
    }
    ts2.clear();
    if (!res2.ok) throw authError(id, res2.status, await readErrorDetail(res2));
    var j;
    try { j = await res2.json(); } catch (e) { throw httpError(502, 'BAD_RESPONSE', m.name + ' returned a response that is not JSON.'); }
    var data = (j && (j.data || j.models)) || [];
    if (!Array.isArray(data)) return [];
    var list = data.filter(function (x) { return typeof x.id === 'string' && x.id; })
      .filter(function (x) { return id === 'openrouter' ? (openrouterFree(x) || x.id === 'openrouter/free') : true; })
      .map(function (x) {
        var mid = x.id;
        if (id === 'gemini') mid = mid.replace(/^models\//, '');
        var name = x.display_name || x.name || mid;
        var ctx = typeof x.context_length === 'number' && x.context_length > 0 ? x.context_length : undefined;
        return {
          id: mid, name: name === mid ? mid : name + ' (' + mid + ')', provider: id,
          description: mid === 'openrouter/free' ? 'Picks an available free model for each reply' : ctx ? Math.round(ctx / 1000) + 'K context' : id === 'openrouter' ? 'Free model' : undefined,
          contextLength: ctx, free: true, local: id === 'custom'
        };
      });
    // OpenRouter's automatic free-models router is always offered first.
    if (id === 'openrouter' && !list.some(function (m) { return m.id === 'openrouter/free'; })) {
      list.unshift({ id: 'openrouter/free', name: 'Free Models Router (openrouter/free)', provider: 'openrouter', description: 'Picks an available free model for each reply', free: true });
    }
    return list;
  }

  async function checkProvider(id, s) {
    var base = baseUrl(id, s);
    var started = Date.now();
    try {
      // OpenRouter's /models endpoint is public, so probe the authenticated
      // /auth/key endpoint first to report the real connection state.
      if (id === 'openrouter') {
        var orKey = apiKey(id, s);
        if (orKey) {
          var ts0 = timeoutSignal(TIMEOUT_MS);
          var pres;
          try {
            pres = await fetch(base + '/auth/key', { headers: { Authorization: 'Bearer ' + orKey, Accept: 'application/json' }, signal: ts0.signal });
          } catch (e0) {
            ts0.clear();
            throw networkError(id, base, e0);
          }
          ts0.clear();
          if (!pres.ok) {
            var pdetail = await readErrorDetail(pres);
            throw authError(id, pres.status, pdetail);
          }
        }
      }
      var models = await listModels(id, s);
      if (models.length === 0) {
        return { provider: id, connected: false, reason: id === 'openrouter' ? 'Reached OpenRouter, but no free models are listed right now.' : 'Reached ' + META[id].name + ', but it returned no models. Load or pull a model first.', baseUrl: base, modelCount: 0, latencyMs: Date.now() - started };
      }
      return { provider: id, connected: true, reason: id === 'ollama' ? 'Ollama is running at ' + base + '.' : 'Connected to ' + META[id].name + '.', baseUrl: base, modelCount: models.length, latencyMs: Date.now() - started };
    } catch (err) {
      return { provider: id, connected: false, reason: err && err.message ? err.message : String(err), baseUrl: base, latencyMs: Date.now() - started };
    }
  }

  /* ---------- chat streaming ---------- */

  function attachmentBlock(a) {
    if (a.kind === 'text') return '[Attached file: ' + a.filename + ' (' + a.mime + ')]\n```\n' + (a.text || '') + '\n```';
    if (a.kind === 'binary') return '[Attached file: ' + a.filename + ' (' + a.mime + ', ' + (a.size || 0) + ' bytes). This is a binary file and its content is not included.]';
    return '[Attached image: ' + a.filename + ']';
  }

  function turnText(turn) {
    var extra = (turn.attachments || []).filter(function (a) { return a.kind !== 'image'; }).map(attachmentBlock);
    return [turn.content].concat(extra).filter(function (x) { return x && x.trim().length > 0; }).join('\n\n');
  }

  async function readLines(body, onLine) {
    var reader = body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';
    try {
      for (;;) {
        var r = await reader.read();
        if (r.done) break;
        buffer += decoder.decode(r.value, { stream: true });
        var nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          var line = buffer.slice(0, nl).replace(/\r$/, '');
          buffer = buffer.slice(nl + 1);
          onLine(line);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) onLine(buffer.trim());
    } finally {
      try { reader.releaseLock(); } catch (e) { /* ignore */ }
    }
  }

  async function streamChat(id, opts) {
    var s = opts.settings;
    var base = baseUrl(id, s);
    var key = apiKey(id, s);
    var messages = [];
    if (opts.systemPrompt.trim()) messages.push({ role: 'system', content: opts.systemPrompt });
    for (var i = 0; i < opts.turns.length; i++) {
      var turn = opts.turns[i];
      if (id === 'ollama') {
        var imgs = (turn.attachments || []).filter(function (a) { return a.kind === 'image' && a.dataUrl; }).map(function (a) { return a.dataUrl.replace(/^data:[^;]+;base64,/, ''); });
        var om = { role: turn.role, content: turnText(turn) };
        if (imgs.length) om.images = imgs;
        messages.push(om);
      } else {
        var images = (turn.attachments || []).filter(function (a) { return a.kind === 'image' && a.dataUrl; });
        if (images.length) {
          var parts = [{ type: 'text', text: turnText(turn) }];
          for (var k = 0; k < images.length; k++) parts.push({ type: 'image_url', image_url: { url: images[k].dataUrl } });
          messages.push({ role: turn.role, content: parts });
        } else {
          messages.push({ role: turn.role, content: turnText(turn) });
        }
      }
    }
    var useReasoning = s.reasoning !== 'off';
    var text = '';
    var reasoning = '';

    if (id === 'ollama') {
      var openOllama = async function (withReasoning) {
        var body = { model: opts.model, messages: messages, stream: true, options: { temperature: s.temperature } };
        if (withReasoning) body.think = s.reasoning;
        try {
          return await fetch(base + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify(body), signal: opts.signal });
        } catch (err) {
          if (isAbortError(err)) throw err;
          throw networkError(id, base, err);
        }
      };
      var res = await openOllama(useReasoning);
      if (!res.ok && useReasoning && res.status === 400) {
        var detail = await readErrorDetail(res);
        if (/think|reason/i.test(detail)) res = await openOllama(false); else throw authError(id, res.status, detail);
      }
      if (!res.ok) throw authError(id, res.status, await readErrorDetail(res));
      if (!res.body) throw httpError(502, 'EMPTY_STREAM', 'Ollama closed the connection without a response.');
      var stopOllama = false;
      await readLines(res.body, function (line) {
        if (stopOllama || !line.trim()) return;
        var json;
        try { json = JSON.parse(line); } catch (e) { return; }
        if (json.error) { stopOllama = true; throw httpError(502, 'PROVIDER_ERROR', 'Ollama error: ' + json.error); }
        var dt = (json.message && json.message.content) || json.response || '';
        var dr = (json.message && json.message.thinking) || '';
        if (dr) { reasoning += dr; opts.onDelta({ reasoning: dr }); }
        if (dt) { text += dt; opts.onDelta({ text: dt }); }
        if (json.done) stopOllama = true;
      });
      return { text: text, reasoning: reasoning };
    }

    if (META[id].needsKey && !key) throw httpError(401, 'NO_KEY', META[id].name + ' needs a free API key. Add one in Settings.');
    var buildBody = function (withReasoning) {
      var body = { model: opts.model, messages: messages, stream: true, temperature: s.temperature };
      if (withReasoning) {
        if (id === 'openrouter') body.reasoning = { effort: s.reasoning }; else body.reasoning_effort = s.reasoning;
      }
      return body;
    };
    var openAi = async function (withReasoning) {
      var headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
      if (key) headers.Authorization = 'Bearer ' + key;
      if (id === 'openrouter') { headers['HTTP-Referer'] = 'https://opusshell.local'; headers['X-Title'] = 'Opus Shell'; }
      try {
        return await fetch(base + '/chat/completions', { method: 'POST', headers: headers, body: JSON.stringify(buildBody(withReasoning)), signal: opts.signal });
      } catch (err) {
        if (isAbortError(err)) throw err;
        throw networkError(id, base, err);
      }
    };
    var res2 = await openAi(useReasoning);
    if (!res2.ok && useReasoning && res2.status === 400) {
      var detail2 = await readErrorDetail(res2);
      if (/reason|effort|think/i.test(detail2)) res2 = await openAi(false); else throw authError(id, res2.status, detail2);
    }
    if (!res2.ok) throw authError(id, res2.status, await readErrorDetail(res2));
    if (!res2.body) throw httpError(502, 'EMPTY_STREAM', META[id].name + ' closed the connection without a response.');
    var finished = false;
    var streamError = null;
    await readLines(res2.body, function (line) {
      if (streamError) return;
      var trimmed = line.trim();
      if (!trimmed || trimmed.charAt(0) === ':' || trimmed.indexOf('data:') !== 0) return;
      var payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') { finished = true; return; }
      var json;
      try { json = JSON.parse(payload); } catch (e) { return; }
      if (json.error) { streamError = httpError(502, 'PROVIDER_ERROR', META[id].name + ' error: ' + (json.error.message || 'unknown error')); return; }
      var choice = json.choices && json.choices[0];
      var delta = choice && (choice.delta || choice.message);
      if (!delta) return;
      var r = delta.reasoning || delta.reasoning_content || '';
      var c = delta.content || '';
      if (r) { reasoning += r; opts.onDelta({ reasoning: r }); }
      if (c) { text += c; opts.onDelta({ text: c }); }
    });
    if (streamError) throw streamError;
    if (!finished && !text && !reasoning) throw httpError(502, 'EMPTY_STREAM', META[id].name + ' ended the stream without sending any content.');
    return { text: text, reasoning: reasoning };
  }



  OD.META = META;
  OD.providerInfos = providerInfos;
  OD.listModels = listModels;
  OD.checkProvider = checkProvider;
  OD.streamChat = streamChat;
  OD.baseUrl = baseUrl;
  OD.apiKey = apiKey;
})();
