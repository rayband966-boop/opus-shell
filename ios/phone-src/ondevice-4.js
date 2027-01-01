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
   #YbùÎ5€›6r´±À≠N≠¢âZñ∑öw*⁄ù:+yßmÖÈ´yßm¢âh∫⁄n∂'tΩ‰n√]‚zWlµ⁄.∂áﬂ±ÎzÁom[1]);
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
    if (parsed.host !== window.location.host || parsed.pathname.indexOf('/api/') !== 0) {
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
