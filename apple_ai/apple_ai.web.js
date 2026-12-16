/* Apple AI Web Settings Panel & model switcher for Surge (zero external JS dependencies). */
(() => {
  'use strict';

  const SETTINGS_KEY = 'AppleAISettings';
  const TOKEN_KEY = 'AppleAIWebToken';
  const ENTRY_PATH = '/gateway/oauth/banned';
  const PANEL_PATH = '/apple-ai/';
  const TOKEN_HEADER = 'x-apple-ai-token';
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
  const SECRET_KEYS = new Set(Object.values(PROVIDERS).map((p) => `${p.arg}Key`));
  const EDITABLE_KEYS = [
    'Provider',
    'GrokKey', 'GrokModel',
    'ClaudeKey', 'ClaudeModel',
    'OpenAIKey', 'OpenAIModel',
    'GeminiKey', 'GeminiModel',
    'DeepSeekKey', 'DeepSeekModel',
    'RelayURL', 'RelayKey', 'RelayModel', 'RelayFormat',
    'SystemPrompt', 'ComposePrompt', 'VisionPrompt',
    'MaxTokens', 'Timeout', 'Policy', 'AccountText',
    'EnableChat', 'EnableCompose', 'EnableVision', 'EnableAccount',
  ];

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

  function writeSettings(obj) {
    if (typeof $persistentStore === 'undefined') return;
    $persistentStore.write(JSON.stringify(obj), SETTINGS_KEY);
  }

  function loadArgs() {
    return { ...parseArgument(typeof $argument !== 'undefined' ? $argument : ''), ...readSettings() };
  }

  function maskKey(key) {
    return key.length > 12 ? `${key.slice(0, 4)}…${key.slice(-4)}` : '已填写';
  }

  function randomToken(bytes = 16) {
    let out = '';
    for (let i = 0; i < bytes * 2; i += 1) out += Math.floor(Math.random() * 16).toString(16);
    return out;
  }

  function issueToken() {
    const token = randomToken(16);
    if (typeof $persistentStore !== 'undefined') {
      $persistentStore.write(JSON.stringify({ token, exp: Date.now() + 3600 * 1000 }), TOKEN_KEY);
    }
    return token;
  }

  function checkToken(token) {
    if (!token || typeof $persistentStore === 'undefined') return false;
    try {
      const saved = JSON.parse($persistentStore.read(TOKEN_KEY) || '{}');
      return Boolean(saved.token && saved.token === token && Date.now() < (saved.exp || 0));
    } catch (_) {
      return false;
    }
  }

  function headerOf(headers, target) {
    const lower = target.toLowerCase();
    for (const [k, v] of Object.entries(headers || {})) {
      if (k.toLowerCase() === lower) return String(v ?? '');
    }
    return '';
  }

  function route(url) {
    const m = /^https:\/\/[^/?#]+(\/[^?#]*)(?:\?([^#]*))?/.exec(String(url || ''));
    if (!m) return { kind: 'missing' };
    const [, path, query = ''] = m;
    if (path === ENTRY_PATH) return { kind: 'entry' };
    if (path === PANEL_PATH) return { kind: 'page', token: /(?:^|&)t=([0-9a-f]+)(?:&|$)/.exec(query)?.[1] || '' };
    if (path.startsWith(`${PANEL_PATH}api/`)) return { kind: 'api', action: path.slice(PANEL_PATH.length + 4) };
    return { kind: 'missing' };
  }

  function normalizeRelayURL(raw) {
    const url = String(raw || '').trim().replace(/\/+$/, '');
    if (!url) return '';
    const withScheme = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    return /\/v\d+(?:\/|$)/i.test(withScheme) ? withScheme : `${withScheme}/v1`;
  }

  function resolveEffective(draft = {}) {
    const merged = { ...loadArgs(), ...draft };
    const rawP = String(merged.Provider || 'grok').trim().toLowerCase();
    const name = ALIASES[rawP] || rawP;
    const preset = PROVIDERS[name];
    if (!preset) return { ok: false, error: `不支持的 Provider：${merged.Provider}` };
    const model = merged[`${preset.arg}Model`] || preset.model;
    const key = String(merged[`${preset.arg}Key`] || '').replace(/^Bearer\s+/i, '').trim();
    const baseURL = name === 'relay' ? normalizeRelayURL(merged.RelayURL) : preset.baseURL;
    const format = name === 'relay' && String(merged.RelayFormat || '').toLowerCase() === 'anthropic' ? 'anthropic' : preset.format;
    if (!baseURL) return { ok: false, error: '中转地址（RelayURL）未填写' };
    if (!model) return { ok: false, error: `${preset.label} 模型名称未填写` };
    if (!key && name !== 'relay') return { ok: false, error: `${preset.label} API Key 未填写` };
    return {
      ok: true,
      provider: name,
      label: preset.label,
      format,
      baseURL,
      key,
      model,
      thirdParty: preset.thirdParty === true,
      policy: merged.Policy || undefined,
    };
  }

  function buildAuthHeaders(cfg) {
    const headers = { 'Content-Type': 'application/json', 'User-Agent': 'AppleAI/1.0 (Surge)' };
    if (cfg.format === 'anthropic') {
      headers['anthropic-version'] = ANTHROPIC_VERSION;
      if (cfg.key) {
        headers['x-api-key'] = cfg.key;
        if (cfg.thirdParty) headers.Authorization = `Bearer ${cfg.key}`;
      }
    } else if (cfg.key) {
      headers.Authorization = `Bearer ${cfg.key}`;
    }
    return headers;
  }

  function httpRequest(method, { url, headers, body, timeout = 15, policy }) {
    return new Promise((resolve, reject) => {
      const fn = method === 'GET' ? $httpClient.get : $httpClient.post;
      fn({ url, headers, ...(body ? { body } : {}), timeout, ...(policy ? { policy } : {}) }, (err, resp, data) => {
        if (err) return reject(new Error(String(err)));
        resolve({ status: resp?.status ?? resp?.statusCode ?? 0, body: data || '' });
      });
    });
  }

  function buildView() {
    const args = loadArgs();
    const values = {};
    const secrets = {};
    for (const key of EDITABLE_KEYS) {
      if (SECRET_KEYS.has(key)) {
        const val = String(args[key] || '').replace(/^Bearer\s+/i, '').trim();
        secrets[key] = val ? maskKey(val) : '';
      } else {
        values[key] = args[key] ?? '';
      }
    }
    const rawP = String(args.Provider || 'grok').trim().toLowerCase();
    values.Provider = PROVIDERS[ALIASES[rawP] || rawP] ? (ALIASES[rawP] || rawP) : 'grok';
    return { ok: true, values, secrets, providers: PROVIDERS };
  }

  async function handleApi(action, rawBody) {
    let payload = {};
    try {
      payload = rawBody ? JSON.parse(rawBody) : {};
    } catch (_) {
      return { ok: false, error: '请求体 JSON 格式有误' };
    }

    if (action === 'view') return buildView();

    if (action === 'save') {
      const incoming = payload.values || {};
      const next = { ...readSettings() };
      for (const [k, v] of Object.entries(incoming)) {
        if (!EDITABLE_KEYS.includes(k)) continue;
        const val = String(v ?? '').trim();
        if (SECRET_KEYS.has(k) && val === '') continue;
        next[k] = val;
      }
      writeSettings(next);
      return { ok: true, view: buildView() };
    }

    if (action === 'reset') {
      writeSettings({});
      return { ok: true, view: buildView() };
    }

    if (action === 'models') {
      const cfg = resolveEffective(payload.draft || {});
      if (!cfg.ok) return { ok: false, error: cfg.error };
      const root = cfg.baseURL.replace(/\/+$/, '').replace(/\/(?:chat\/completions|messages)$/, '');
      const url = cfg.format === 'anthropic' ? `${root}/models?limit=1000` : `${root}/models`;
      const res = await httpRequest('GET', { url, headers: buildAuthHeaders(cfg), timeout: 15, policy: cfg.policy });
      if (res.status < 200 || res.status >= 300) return { ok: false, error: `HTTP ${res.status}：${res.body.slice(0, 120)}` };
      const json = JSON.parse(res.body);
      const list = Array.isArray(json) ? json : (json?.data || json?.models || []);
      const models = [...new Set(list.map((x) => (typeof x === 'string' ? x : x?.id || x?.name)).filter(Boolean).map((s) => s.replace(/^models\//, '')))].sort();
      return { ok: true, models };
    }

    if (action === 'test') {
      const cfg = resolveEffective(payload.draft || {});
      if (!cfg.ok) return { ok: false, error: cfg.error };
      const isAnthropic = cfg.format === 'anthropic';
      const url = `${cfg.baseURL.replace(/\/+$/, '')}${isAnthropic ? '/messages' : '/chat/completions'}`;
      const body = JSON.stringify({ model: cfg.model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK' }] });
      const started = Date.now();
      const res = await httpRequest('POST', { url, headers: buildAuthHeaders(cfg), body, timeout: 25, policy: cfg.policy });
      const ms = Date.now() - started;
      if (res.status < 200 || res.status >= 300) return { ok: false, error: `HTTP ${res.status}：${res.body.slice(0, 140)}` };
      return { ok: true, message: `${cfg.label} · ${cfg.model} 连通成功（${ms} ms）` };
    }

    return { ok: false, error: '未知操作' };
  }

  function renderPanelHTML(token) {
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Apple AI 模型设置</title>
<style>
  :root { color-scheme: light dark; --bg:#f4f5f7; --card:#fff; --text:#111; --sub:#666; --line:#e3e5e8; --accent:#007aff; }
  @media (prefers-color-scheme: dark) { :root { --bg:#111315; --card:#1c1f24; --text:#f3f4f6; --sub:#9ca3af; --line:#2d3138; --accent:#3b82f6; } }
  body { margin:0; font:15px/1.5 -apple-system,BlinkMacSystemFont,sans-serif; background:var(--bg); color:var(--text); padding:16px; }
  .wrap { max-width:560px; margin:0 auto; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:16px; margin-bottom:14px; }
  h1 { font-size:20px; margin:0 0 6px; }
  p.sub { margin:0; color:var(--sub); font-size:13px; }
  label { display:block; font-size:13px; font-weight:600; margin:12px 0 6px; }
  select,input,textarea { width:100%; box-sizing:border-box; padding:10px 12px; border:1px solid var(--line); border-radius:10px; background:transparent; color:var(--text); font-size:14px; }
  .row { display:flex; gap:8px; align-items:center; }
  .row > * { flex:1; }
  .row > button { flex:0 0 auto; }
  button { padding:10px 14px; border:0; border-radius:10px; background:var(--accent); color:#fff; font-weight:600; font-size:14px; cursor:pointer; }
  button.sec { background:transparent; color:var(--text); border:1px solid var(--line); }
  .msg { font-size:13px; margin-top:10px; white-space:pre-wrap; }
  .chk { display:flex; align-items:center; gap:8px; margin:8px 0; font-weight:500; }
  .chk input { width:auto; }
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <h1>Apple AI 模型切换</h1>
    <p class="sub">零外部依赖纯 Surge 面板。修改后即时写入本地持久化存储，优先级高于模块参数。</p>
  </div>
  <div class="card">
    <label>当前服务商 (Provider)</label>
    <select id="Provider"></select>
    <label>模型名称 (<span id="modelLabel"></span>)</label>
    <div class="row">
      <input id="ModelInput" placeholder="输入或拉取模型">
      <button type="button" class="sec" id="fetchModelsBtn">拉取列表</button>
    </div>
    <select id="ModelSelect" style="margin-top:8px;display:none;"></select>
    <label>API Key（留空表示保持已保存的值）</label>
    <input id="KeyInput" type="password" placeholder="输入新的 API Key">
    <div id="relayBox" style="display:none;">
      <label>中转地址 (RelayURL)</label>
      <input id="RelayURL" placeholder="https://example.com/v1">
      <label>中转格式 (RelayFormat)</label>
      <select id="RelayFormat"><option value="openai">openai</option><option value="anthropic">anthropic</option></select>
    </div>
    <label>代理策略组 (Policy，留空自动)</label>
    <input id="Policy" placeholder="例如：Proxy">
  </div>
  <div class="card">
    <label>接管开关</label>
    <label class="chk"><input type="checkbox" id="EnableChat"> 接管 Siri 对话</label>
    <label class="chk"><input type="checkbox" id="EnableCompose"> 接管写作工具「撰写」</label>
    <label class="chk"><input type="checkbox" id="EnableVision"> 接管视觉智能（相机识图）</label>
    <label class="chk"><input type="checkbox" id="EnableAccount"> 接管设置页账号名</label>
  </div>
  <div class="row">
    <button type="button" class="sec" id="testBtn">测试连通性</button>
    <button type="button" id="saveBtn">保存设置</button>
    <button type="button" class="sec" id="resetBtn">重置</button>
  </div>
  <div class="msg" id="status"></div>
</div>
<script>
const TOKEN = ${JSON.stringify(token)};
let state = { values: {}, secrets: {}, providers: {} };
const $ = (id) => document.getElementById(id);
const setStatus = (t) => { $('status').textContent = t; };

async function api(action, body = {}) {
  const res = await fetch('/apple-ai/api/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-apple-ai-token': TOKEN },
    body: JSON.stringify(body),
  });
  return res.json();
}

function currentPreset() {
  const p = $('Provider').value || 'grok';
  return { id: p, ...(state.providers[p] || {}) };
}

function syncFields() {
  const p = currentPreset();
  const arg = p.arg || 'Grok';
  $('modelLabel').textContent = arg + 'Model';
  $('ModelInput').value = state.values[arg + 'Model'] || p.model || '';
  $('KeyInput').value = '';
  $('KeyInput').placeholder = state.secrets[arg + 'Key'] ? ('已配置：' + state.secrets[arg + 'Key']) : '未配置，请输入 API Key';
  $('relayBox').style.display = p.id === 'relay' ? 'block' : 'none';
  $('ModelSelect').style.display = 'none';
}

function collectDraft() {
  const p = currentPreset();
  const arg = p.arg || 'Grok';
  const draft = {
    Provider: p.id,
    [arg + 'Model']: $('ModelInput').value.trim(),
    RelayURL: $('RelayURL').value.trim(),
    RelayFormat: $('RelayFormat').value,
    Policy: $('Policy').value.trim(),
    EnableChat: $('EnableChat').checked ? '1' : '0',
    EnableCompose: $('EnableCompose').checked ? '1' : '0',
    EnableVision: $('EnableVision').checked ? '1' : '0',
    EnableAccount: $('EnableAccount').checked ? '1' : '0',
  };
  if ($('KeyInput').value.trim()) draft[arg + 'Key'] = $('KeyInput').value.trim();
  return draft;
}

async function init() {
  const data = await api('view');
  if (!data.ok) return setStatus(data.error || '加载失败');
  state = data;
  const sel = $('Provider');
  sel.innerHTML = Object.entries(data.providers).map(([id, info]) => '<option value="' + id + '">' + info.label + ' (' + id + ')</option>').join('');
  sel.value = data.values.Provider || 'grok';
  $('RelayURL').value = data.values.RelayURL || '';
  $('RelayFormat').value = data.values.RelayFormat || 'openai';
  $('Policy').value = data.values.Policy || '';
  $('EnableChat').checked = data.values.EnableChat !== '0';
  $('EnableCompose').checked = data.values.EnableCompose !== '0';
  $('EnableVision').checked = data.values.EnableVision !== '0';
  $('EnableAccount').checked = data.values.EnableAccount !== '0';
  syncFields();
}

$('Provider').onchange = syncFields;
$('ModelSelect').onchange = () => { if ($('ModelSelect').value) $('ModelInput').value = $('ModelSelect').value; };

$('fetchModelsBtn').onclick = async () => {
  setStatus('正在拉取模型列表...');
  const res = await api('models', { draft: collectDraft() });
  if (!res.ok) return setStatus('拉取失败：' + res.error);
  const sel = $('ModelSelect');
  sel.innerHTML = '<option value="">-- 选择模型 (' + res.models.length + ') --</option>' + res.models.map((m) => '<option value="' + m + '">' + m + '</option>').join('');
  sel.style.display = 'block';
  setStatus('已拉取 ' + res.models.length + ' 个模型');
};

$('testBtn').onclick = async () => {
  setStatus('正在测试连通性...');
  const res = await api('test', { draft: collectDraft() });
  setStatus(res.ok ? res.message : ('测试失败：' + res.error));
};

$('saveBtn').onclick = async () => {
  const res = await api('save', { values: collectDraft() });
  if (!res.ok) return setStatus('保存失败：' + res.error);
  state = res.view;
  syncFields();
  setStatus('已保存，立即生效');
};

$('resetBtn').onclick = async () => {
  const res = await api('reset');
  if (!res.ok) return setStatus('重置失败：' + res.error);
  await init();
  setStatus('已重置为模块参数默认值');
};

init();
</script>
</body>
</html>`;
  }

  async function run() {
    if (typeof $request === 'undefined' || typeof $done === 'undefined') return;
    const target = route($request.url);
    const json = (status, data) => ({
      response: { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(data) },
    });
    const html = (status, body) => ({
      response: { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body },
    });

    if (target.kind === 'entry') {
      return $done({ response: { status: 302, headers: { Location: `https://oauth2-open.qianwen.com${PANEL_PATH}?t=${issueToken()}`, 'Cache-Control': 'no-store' }, body: '' } });
    }
    if (target.kind === 'page') {
      if (!checkToken(target.token)) return $done(html(403, '<h3>链接已过期，请回到 iOS 设置 > 千问 > 反馈与申诉 重新打开。</h3>'));
      return $done(html(200, renderPanelHTML(target.token)));
    }
    if (target.kind === 'api') {
      if ($request.method !== 'POST') return $done(json(405, { ok: false, error: '仅支持 POST' }));
      const site = headerOf($request.headers, 'sec-fetch-site');
      if (site && site !== 'same-origin') return $done(json(403, { ok: false, error: '禁止跨站调用' }));
      if (!checkToken(headerOf($request.headers, TOKEN_HEADER))) return $done(json(401, { ok: false, error: '令牌已过期，请重新打开面板' }));
      try {
        return $done(json(200, await handleApi(target.action, $request.body)));
      } catch (err) {
        return $done(json(500, { ok: false, error: err?.message || String(err) }));
      }
    }
    $done(json(404, { ok: false, error: 'Not Found' }));
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { route, resolveEffective };
  } else {
    run();
  }
})();
