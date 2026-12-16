/* Apple AI Surge Panel connectivity test (zero external JS dependencies). */
(() => {
  'use strict';

  const SETTINGS_KEY = 'AppleAISettings';
  const ANTHROPIC_VERSION = '2023-06-01';
  const PROVIDERS = {
    grok: { label: 'Grok', arg: 'Grok', format: 'openai', baseURL: 'https://api.x.ai/v1', model: 'grok-4.7' },
    claude: { label: 'Claude', arg: 'Claude', format: 'anthropic', baseURL: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5' },
    openai: { label: 'GPT', arg: 'OpenAI', format: 'openai', baseURL: 'https://api.openai.com/v1', model: 'gpt-6-luna' },
    gemini: { label: 'Gemini', arg: 'Gemini', format: 'openai', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash-lite' },
    deepseek: { label: 'DeepSeek', arg: 'DeepSeek', format: 'openai', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
    relay: { label: '中转', arg: 'Relay', format: 'openai', baseURL: '', model: '', thirdParty: true },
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

  function normalizeRelayURL(raw) {
    const url = String(raw || '').trim().replace(/\/+$/, '');
    if (!url) return '';
    const withScheme = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    return /\/v\d+(?:\/|$)/i.test(withScheme) ? withScheme : `${withScheme}/v1`;
  }

  function run() {
    if (typeof $done === 'undefined') return;
    const args = { ...parseArgument(typeof $argument !== 'undefined' ? $argument : ''), ...readSettings() };
    const rawProvider = String(args.Provider || 'grok').trim().toLowerCase();
    const name = ALIASES[rawProvider] || rawProvider;
    const preset = PROVIDERS[name];
    if (!preset) {
      return $done({ title: 'Apple AI · 未配置', content: `不支持的 Provider：${args.Provider}`, style: 'error' });
    }
    const model = args[`${preset.arg}Model`] || preset.model;
    const key = String(args[`${preset.arg}Key`] || '').replace(/^Bearer\s+/i, '').trim();
    const baseURL = name === 'relay' ? normalizeRelayURL(args.RelayURL) : preset.baseURL;
    const format = name === 'relay' && String(args.RelayFormat || '').toLowerCase() === 'anthropic' ? 'anthropic' : preset.format;

    if (!baseURL || !model || (!key && name !== 'relay')) {
      return $done({
        title: `Apple AI · ${preset.label}`,
        content: `配置不完整：请检查模型名、地址或密钥（当前模型：${model || '未填'}）`,
        style: 'info',
      });
    }

    const isAnthropic = format === 'anthropic';
    const url = `${baseURL.replace(/\/+$/, '')}${isAnthropic ? '/messages' : '/chat/completions'}`;
    const headers = { 'Content-Type': 'application/json', 'User-Agent': 'AppleAI/1.0 (Surge)' };
    if (isAnthropic) {
      headers['anthropic-version'] = ANTHROPIC_VERSION;
      if (key) {
        headers['x-api-key'] = key;
        if (preset.thirdParty) headers.Authorization = `Bearer ${key}`;
      }
    } else if (key) {
      headers.Authorization = `Bearer ${key}`;
    }

    const body = JSON.stringify(
      isAnthropic
        ? { model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK' }] }
        : { model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK' }] }
    );

    const started = Date.now();
    $httpClient.post(
      { url, headers, body, timeout: 15, ...(args.Policy ? { policy: args.Policy } : {}) },
      (error, response, data) => {
        const ms = Date.now() - started;
        const status = response?.status ?? response?.statusCode ?? 0;
        if (error || status < 200 || status >= 300) {
          return $done({
            title: `Apple AI · ${preset.label} 异常`,
            content: `模型：${model}\n状态：${error ? String(error) : `HTTP ${status}`}\n${String(data || '').slice(0, 120)}`,
            style: 'error',
          });
        }
        $done({
          title: `Apple AI · ${preset.label} 正常`,
          content: `当前模型：${model}\n响应耗时：${ms} ms`,
          style: 'good',
        });
      }
    );
  }

  run();
})();
