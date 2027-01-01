// Opus Shell on-phone mode, part 2b: API routes and the fetch bridge for the
// web client. Uses window.__opusOD (core) and window.__opusODChat (chat store).
(function () {
  'use strict';
  var OD = window.__opusOD;
  if (!OD || window.__opusODApi) return;
  window.__opusODApi = true;

  var CH = window.__opusODChat;
  if (!CH) return;
  var loadDb = CH.loadDb, saveDb = CH.saveDb, findConversation = CH.findConversation, messagesOf = CH.messagesOf, convOut = CH.convOut;
  var classify = CH.classify, b64ToBytes = CH.b64ToBytes, bytesToText = CH.bytesToText, attachmentMeta = CH.attachmentMeta;
  var json = CH.json, err = CH.err, toErrorResponse = CH.toErrorResponse, parseBody = CH.parseBody;
  var handleMessages = CH.handleMessages, handleRegenerate = CH.handleRegenerate;
  var APP_VERSION = '1.4.1';
  /* ---------- route handlers ---------- */


  async function handleApi(method, pathname, searchParams, init) {
    var body = method === 'GET' || method === 'HEAD' ? {} : parseBody(init);
    var signal = init && init.signal ? init.signal : null;
    var s = OD.settings();
    var dbNow = loadDb();

    // health
    if (method === 'GET' && pathname === '/api/health') {
      var ai = await OD.checkProvider(s.provider, s);
      if (!ai.connected) {
        var healthCands = OD.fallbackCandidates(s, s.provider);
        for (var hc = 0; hc < healthCands.length; hc++) {
          var fb = await OD.checkProvider(healthCands[hc], s);
          if (fb.connected) { ai = Object.assign({}, ai, { fallback: fb }); break; }
        }
      }
      return json(200, { ok: true, name: 'Opus Shell', apiVersion: 1, version: APP_VERSION, dataDir: 'This iPhone (on-phone mode)', desktop: false, time: Date.now(), ai: ai });
    }

    // settings
    if (pathname === '/api/settings') {
      if (method === 'GET') return json(200, OD.publicSettings(s));
      if (method === 'PUT') {
        var next = OD.sanitizeSettingsPatch(s, body);
        OD.saveSettings(next);
        return json(200, OD.publicSettings(OD.settings()));
      }
      return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    // providers
    if (method === 'GET' && pathname === '/api/providers') {
      return json(200, { providers: OD.providerInfos(s), active: s.provider });
    }
    var m = pathname.match(/^\/api\/providers\/([a-z]+)\/status$/);
    if (method === 'GET' && m) {
      if (OD.PROVIDER_IDS.indexOf(m[1]) < 0) return err(404, 'NOT_FOUND', 'Unknown provider.');
      return json(200, await OD.checkProvider(m[1], s));
    }

    // models
    if (method === 'GET' && pathname === '/api/models') {
      var requested = searchParams.get('provider');
      var provider = requested || s.provider;
      if (OD.PROVIDER_IDS.indexOf(provider) < 0) return err(400, 'INVALID_PROVIDER', 'provider must be one of: ' + OD.PROVIDER_IDS.join(', '));
      var status = await OD.checkProvider(provider, s);
      var models = [];
      var effective = provider;
      var fallback = false;
      var reason = status.reason;
      var connected = status.connected;
      if (status.connected) {
        models = await OD.listModels(provider, s).catch(function () { return []; });
      } else if (!requested) {
        var fbCands = OD.fallbackCandidates(s, provider);
        for (var fc = 0; fc < fbCands.length; fc++) {
          var fbId = fbCands[fc];
          var fbStatus = await OD.checkProvider(fbId, s);
          if (!fbStatus.connected) continue;
          var fbModels = await OD.listModels(fbId, s).catch(function () { return []; });
          if (fbModels.length > 0) {
            models = fbModels;
            effective = fbId;
            fallback = true;
            connected = true;
            reason = status.reason + ' Using ' + OD.META[fbId].name + ' as the fallback.';
            break;
          }
        }
      }
      return json(200, { provider: effective, requestedProvider: provider, fallback: fallback, connected: connected && models.length > 0, reason: reason, models: models });
    }

    // conversations
    if (pathname === '/api/conversations') {
      if (method === 'GET') {
        var projectParam = searchParams.get('projectId');
        var list = dbNow.conversations.slice().sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
        if (projectParam === 'none') list = list.filter(function (c) { return !c.projectId; });
        else if (projectParam !== null) list = list.filter(function (c) { return c.projectId === projectParam; });
        return json(200, { conversations: list.map(convOut) });
      }
      if (method === 'POST') {
        var projectId = body.projectId === null || body.projectId === undefined ? null : (typeof body.projectId === 'string' ? body.projectId : undefined);
        if (projectId === undefined) return err(400, 'INVALID_PROJECT', 'projectId must be a string or null.');
        if (projectId && !dbNow.projects.some(function (p) { return p.id === projectId; })) return err(400, 'INVALID_PROJECT', 'That project does not exist.');
        var title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 200) : 'New chat';
        var now = Date.now();
        var conv = { id: OD.newId(), title: title, projectId: projectId, createdAt: now, updatedAt: now };
        dbNow.conversations.push(conv);
        dbNow.messages[conv.id] = [];
        saveDb();
        return json(201, convOut(conv));
      }
      return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }
    m = pathname.match(/^\/api\/conversations\/([^/]+)$/);
    if (m) {
      var cid = decodeURIComponent(m[1]);
      var conversation = findConversation(cid);
      if (method === 'GET') {
        if (!conversation) return err(404, 'NOT_FOUND', 'Conversation not found.');
        return json(200, { conversation: convOut(conversation), messages: messagesOf(cid) });
      }
      if (method === 'PATCH') {
        if (!conversation) return err(404, 'NOT_FOUND', 'Conversation not found.');
        if (body.title !== undefined) {
          if (typeof body.title !== 'string') return err(400, 'INVALID_TITLE', 'title must be a string.');
          if (!body.title.trim()) return err(400, 'INVALID_TITLE', 'title cannot be empty.');
          conversation.title = body.title.trim().slice(0, 200);
        }
        if (body.projectId !== undefined) {
          if (body.projectId !== null && typeof body.projectId !== 'string') return err(400, 'INVALID_PROJECT', 'projectId must be a string or null.');
          if (body.projectId && !dbNow.projects.some(function (p) { return p.id === body.projectId; })) return err(400, 'INVALID_PROJECT', 'That project does not exist.');
          conversation.projectId = body.projectId;
        }
        conversation.updatedAt = Date.now();
        saveDb();
        return json(200, convOut(conversation));
      }
      if (method === 'DELETE') {
        if (!conversation) return err(404, 'NOT_FOUND', 'Conversation not found.');
        dbNow.conversations = dbNow.conversations.filter(function (c) { return c.id !== cid; });
        (dbNow.messages[cid] || []).forEach(function (msg) {
          (msg.attachments || []).forEach(function (a) { delete dbNow.attachments[a.id]; });
        });
        delete dbNow.messages[cid];
        saveDb();
        return new Response(null, { status: 204 });
      }
      return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }
    m = pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (m) {
      if (method !== 'POST') return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
      return handleMessages(decodeURIComponent(m[1]), body, signal);
    }
    m = pathname.match(/^\/api\/conversations\/([^/]+)\/regenerate$/);
    if (m) {
      if (method !== 'POST') return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
      return handleRegenerate(decodeURIComponent(m[1]), body, signal);
    }

    // projects
    if (pathname === '/api/projects') {
      if (method === 'GET') {
        return json(200, { projects: dbNow.projects.map(function (p) {
          return Object.assign({}, p, { conversationCount: dbNow.conversations.filter(function (c) { return c.projectId === p.id; }).length });
        }) });
      }
      if (method === 'POST') {
        var name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name) return err(400, 'INVALID_NAME', 'A project needs a name.');
        var t = Date.now();
        var project = { id: OD.newId(), name: name.slice(0, 200), description: typeof body.description === 'string' ? body.description : '', instructions: typeof body.instructions === 'string' ? body.instructions : '', createdAt: t, updatedAt: t };
        dbNow.projects.push(project);
        saveDb();
        return json(201, project);
      }
      return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }
    m = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (m) {
      var pid = decodeURIComponent(m[1]);
      var proj = null;
      dbNow.projects.forEach(function (p) { if (p.id === pid) proj = p; });
      if (method === 'GET') {
        if (!proj) return err(404, 'NOT_FOUND', 'Project not found.');
        return json(200, { project: proj, conversations: dbNow.conversations.filter(function (c) { return c.projectId === pid; }).map(convOut) });
      }
      if (method === 'PATCH') {
        if (!proj) return err(404, 'NOT_FOUND', 'Project not found.');
        if (body.name !== undefined) {
          if (typeof body.name !== 'string' || !body.name.trim()) return err(400, 'INVALID_NAME', 'name must be a non-empty string.');
          proj.name = body.name.trim().slice(0, 200);
        }
        if (body.description !== undefined) { if (typeof body.description !== 'string') return err(400, 'INVALID_DESCRIPTION', 'description must be a string.'); proj.description = body.description; }
        if (body.instructions !== undefined) { if (typeof body.instructions !== 'string') return err(400, 'INVALID_INSTRUCTIONS', 'instructions must be a string.'); proj.instructions = body.instructions; }
        proj.updatedAt = Date.now();
        saveDb();
        return json(200, proj);
      }
      if (method === 'DELETE') {
        if (!proj) return err(404, 'NOT_FOUND', 'Project not found.');
        dbNow.projects = dbNow.projects.filter(function (p) { return p.id !== pid; });
        dbNow.conversations.forEach(function (c) { if (c.projectId === pid) c.projectId = null; });
        saveDb();
        return new Response(null, { status: 204 });
      }
      return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    // memories
    if (pathname === '/api/memories') {
      if (method === 'GET') return json(200, { memories: dbNow.memories });
      if (method === 'POST') {
        var mcontent = typeof body.content === 'string' ? body.content.trim() : '';
        if (!mcontent) return err(400, 'INVALID_CONTENT', 'Memory text cannot be empty.');
        var mt = Date.now();
        var memory = { id: OD.newId(), content: mcontent.slice(0, 4000), enabled: true, createdAt: mt, updatedAt: mt };
        dbNow.memories.push(memory);
        saveDb();
        return json(201, memory);
      }
      return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }
    m = pathname.match(/^\/api\/memories\/([^/]+)$/);
    if (m) {
      var mid = decodeURIComponent(m[1]);
      var mem = null;
      dbNow.memories.forEach(function (x) { if (x.id === mid) mem = x; });
      if (method === 'PATCH') {
        if (!mem) return err(404, 'NOT_FOUND', 'Memory not found.');
        if (body.content !== undefined) {
          if (typeof body.content !== 'string' || !body.content.trim()) return err(400, 'INVALID_CONTENT', 'Memory text cannot be empty.');
          mem.content = body.content.trim().slice(0, 4000);
        }
        if (body.enabled !== undefined) {
          if (typeof body.enabled !== 'boolean') return err(400, 'INVALID_ENABLED', 'enabled must be true or false.');
          mem.enabled = body.enabled;
        }
        mem.updatedAt = Date.now();
        saveDb();
        return json(200, mem);
      }
      if (method === 'DELETE') {
        if (!mem) return err(404, 'NOT_FOUND', 'Memory not found.');
        dbNow.memories = dbNow.memories.filter(function (x) { return x.id !== mid; });
        saveDb();
        return new Response(null, { status: 204 });
      }
      return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    // attachments
    if (pathname === '/api/attachments') {
      if (method === 'POST') {
        var filename = typeof body.filename === 'string' ? body.filename.trim() : '';
        if (!filename) return err(400, 'INVALID_FILENAME', 'filename is required.');
        var dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64 : '';
        if (!dataBase64) return err(400, 'INVALID_DATA', 'dataBase64 is required.');
        dataBase64 = dataBase64.replace(/^data:[^,]*,/, '');
        var bytes;
        try { bytes = b64ToBytes(dataBase64); } catch (e) { return err(400, 'INVALID_DATA', 'The file data could not be decoded.'); }
        if (bytes.length === 0) return err(400, 'INVALID_DATA', 'The file data could not be decoded.');
        if (bytes.length > OD.MAX_ATTACHMENT_BYTES) return err(413, 'FILE_TOO_LARGE', 'On this phone a file can be at most 1 MB. Larger files need a computer server.');
        var convId = null;
        if (body.conversationId !== undefined && body.conversationId !== null) {
          convId = typeof body.conversationId === 'string' ? body.conversationId : null;
          if (!convId || !findConversation(convId)) return err(400, 'INVALID_CONVERSATION', 'That conversation does not exist.');
        }
        var mime = typeof body.mime === 'string' && body.mime ? body.mime : 'application/octet-stream';
        var kind = classify(filename, mime);
        var rec = { id: OD.newId(), conversationId: convId, filename: filename.slice(0, 180), mime: mime, size: bytes.length, kind: kind, createdAt: Date.now(), dataBase64: dataBase64 };
        if (kind === 'text') {
          rec.textContent = bytesToText(bytes).slice(0, 200000);
          rec.preview = rec.textContent.slice(0, 500);
        }
        dbNow.attachments[rec.id] = rec;
        saveDb();
        return json(201, attachmentMeta(rec));
      }
      return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }
    m = pathname.match(/^\/api\/attachments\/([^/]+)$/);
    if (m) {
      var aid = decodeURIComponent(m[1]);
      var att = dbNow.attachments[aid];
      if (method === 'GET') {
        if (!att) return err(404, 'NOT_FOUND', 'Attachment not found.');
        return new Response(b64ToBytes(att.dataBase64), { status: 200, headers: { 'Content-Type': att.mime, 'Cache-Control': 'private, max-age=3600' } });
      }
      if (method === 'DELETE') {
        if (!att) return err(404, 'NOT_FOUND', 'Attachment not found.');
        delete dbNow.attachments[aid];
        saveDb();
        return new Response(null, { status: 204 });
      }
      return err(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    return err(404, 'NOT_FOUND', 'No API route for ' + method + ' ' + pathname + '.');
  }

  /* ---------- fetch bridge ---------- */

  var realFetch = window.fetch ? window.fetch.bind(window) : null;

  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
    var parsed;
    try { parsed = new URL(url, window.location.href); } catch (e) { return realFetch ? realFetch(input, init) : Promise.reject(e); }
    if (parsed.protocol !== window.location.protocol || parsed.host !== window.location.host || parsed.pathname.indexOf('/api/') !== 0) {
      return realFetch ? realFetch(input, init) : Promise.reject(new Error('fetch is not available'));
    }
    var method = ((init && init.method) || 'GET').toUpperCase();
    return Promise.resolve()
      .then(function () { return handleApi(method, parsed.pathname, parsed.searchParams, init || {}); })
      .catch(toErrorResponse);
  };

  // Called by the native scheme handler to show attachment images and files.
  window.__opusAttachmentData = function (id) {
    try {
      var att = loadDb().attachments[String(id)];
      if (!att) return null;
      return 'data:' + att.mime + ';base64,' + att.dataBase64;
    } catch (e) {
      return null;
    }
  };

  // Called by the app after "Sign in with OpenRouter" on the phone.
  window.__opusOnDeviceSaveOpenRouterKey = function (key) {
    try {
      var s = OD.settings();
      s.apiKeys.openrouter = String(key || '').trim();
      if (s.apiKeys.openrouter) {
        s.provider = 'openrouter';
        s.model = 'openrouter/free';
        if (!s.fallbackProvider || s.fallbackProvider === 'groq') s.fallbackProvider = 'auto';
      }
      OD.saveSettings(s);
      return true;
    } catch (e) {
      return false;
    }
  };
})();
