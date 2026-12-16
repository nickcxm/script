/* Apple AI account name override for iOS Settings -> Qwen -> Account (zero external JS dependencies). */
(() => {
  'use strict';

  const SETTINGS_KEY = 'AppleAISettings';
  const SEPARATOR = ' · ';
  const PROVIDERS = {
    grok: { label: 'Grok', arg: 'Grok', model: 'grok-4.7' },
    claude: { label: 'Claude', arg: 'Claude', model: 'claude-sonnet-5-5' },
    openai: { label: 'GPT', arg: 'OpenAI', model: 'gpt-6-luna' },
    gemini: { label: 'Gemini', arg: 'Gemini', model: 'gemini-3.5-flash-lite' },
    deepseek: { label: 'DeepSeek', arg: 'DeepSeek', model: 'deepseek-flash' },
    relay: { label: '中转', arg: 'Relay', model: '' },
  };
  const ALIASES = { xai: 'grok', anthropic: 'claude', gpt: 'openai', chatgpt: 'openai', google: 'gemini', custom: 'relay', 中转: 'relay' };

  function cleanArg(v) {
    const t = String(v ?? '').trim().replace(/^"([\s\S]*)"$/, '$1').trim();
    return /^\{\{\{.*\}\}\}$/.test(t) ? '' : t;
  }

  function parseArgument(raw) {
    if (raw && typeof raw === 'object') return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, cleanArg(v)]));
    const text = typeof raw === 'string' ? raw : '';
    const out = {};
    const pair = /(?:^|&)([A-Za-z_][A-Za-z0-9_]*)="([\s\S]*?)"(?=&[A-Za-z_][A-Za-z0-9_]*="|$)/g;
    for (const m of text.matchAll(pair)) out[m[1]] = cleanArg(m[2]);
    return out;
  }

  function readSettings() {
    if (typeof $persistentStore === 'undefined') return {};
    try {
      const raw = $persistentStore.read(SETTINGS_KEY);
      const obj = raw ? JSON.parse(raw) : {};
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch (_) {
      return {};
    }
  }

  function renderAccountName(template, values) {
    return String(template || '{provider} · {model}')
      .split(SEPARATOR)
      .map((seg) => {
        let empty = false;
        const text = seg.replace(/\{(\w+)\}/g, (_, k) => {
          const val = values[k] ?? '';
          if (!val) empty = true;
          return val;
        });
        return empty ? '' : text.trim();
      })
      .filter(Boolean)
      .join(SEPARATOR);
  }

  function accountId(headers) {
    try {
      const entry = Object.entries(headers || {}).find(([k]) => k.toLowerCase() === 'authorization');
      const payload = String(entry?.[1] || '').split(' ').pop().split('.')[1];
      if (!payload) return '0';
      const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
      const json = JSON.parse(decodeURIComponent(escape(atob(b64))));
      return json?.sub ? String(json.sub) : '0';
    } catch (_) {
      return '0';
    }
  }

  function isConfigured(args) {
    const rawProvider = String(args.Provider || 'grok').trim().toLowerCase();
    const name = ALIASES[rawProvider] || rawProvider;
    const preset = PROVIDERS[name];
    if (!preset) return null;
    const model = args[`${preset.arg}Model`] || preset.model;
    const key = String(args[`${preset.arg}Key`] || '').replace(/^Bearer\s+/i, '').trim();
    if (!model) return null;
    if (name === 'relay') {
      return String(args.RelayURL || '').trim() ? { preset, model } : null;
    }
    return key ? { preset, model } : null;
  }

  function run() {
    if (typeof $request === 'undefined' || typeof $done === 'undefined') return;
    try {
      const args = { ...parseArgument(typeof $argument !== 'undefined' ? $argument : ''), ...readSettings() };
      if (args.EnableAccount === '0') return $done({});
      const resolved = isConfigured(args);
      if (!resolved) return $done({});
      const { preset, model } = resolved;
      const display = renderAccountName(args.AccountText || '{provider} · {model}', { provider: preset.label, model }) || preset.label;
      $done({
        response: {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ id: accountId($request.headers), name: display }),
        },
      });
    } catch (_) {
      $done({});
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { renderAccountName, accountId, isConfigured };
  } else {
    run();
  }
})();
