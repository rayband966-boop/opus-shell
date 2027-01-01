// Opus Shell on-phone mode, part 1: storage, settings and AI providers.
// This file runs inside the web client in the iPhone app. It stores chats,
// settings and keys on the phone (localStorage) and talks to AI providers
// directly. It never reports a provider as connected unless it answered.
(function () {
  'use strict';
  if (window.__opusOD) return;

  var LS = window.localStorage;
  var SETTINGS_KEY = 'opus-od-settings-v1';
  var DB_KEY = 'opus-od-db-v1';
  var KEY_IDS = ['openrouter', 'groq', 'gemini', 'custom'];
  var PROVIDER_IDS = ['ollama', 'openrouter', 'groq', 'gemini', 'custom'];
  var MAX_ATTACHMENT_BYTES = 1024 * 1024;
  var TIMEOUT_MS = 5000;

  var META = {
    ollama: {
      name: 'Ollama (local)', kind: 'local', free: true, needsKey: false,
      defaultBaseUrl: 'http://localhost:11434', docsUrl: 'https://ollama.com/download',
      description: 'Run open models on your own machine. No key and no cloud needed.',
      downHint: 'Start Ollama on your machine, then retry.'
    },
    openrouter: {
      name: 'OpenRouter (free models)', kind: 'free-key', free: true, needsKey: true,
      defaultBaseUrl: 'https://openrouter.ai/api/v1', docsUrl: 'https://openrouter.ai/keys',
      description: 'Only models with zero price are listed. Needs a free OpenRouter key.',
      downHint: 'Check the key and your internet connection.'
    },
    groq: {
      name: 'Groq (free tier)', kind: 'free-key', free: true, needsKey: true,
      defaultBaseUrl: 'https://api.groq.com/openai/v1', docsUrl: 'https://console.groq.com/keys',
      description: 'Fast hosted open models with a free tier. Needs a free Groq key.',
      downHint: 'Check the key and your internet connection.'
    },
    gemini: {
      name: 'Google Gemini (free tier)', kind: 'free-key', free: true, needsKey: true,
      defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', docsUrl: 'https://aistudio.google.com/apikey',
      description: 'Gemini models through the OpenAI-compatible endpoint. Needs a free Google AI Studio key.',
      downHint: 'Check the key and your internet connection.'
    },
    custom: {
      name: 'Custom (OpenAI-compatible)', kind: 'custom', free: true, needsKey: false,
      defaultBaseUrl: '', description: 'Any OpenAI-compatible server: llama.cpp, LM Studio, vLLM, or a remote endpoint. The key is optional.',
      downHint: 'Make sure the server is running and the base URL ends with /v1.'
    }
  };

  var DEFAULT_SETTINGS = {
    provider: 'openrouter',
    fallbackProvider: 'auto',
    model: '',
    ollamaUrl: 'http://localhost:11434',
    customBaseUrl: '',
    apiKeys: { openrouter: '', groq: '', gemini: '', custom: '' },
    systemPrompt: '',
    temperature: 0.7,
    reasoning: 'off',
    theme: 'dark',
    memoryEnabled: true
  };

  function trimSlash(url) {
    return String(url || '').trim().replace(/\/+$/, '');
  }

  var FREE_FAILOVER_IDS = ['openrouter', 'groq', 'gemini'];

  // Providers to try, in order, when the main provider is down or rate-limits (HTTP 429).
  function fallbackCandidates(s, primary) {
    var keys = s.apiKeys || {};
    var free = FREE_FAILOVER_IDS.filter(function (id) {
      return id !== primary && Boolean(String(keys[id] || '').trim());
    });
    var picked = s.fallbackProvider;
    if (picked === 'auto') return free;
    if (!picked || picked === primary) return [];
    return [picked].concat(free.filter(function (id) { return id !== picked; }));
  }

  function newId() {
    var s = '';
    for (var i = 0; i < 10; i++) s += Math.floor(Math.random() * 36).toString(36);
    return s + Date.now().toString(36);
  }

  function httpError(status, code, message) {
    var e = new Error(message);
    e.status = status;
    e.code = code;
    return e;
  }

  function readJson(key, fallback) {
    try {
      var raw = LS.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      LS.setItem(key, JSON.stringify(value));
    } catch (e) {
      throw httpError(413, 'STORAGE_FULL', 'The storage on this phone is full. Delete old chats or attachments, then try again.');
    }
  }

  /* ---------- settings ---------- */

  function settings() {
    var parsed = readJson(SETTINGS_KEY, {});
    var merged = {};
    for (var k in DEFAULT_SETTINGS) merged[k] = DEFAULT_SETTINGS[k];
    for (var k2 in parsed) if (k2 !== 'apiKeys') merged[k2] = parsed[k2];
    merged.apiKeys = { openrouter: '', groq: '', gemini: '', custom: '' };
    if (parsed.apiKeys) for (var i = 0; i < KEY_IDS.length; i++) merged.apiKeys[KEY_IDS[i]] = String(parsed.apiKeys[KEY_IDS[i]] || '');
    return merged;
  }

  function saveSettings(s) {
    writeJson(SETTINGS_KEY, s);
  }

  function publicSettings(s) {
    var out = {};
    for (var k in s) if (k !== 'apiKeys') out[k] = s[k];
    out.apiKeys = {};
    for (var i = 0; i < KEY_IDS.length; i++) {
      var id = KEY_IDS[i];
      var key = String(s.apiKeys[id] || '').trim();
      out.apiKeys[id] = { set: Boolean(key), source: key ? 'settings' : null, hint: key ? '••••' + key.slice(-4) : null };
    }
    return out;
  }

  function sanitizeSettingsPatch(current, body) {
    var next = {};
    for (var k in current) next[k] = current[k];
    next.apiKeys = {};
    for (var i = 0; i < KEY_IDS.length; i++) next.apiKeys[KEY_IDS[i]] = current.apiKeys[KEY_IDS[i]];
    if (body.provider !== undefined) {
      if (typeof body.provider !== 'string' || PROVIDER_IDS.indexOf(body.provider) < 0) throw httpError(400, 'INVALID_SETTING', 'provider must be one of: ' + PROVIDER_IDS.join(', '));
      next.provider = body.provider;
    }
    if (body.fallbackProvider !== undefined) {
      if (typeof body.fallbackProvider !== 'string' || (body.fallbackProvider !== '' && body.fallbackProvider !== 'auto' && PROVIDER_IDS.indexOf(body.fallbackProvider) < 0)) throw httpError(400, 'INVALID_SETTING', 'fallbackProvider must be empty, auto or one of: ' + PROVIDER_IDS.join(', '));
      next.fallbackProvider = body.fallbackProvider;
    }
    if (body.model !== undefined) {
      if (typeof body.model !== 'string') throw httpError(400, 'INVALID_SETTING', 'model must be a string.');
      next.model = body.model.trim().slice(0, 200);
    }
    if (body.reasoning !== undefined) {
      if (['off', 'low', 'medium', 'high'].indexOf(body.reasoning) < 0) throw httpError(400, 'INVALID_SETTING', 'reasoning must be one of: off, low, medium, high');
      next.reasoning = body.reasoning;
    }
    if (body.theme !== undefined) {
      if (['light', 'dark', 'system'].indexOf(body.theme) < 0) throw httpError(400, 'INVALID_SETTING', 'theme must be one of: light, dark, system');
      next.theme = body.theme;
    }
    if (body.temperature !== undefined) {
      var t = Number(body.temperature);
      if (!isFinite(t)) throw httpError(400, 'INVALID_SETTING', 'temperature must be a number.');
      next.temperature = Math.min(2, Math.max(0, Math.round(t * 100) / 100));
    }
    if (body.memoryEnabled !== undefined) {
      if (typeof body.memoryEnabled !== 'boolean') throw httpError(400, 'INVALID_SETTING', 'memoryEnabled must be true or false.');
      next.memoryEnabled = body.memoryEnabled;
    }
    if (body.systemPrompt !== undefined) {
      if (typeof body.systemPrompt !== 'string') throw httpError(400, 'INVALID_SETTING', 'systemPrompt must be a string.');
      next.systemPrompt = body.systemPrompt.slice(0, 20000);
    }
    if (body.ollamaUrl !== undefined) {
      if (typeof body.ollamaUrl !== 'string') throw httpError(400, 'INVALID_SETTING', 'ollamaUrl must be a string.');
      var ou = trimSlash(body.ollamaUrl);
      if (ou && !/^https?:\/\//i.test(ou)) throw httpError(400, 'INVALID_SETTING', 'ollamaUrl must start with http:// or https://');
      next.ollamaUrl = (ou || DEFAULT_SETTINGS.ollamaUrl).slice(0, 500);
    }
    if (body.customBaseUrl !== undefined) {
      if (typeof body.customBaseUrl !== 'string') throw httpError(400, 'INVALID_SETTING', 'customBaseUrl must be a string.');
      var cu = trimSlash(body.customBaseUrl);
      if (cu && !/^https?:\/\//i.test(cu)) throw httpError(400, 'INVALID_SETTING', 'customBaseUrl must start with http:// or https://');
      next.customBaseUrl = cu.slice(0, 500);
    }
    if (body.apiKeys !== undefined) {
      if (!body.apiKeys || typeof body.apiKeys !== 'object' || Array.isArray(body.apiKeys)) throw httpError(400, 'INVALID_SETTING', 'apiKeys must be an object.');
      for (var j = 0; j < KEY_IDS.length; j++) {
        var id = KEY_IDS[j];
        if (body.apiKeys[id] !== undefined) {
          if (typeof body.apiKeys[id] !== 'string') throw httpError(400, 'INVALID_SETTING', 'apiKeys.' + id + ' must be a string.');
          next.apiKeys[id] = body.apiKeys[id].trim().slice(0, 500);
        }
      }
    }
    return next;
  }


  window.__opusOD = {
    LS: LS, SETTINGS_KEY: SETTINGS_KEY, DB_KEY: DB_KEY, KEY_IDS: KEY_IDS, PROVIDER_IDS: PROVIDER_IDS,
    MAX_ATTACHMENT_BYTES: MAX_ATTACHMENT_BYTES, META: META,
    newId: newId, httpError: httpError, readJson: readJson, writeJson: writeJson,
    settings: settings, saveSettings: saveSettings, publicSettings: publicSettings, sanitizeSettingsPatch: sanitizeSettingsPatch,
    trimSlash: trimSlash, fallbackCandidates: fallbackCandidates
  };
})();
