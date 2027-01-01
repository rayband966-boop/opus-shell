// On-device provider + settings logic for the phone build (ondevice-4).
// Restored to match ios/OpusShell/ondevice-4.js.

(function () {
  'use strict';

  var PROVIDERS = ['ollama', 'openrouter', 'groq', 'gemini', 'custom'];

  function $(id) { return document.getElementById(id); }

  function loadSettings() {
    try { return JSON.parse(localStorage.getItem('opus.settings') || '{}'); }
    catch (e) { return {}; }
  }

  function saveSettings(s) {
    try { localStorage.setItem('opus.settings', JSON.stringify(s)); } catch (e) { /* ignore */ }
  }

  function checkProvider(id, settings) {
    // Returns a Promise resolving to { connected, reason, modelCount, latencyMs }
    var baseUrl = effectiveBaseUrl(id, settings);
    var started = Date.now();
    return (async function () {
      try {
        if (id === 'openrouter') {
          var apiKey = effectiveApiKey(id, settings);
          if (apiKey) {
            var probeRes = await fetch(baseUrl + '/auth/key', {
              headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
            });
            if (!probeRes.ok) throw new Error('rejected');
          }
        }
        var models = await listModels(id, settings);
        var latencyMs = Date.now() - started;
        if (!models || models.length === 0) {
          return { provider: id, connected: false, reason: 'No models.', baseUrl: baseUrl, modelCount: 0, latencyMs: latencyMs };
        }
        return { provider: id, connected: true, reason: 'Connected.', baseUrl: baseUrl, modelCount: models.length, latencyMs: latencyMs };
      } catch (err) {
        return { provider: id, connected: false, reason: (err && err.message) ? err.message : String(err), baseUrl: baseUrl, modelCount: 0, latencyMs: Date.now() - started };
      }
    })();
  }

  function effectiveBaseUrl(id, settings) {
    settings = settings || {};
    if (id === 'ollama') return (settings.ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '');
    if (id === 'openrouter') return 'https://openrouter.ai/api/v1';
    if (id === 'groq') return 'https://api.groq.com/openai/v1';
    if (id === 'gemini') return 'https://generativelanguage.googleapis.com/v1beta/openai';
    if (id === 'custom') return (settings.customBaseUrl || '').replace(/\/+$/, '');
    return '';
  }

  function effectiveApiKey(id, settings) {
    if (id === 'ollama') return '';
    settings = settings || {};
    var stored = (settings.apiKeys && settings.apiKeys[id]) ? String(settings.apiKeys[id]).trim() : '';
    if (stored) return stored;
    return '';
  }

  function listModels(id, settings) {
    // Minimal stub used by the on-device build; real fetching happens in the native layer.
    return Promise.resolve([]);
  }

  // Wire up settings UI handlers.
  document.addEventListener('DOMContentLoaded', function () {
    var saveBtn = $('save-settings');
    if (saveBtn) {
      saveBtn.addEventListener('click', function () {
        var s = loadSettings();
        s.provider = ($('provider') && $('provider').value) || s.provider || 'ollama';
        saveSettings(s);
      });
    }
  });
})();
