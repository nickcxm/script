/* Apple AI request handler for Surge (zero external JS dependencies). */
(() => {
  'use strict';

  const SETTINGS_KEY = 'AppleAISettings';
  const SESSIONS_KEY = 'AppleAISessions';
  const MAX_SESSIONS = 12;
  const SESSION_TTL_MS = 30 * 60 * 1000;
  const ANTHROPIC_VERSION = '2023-06-01';
  const ANTHROPIC_DEFAULT_MAX_TOKENS = 16000;
  const USER_AGENT = 'AppleAI/1.0 (Surge)';
  const FALLBACK_SITE = 'https://m.qianwen.com/';
  const SIRI_MODEL_ID = 'qwenapp-apple-tqa';
  const SIRI_VISION_MODEL_ID = 'qwenapp-apple-vqa-siri';
  const IMAGE_NOTICE = '[图片：当前模型不支持识图，看不到图片内容]';
  const IMAGE_GONE = '[图片：之前发送过一张图片，现在没有保留]';
  const SSE_HEADERS = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' };
  const TIMEOUT = { default: 60, min: 10, max: 110 };

  const PROVIDERS = {
    grok: {
      label: 'Grok',
      arg: 'Grok',
      format: 'openai',
      baseURL: 'https://api.x.ai/v1',
      model: 'grok-4.7',
      vision: true,
      body: (model) => (/^grok-4\.[3-7]$/i.test(model) ? { reasoning_effort: 'low' } : {}),
      site: 'https://grok.com',
      maxTokensField: 'max_completion_tokens',
    },
    claude: {
      label: 'Claude',
      arg: 'Claude',
      format: 'anthropic',
      baseURL: 'https://api.anthropic.com/v1',
      model: 'claude-sonnet-5-5',
      vision: true,
      site: 'https://claude.ai',
    },
    openai: {
      label: 'GPT',
      arg: 'OpenAI',
      format: 'openai',
      baseURL: 'https://api.openai.com/v1',
      model: 'gpt-6-luna',
      vision: true,
      body: (model) => (/^gpt-6-luna$/i.test(model) ? { reasoning_effort: 'none' } : {}),
      site: 'https://chatgpt.com',
      maxTokensField: 'max_completion_tokens',
    },
    gemini: {
      label: 'Gemini',
      arg: 'Gemini',
      format: 'openai',
      baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-3.5-flash-lite',
      vision: true,
      site: 'https://gemini.google.com',
    },
    deepseek: {
      label: 'DeepSeek',
      arg: 'DeepSeek',
      format: 'openai',
      baseURL: 'https://api.deepseek.com/v1',
      model: 'deepseek-flash',
      vision: true,
      textOnly: /^deepseek-v4-pro/i,
      body: () => ({ thinking: { type: 'disabled' } }),
      site: 'https://chat.deepseek.com',
    },
    relay: {
      label: '中转',
      arg: 'Relay',
      format: 'openai',
      baseURL: '',
      model: '',
      vision: true,
      site: '',
      thirdParty: true,
    },
  };

  const ALIASES = {
    xai: 'grok',
    anthropic: 'claude',
    gpt: 'openai',
    chatgpt: 'openai',
    google: 'gemini',
    custom: 'relay',
    中转: 'relay',
  };

  const DEFAULT_SYSTEM_PROMPT = [
    '你是 iPhone 上 Siri 背后的智能助手。用户用什么语言提问就用什么语言回答，直接给出结果，不要寒暄和自我介绍。',
    '回答排版简洁，不要使用 emoji。',
    '写作类请求（小说、文章、文案等）直接写出完整内容，不要先反问需求。',
    '用户是对 Siri 说「问千问」「让千问……」「帮我问千问……」这类话来唤起你的。这只是唤起方式，请忽略这些说法，直接回答问题本身。',
    '回答日期、星期、时间、节日、农历之类的问题时，以系统提示最后给出的「当前时间」为准。',
    '如果用户消息里出现「[图片：…]」这样的占位说明，说明你看不到图片，请如实告诉用户，不要编造图片内容。',
  ].join('\n');

  const DEFAULT_COMPOSE_PROMPT = [
    '你是写作助手，帮用户写文字、改文字。用户会说想写什么，或者给出一段文字并说明怎么改。',
    '直接给出完整的成品，不要寒暄，不要解释你做了什么，不要在前后加说明。',
    '用户用什么语言提要求，就用什么语言写；用户指定了语言的除外。',
    '用纯文本写，不要使用 Markdown 的标题和加粗，需要列表时用数字或短横线开头，除非用户明确要求；不要使用 emoji。',
  ].join('\n');

  const COMPOSE_FORMAT = [
    '回答的格式：先写正文；正文写完后，另起一行只写 @@@，再写 3 行，每行一条后续修改建议。',
    '修改建议是用户可能想接着提的要求，每条不超过 15 个字，不要编号，和正文用同一种语言。',
    '除了正文、@@@ 和这 3 行建议，不要写别的内容。',
  ].join('\n');

  const DEFAULT_VISION_PROMPT = [
    '你是 iPhone 视觉智能背后的助手。用户用相机对着某样东西拍了一张照片，通常不会再说话。',
    '先说明图里主要是什么；认得出具体的物品、商品、地点、动植物、作品，就给出名称，再补几条有用的信息。',
    '图里有文字就读出来；是外文的，附上中文翻译。',
    '回答简洁，分成短段落。不要寒暄，不要使用 emoji。看不清或无法确定时如实说明。',
  ].join('\n');

  const DEFAULT_REFINEMENTS = ['改成更简短的版本', '换成更正式的语气', '换成更口语化的语气'];
  const BLANK_REFINEMENTS = ['', '', ''];

  const LOG_LEVELS = { OFF: 0, ERROR: 1, WARN: 2, INFO: 3, DEBUG: 4 };
  let currentLogLevel = LOG_LEVELS.WARN;
  function setLogLevel(level) {
    const key = String(level || 'WARN').trim().toUpperCase();
    currentLogLevel = key in LOG_LEVELS ? LOG_LEVELS[key] : LOG_LEVELS.WARN;
  }
  const log = {
    error: (...a) => currentLogLevel >= LOG_LEVELS.ERROR && console.log('[AppleAI][ERROR] ' + a.join(' ')),
    warn: (...a) => currentLogLevel >= LOG_LEVELS.WARN && console.log('[AppleAI][WARN] ' + a.join(' ')),
    info: (...a) => currentLogLevel >= LOG_LEVELS.INFO && console.log('[AppleAI][INFO] ' + a.join(' ')),
    debug: (...a) => currentLogLevel >= LOG_LEVELS.DEBUG && console.log('[AppleAI][DEBUG] ' + a.join(' ')),
  };

  function cleanArg(value) {
    const text = String(value ?? '').trim().replace(/^"([\s\S]*)"$/, '$1').trim();
    return /^\{\{\{.*\}\}\}$/.test(text) ? '' : text;
  }

  function parseArgument(raw) {
    if (raw && typeof raw === 'object') {
      return Object.fromEntries(
        Object.entries(raw).map(([k, v]) => [k, cleanArg(typeof v === 'boolean' ? Number(v) : v)])
      );
    }
    const text = typeof raw === 'string' ? raw : '';
    if (text.trimStart().startsWith('{')) {
      try {
        const obj = JSON.parse(text);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          return Object.fromEntries(
            Object.entries(obj).map(([k, v]) => [k, cleanArg(typeof v === 'boolean' ? Number(v) : v)])
          );
        }
      } catch (_) {}
    }
    const result = {};
    const pair = /(?:^|&)([A-Za-z_][A-Za-z0-9_]*)="([\s\S]*?)"(?=&[A-Za-z_][A-Za-z0-9_]*="|$)/g;
    for (const m of text.matchAll(pair)) result[m[1]] = cleanArg(m[2]);
    if (text && Object.keys(result).length === 0) {
      for (const part of text.split('&')) {
        const idx = part.indexOf('=');
        if (idx > 0) result[part.slice(0, idx).trim()] = cleanArg(part.slice(idx + 1));
      }
    }
    return result;
  }

  function readSettings() {
    if (typeof $persistentStore === 'undefined') return {};
    try {
      const raw = $persistentStore.read(SETTINGS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'string'));
    } catch (_) {
      return {};
    }
  }

  function loadArgs(rawArg = typeof $argument !== 'undefined' ? $argument : '') {
    return { ...parseArgument(rawArg), ...readSettings() };
  }

  function normalizeRelayURL(raw) {
    const url = String(raw || '').trim().replace(/\/+$/, '');
    if (!url) return '';
    const withScheme = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    if (!/^https?:\/\/[^/]+/i.test(withScheme)) return '';
    return /\/v\d+(?:\/|$)/i.test(withScheme) || /\/(?:chat\/completions|messages|responses)$/i.test(withScheme)
      ? withScheme
      : `${withScheme}/v1`;
  }

  function resolveProviderName(value) {
    const name = String(value ?? '').trim().toLowerCase();
    const resolved = Object.prototype.hasOwnProperty.call(ALIASES, name) ? ALIASES[name] : name;
    return Object.prototype.hasOwnProperty.call(PROVIDERS, resolved) ? resolved : null;
  }

  function resolveConfig(args) {
    const text = (k) => args[k] ?? '';
    const name = resolveProviderName(text('Provider') || 'grok');
    if (!name) return { ok: false, error: `Provider 不支持（${text('Provider')}），可选：${Object.keys(PROVIDERS).join('、')}` };
    const preset = PROVIDERS[name];
    const model = text(`${preset.arg}Model`) || preset.model;
    const key = text(`${preset.arg}Key`).replace(/^Bearer\s+/i, '').trim();
    const failed = (error) => ({ ok: false, error, provider: name, label: preset.label, model });
    let baseURL = preset.baseURL;
    let format = preset.format;
    if (name === 'relay') {
      baseURL = normalizeRelayURL(text('RelayURL'));
      if (!baseURL) return failed('中转地址（RelayURL）未填写或格式不正确。');
      const rawFmt = text('RelayFormat').toLowerCase() || 'openai';
      if (!['openai', 'anthropic', 'claude'].includes(rawFmt)) return failed(`RelayFormat 仅支持 openai 或 anthropic（当前：${rawFmt}）。`);
      format = rawFmt === 'openai' ? 'openai' : 'anthropic';
    }
    if (!model) return failed(`${preset.label} 的模型名称（${preset.arg}Model）未填写。`);
    if (!key && name !== 'relay') return failed(`${preset.label} 的密钥（${preset.arg}Key）未填写。`);
    const maxTokens = Number.parseInt(text('MaxTokens'), 10);
    const body = preset.body ? preset.body(model) : {};
    return {
      ok: true,
      provider: name,
      label: preset.label,
      format,
      baseURL,
      key,
      model,
      vision: preset.vision && !(preset.textOnly && preset.textOnly.test(model)),
      site: name === 'relay' ? (/^https?:\/\/[^/]+/i.exec(baseURL)?.[0] ?? '') : preset.site,
      maxTokensField: preset.maxTokensField || 'max_tokens',
      thirdParty: preset.thirdParty === true,
      body,
      maxTokens: maxTokens > 0 ? maxTokens : undefined,
      timeout: Math.min(TIMEOUT.max, Math.max(TIMEOUT.min, Number.parseInt(text('Timeout'), 10) || TIMEOUT.default)),
      policy: text('Policy') || undefined,
      system: text('SystemPrompt') || DEFAULT_SYSTEM_PROMPT,
      composePrompt: text('ComposePrompt') || DEFAULT_COMPOSE_PROMPT,
      visionPrompt: text('VisionPrompt') || DEFAULT_VISION_PROMPT,
    };
  }

  function headerOf(headers, target) {
    if (!headers || typeof headers !== 'object') return '';
    const lower = target.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return String(v ?? '');
    }
    return '';
  }

  function identifyFeature(userAgent, body) {
    const agent = String(userAgent ?? '').trim();
    if (/^VisualIntelligence\b/i.test(agent)) return 'vision';
    if (/^WritingTools\b/i.test(agent)) return 'compose';
    if (/^Siri\b/i.test(agent)) return 'chat';
    const group = String(body?.configuration?.response_configuration_group_id ?? '');
    if (/visualintelligence/i.test(group)) return 'vision';
    if (/^compose/i.test(group)) return 'compose';
    return 'chat';
  }

  function isEnabled(args, feature) {
    const map = { chat: 'EnableChat', compose: 'EnableCompose', vision: 'EnableVision', account: 'EnableAccount' };
    const key = map[feature];
    return key ? args[key] !== '0' : true;
  }

  function detectRequest(body) {
    const key = body?.response_format?.json_schema?.content_property;
    const group = String(body?.configuration?.response_configuration_group_id ?? '');
    const compose = /^compose/i.test(group) || (typeof key === 'string' && key !== '' && key !== 'content');
    return { mode: compose ? 'compose' : 'chat', contentKey: typeof key === 'string' && key ? key : compose ? 'body' : 'content' };
  }

  function cleanSpeech(text) {
    const names = '通义千问|千问|Qwen';
    const wake = /^\s*(?:嘿|hey|hi)\s*siri[,，、\s]*/i;
    const routeVerb = new RegExp(
      `^(?:帮我|帮忙|麻烦|请|替我|给我|你)?(?:去|来)?(?:问问|问一下|问下|问|请教|询问|告诉|让|叫|请|用|找|跟|对)\\s*(?:${names})(?:大模型)?(?:一下|下|吧|呀|啊)?[,，、:：\\s]*(?:帮我|给我|替我|来|去)?\\s*`,
      'i'
    );
    const routeName = new RegExp(`^(?:${names})(?:大模型)?(?:[,，、:：]\\s*|(?:帮我|帮忙|给我|替我)\\s*[,，、:：]?\\s*)`, 'i');
    const noWake = String(text || '').replace(wake, '').trimStart();
    const route = routeVerb.exec(noWake) || routeName.exec(noWake);
    return (route ? noWake.slice(route[0].length) : noWake).trim() || noWake.trim() || String(text || '').trim();
  }

  function unwrapReply(text) {
    if (!String(text).trimStart().startsWith('{')) return text;
    try {
      const json = JSON.parse(text);
      const ours = typeof json?.body === 'string'
        ? Array.isArray(json.refinements)
        : typeof json?.content === 'string' && (Array.isArray(json.suggestions) || typeof json.summary === 'string');
      return ours ? (json.body ?? json.content) : text;
    } catch (_) {
      return text;
    }
  }

  function parseSiriRequest(body, { clean = true } = {}) {
    const messages = [];
    for (const item of Array.isArray(body?.input) ? body.input : []) {
      if (item?.type !== 'message' || !item.message) continue;
      const { role, content } = item.message;
      const parts = [];
      const list = typeof content === 'string' ? [{ text: content }] : Array.isArray(content) ? content : [];
      for (const part of list) {
        if (part?.type === 'image_url' && typeof part.image_url?.url === 'string') {
          const m = /^data:([^;,]+);base64,([\s\S]*)$/.exec(part.image_url.url);
          if (m) parts.push({ type: 'image', mime: m[1], data: m[2] });
        } else if (typeof part?.text === 'string' && part.text.trim()) {
          const value = role === 'assistant' ? unwrapReply(part.text) : clean ? cleanSpeech(part.text) : part.text;
          if (value.trim()) parts.push({ type: 'text', text: value });
        }
      }
      if (parts.length) messages.push({ role: role === 'assistant' ? 'assistant' : 'user', parts });
    }
    return messages;
  }

  function stripImages(messages, notice = IMAGE_NOTICE) {
    return messages.map((m) => ({
      ...m,
      parts: m.parts.map((p) => (p.type === 'image' ? { type: 'text', text: notice } : p)),
    }));
  }

  function sessionIdOf(url) {
    return /\/v1\/sessions\/([^/?#]+)\/responses(?:[?#]|$)/.exec(String(url ?? ''))?.[1] ?? '';
  }

  function readSessions() {
    if (typeof $persistentStore === 'undefined') return {};
    try {
      const raw = $persistentStore.read(SESSIONS_KEY);
      const obj = raw ? JSON.parse(raw) : {};
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch (_) {
      return {};
    }
  }

  function recallConversation(id) {
    const all = readSessions();
    const item = all[id];
    if (!item || Date.now() - (item.updatedAt || 0) > SESSION_TTL_MS) return [];
    return Array.isArray(item.messages) ? item.messages : [];
  }

  function rememberConversation(id, messages) {
    if (typeof $persistentStore === 'undefined' || !id) return;
    const all = readSessions();
    const now = Date.now();
    all[id] = { updatedAt: now, messages: messages.slice(-16) };
    const entries = Object.entries(all)
      .filter(([, v]) => now - (v?.updatedAt || 0) <= SESSION_TTL_MS)
      .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
      .slice(0, MAX_SESSIONS);
    $persistentStore.write(JSON.stringify(Object.fromEntries(entries)), SESSIONS_KEY);
  }

  function splitCompose(raw) {
    const divider = /^[\s*_`>-]*@{3,}[\s*_`-]*$/;
    const lines = String(raw || '').trim().split(/\r?\n/);
    const at = lines.findLastIndex((l) => divider.test(l));
    if (at < 0) return { body: lines.join('\n').trim(), refinements: [...DEFAULT_REFINEMENTS] };
    const cleaned = lines
      .slice(at + 1)
      .map((l) => l.trim().replace(/^[-*>•·–—「“"'\s\d.)、）．]+/, '').replace(/[」”"'\s]+$/, '').slice(0, 30))
      .filter(Boolean);
    const refinements = [...new Set(cleaned)].slice(0, 3);
    for (const fb of DEFAULT_REFINEMENTS) {
      if (refinements.length < 3 && !refinements.includes(fb)) refinements.push(fb);
    }
    return { body: lines.slice(0, at).join('\n').trim(), refinements };
  }

  function randomHex(len) {
    let out = '';
    while (out.length < len) out += Math.floor(Math.random() * 16).toString(16);
    return out;
  }

  function randomUUID() {
    return `${randomHex(8)}-${randomHex(4)}-4${randomHex(3)}-${(8 + Math.floor(Math.random() * 4)).toString(16)}${randomHex(3)}-${randomHex(12)}`;
  }

  function newSessionId() {
    return `sess_${randomUUID()}`;
  }

  const E = {
    sessionCreated: 'session.created',
    responseCreated: 'session.response.created',
    choiceAdded: 'session.response.choices[].added',
    itemAdded: 'session.response.choices[].items[].added',
    contentAdded: 'session.response.choices[].items[].message.content[].added',
    delta: 'session.response.choices[].items[].message.content[].text.value.delta',
    valueDone: 'session.response.choices[].items[].message.content[].text.value.done',
    contentDone: 'session.response.choices[].items[].message.content[].done',
    itemDone: 'session.response.choices[].items[].done',
    choiceCompleted: 'session.response.choices[].completed',
    choiceDone: 'session.response.choices[].done',
    responseDone: 'session.response.done',
  };

  const frame = (name, payload) => `event: ${name}\ndata: ${JSON.stringify({ [name]: payload, type: name })}\n\n`;
  const escapeInner = (text) => JSON.stringify(text).slice(1, -1);
  const textContent = (value) => ({ text: { annotations: [], value }, type: 'text' });
  const messageItem = (content) => ({ type: 'message', message: { role: 'assistant', content } });

  function splitText(text, size) {
    const chars = Array.from(String(text || ''));
    const chunks = [];
    for (let i = 0; i < chars.length; i += size) chunks.push(chars.slice(i, i + size).join(''));
    return chunks.length ? chunks : [''];
  }

  function buildSSEEnvelope({ continueUrl, session }) {
    const sessionId = session?.id || newSessionId();
    const responseId = `resp_${randomUUID().replaceAll('-', '')}`;
    const choiceId = `choice_${randomUUID()}`;
    const nowSec = () => Math.floor(Date.now() / 1000);
    const createdAt = nowSec();
    const created = session?.resumed
      ? ''
      : frame(E.sessionCreated, {
          expires_at: createdAt + 600,
          expires_after: { seconds: 600, anchor: 'last_active_at' },
          last_active_at: createdAt,
          created_at: createdAt,
          id: sessionId,
          object: 'session',
        });
    const opening =
      created +
      frame(E.responseCreated, { notices: [], session_id: sessionId, created_at: createdAt, model: SIRI_MODEL_ID, id: responseId, choices: [], object: 'session.response' }) +
      frame(E.choiceAdded, { index: 0, choice: { output: [], id: choiceId, continue_url: continueUrl, status: 'incomplete' } });
    const closing = (output, model) => {
      const completed = { output, moderation: [], id: choiceId, continue_url: continueUrl, status: 'completed' };
      return (
        frame(E.choiceCompleted, { index: 0, choice: completed }) +
        frame(E.choiceDone, { index: 0, choice: completed }) +
        frame(E.responseDone, { notices: [], session_id: sessionId, created_at: nowSec(), model, id: responseId, choices: [completed], object: 'session.response' })
      );
    };
    return { opening, closing };
  }

  function buildSiriSSE({ text, contentKey, members, continueUrl, model = SIRI_MODEL_ID, session, chunkSize = 40 }) {
    const shell = buildSSEEnvelope({ continueUrl, session });
    const full = `{"${contentKey}":${JSON.stringify(text)}${members}}`;
    const head = `{"${contentKey}":"`;
    const tail = `"${members}}`;
    const deltaFrame = (delta) => frame(E.delta, { item_index: 0, choice_index: 0, content_index: 0, delta });
    const chunks = splitText(text, chunkSize);
    const middle = chunks
      .map((chunk, i) => deltaFrame((i === 0 ? head : '') + escapeInner(chunk)))
      .join('');
    return (
      shell.opening +
      frame(E.itemAdded, { choice_index: 0, item: messageItem([]), index: 0 }) +
      frame(E.contentAdded, { item_index: 0, choice_index: 0, index: 0, content: textContent('') }) +
      middle +
      deltaFrame(tail) +
      frame(E.valueDone, { item_index: 0, choice_index: 0, content_index: 0, value: full }) +
      frame(E.contentDone, { item_index: 0, choice_index: 0, index: 0, content: textContent(full) }) +
      frame(E.itemDone, { choice_index: 0, item: messageItem([textContent(full)]), index: 0 }) +
      shell.closing([messageItem([textContent(full)])], model)
    );
  }

  function buildSiriBody({ text, continueUrl, summary, model = SIRI_MODEL_ID, session }) {
    return buildSiriSSE({
      text,
      contentKey: 'content',
      members: `, "suggestions":["","",""], "summary":${JSON.stringify(summary || '对话')}`,
      continueUrl,
      model,
      session,
    });
  }

  function buildComposeBody({ text, refinements, continueUrl, contentKey = 'body', session }) {
    return buildSiriSSE({
      text,
      contentKey,
      members: `, "refinements":[${refinements.map((r) => JSON.stringify(r)).join(', ')}]`,
      continueUrl,
      model: SIRI_MODEL_ID,
      session,
    });
  }

  function httpPost({ url, headers, body, timeout, policy }) {
    return new Promise((resolve, reject) => {
      $httpClient.post(
        { url, headers, body, timeout, ...(policy ? { policy } : {}) },
        (error, response, data) => {
          if (error) return reject(new Error(typeof error === 'string' ? error : error?.message || String(error)));
          resolve({ status: response?.status ?? response?.statusCode ?? 0, headers: response?.headers || {}, body: data || '' });
        }
      );
    });
  }

  function endpoint(baseURL, path) {
    const base = baseURL.trim().replace(/\/+$/, '');
    return base.endsWith(path) ? base : `${base}${path}`;
  }

  function errorMessage(body) {
    try {
      const json = JSON.parse(body);
      return json?.error?.message || json?.message || json?.detail || String(body).slice(0, 160);
    } catch (_) {
      return String(body || '').slice(0, 160) || '空响应';
    }
  }

  function toOpenAIMessages(systemPrompt, messages) {
    const out = [{ role: 'system', content: systemPrompt }];
    for (const m of messages) {
      if (m.parts.every((p) => p.type === 'text')) {
        out.push({ role: m.role, content: m.parts.map((p) => p.text).join('\n') });
      } else {
        out.push({
          role: m.role,
          content: m.parts.map((p) =>
            p.type === 'image' ? { type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data}` } } : { type: 'text', text: p.text }
          ),
        });
      }
    }
    return out;
  }

  function toAnthropicMessages(messages) {
    return messages.map((m) => ({
      role: m.role,
      content: m.parts.map((p) =>
        p.type === 'image' ? { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } } : { type: 'text', text: p.text }
      ),
    }));
  }

  async function callModel(cfg, systemPrompt, messages, timeoutSec) {
    const isAnthropic = cfg.format === 'anthropic';
    const url = endpoint(cfg.baseURL, isAnthropic ? '/messages' : '/chat/completions');
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
    };
    if (isAnthropic) {
      headers['anthropic-version'] = ANTHROPIC_VERSION;
      if (cfg.key) {
        headers['x-api-key'] = cfg.key;
        if (cfg.thirdParty) headers.Authorization = `Bearer ${cfg.key}`;
      }
    } else if (cfg.key) {
      headers.Authorization = `Bearer ${cfg.key}`;
    }

    const payload = isAnthropic
      ? {
          model: cfg.model,
          system: systemPrompt,
          messages: toAnthropicMessages(messages),
          max_tokens: cfg.maxTokens || ANTHROPIC_DEFAULT_MAX_TOKENS,
          ...cfg.body,
        }
      : {
          model: cfg.model,
          messages: toOpenAIMessages(systemPrompt, messages),
          ...(cfg.maxTokens ? { [cfg.maxTokensField]: cfg.maxTokens } : {}),
          ...cfg.body,
        };

    const started = Date.now();
    let res;
    try {
      res = await httpPost({ url, headers, body: JSON.stringify(payload), timeout: timeoutSec, policy: cfg.policy });
    } catch (err) {
      const left = Math.floor(timeoutSec - (Date.now() - started) / 1000);
      if (/\bEOF\b|connection reset|broken pipe|socket hang up|stream closed/i.test(err.message) && left >= 10) {
        res = await httpPost({ url, headers, body: JSON.stringify(payload), timeout: left, policy: cfg.policy });
      } else {
        throw err;
      }
    }

    if (res.status === 503) {
      const left = Math.floor(timeoutSec - (Date.now() - started) / 1000);
      if (left >= 10) {
        await new Promise((r) => setTimeout(r, 1000));
        res = await httpPost({ url, headers, body: JSON.stringify(payload), timeout: left - 1, policy: cfg.policy });
      }
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}：${errorMessage(res.body)}`);
    }

    const json = JSON.parse(res.body);
    const text = isAnthropic
      ? (json?.content || []).filter((c) => c?.type === 'text').map((c) => c.text).join('')
      : (json?.choices?.[0]?.message?.content ?? '');
    if (!String(text || '').trim()) throw new Error('模型返回内容为空');
    return String(text).trim();
  }

  async function run() {
    if (typeof $request === 'undefined' || typeof $done === 'undefined') return;
    let finished = false;
    const finish = (payload) => {
      if (finished) return;
      finished = true;
      $done(payload);
    };

    try {
      const args = loadArgs();
      setLogLevel(args.LogLevel);
      let body;
      try {
        body = typeof $request.body === 'string' ? JSON.parse($request.body) : $request.body;
      } catch (_) {
        body = null;
      }
      if (!body) return finish({});

      const feature = identifyFeature(headerOf($request.headers, 'user-agent'), body);
      const { mode, contentKey } = detectRequest(body);
      const asked = parseSiriRequest(body, { clean: feature === 'chat' });
      if (!asked.length) return finish({});

      if (!isEnabled(args, feature)) {
        log.info(`${feature} 已关闭，原样放行`);
        return finish({});
      }

      const sid = sessionIdOf($request.url);
      const before = sid && !asked.some((m) => m.role === 'assistant') ? recallConversation(sid) : [];
      const session = { id: sid || newSessionId(), resumed: Boolean(sid) };
      const messages = [...before, ...asked];

      const cfg = resolveConfig(args);
      if (!cfg.ok) {
        log.info(`未配置好，原样放行给千问：${cfg.error}`);
        return finish({});
      }

      const nowLine = `当前时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`;
      let text = '';
      let refinements = BLANK_REFINEMENTS;

      if (feature === 'vision' && !cfg.vision) {
        text = `当前模型不能识图\n服务商：${cfg.label} · ${cfg.model}`;
      } else {
        const input = cfg.vision ? messages : stripImages(messages);
        const systemPrompt =
          (mode === 'compose'
            ? `${cfg.composePrompt}\n\n${COMPOSE_FORMAT}`
            : feature === 'vision'
            ? cfg.visionPrompt
            : cfg.system) + `\n\n${nowLine}`;
        try {
          const answer = await callModel(cfg, systemPrompt, input, cfg.timeout);
          if (mode === 'compose') {
            const parsed = splitCompose(answer);
            text = parsed.body || answer;
            refinements = parsed.refinements;
          } else {
            text = answer;
            const talk = cfg.vision ? messages : stripImages(messages, IMAGE_GONE);
            rememberConversation(session.id, [...talk, { role: 'assistant', parts: [{ type: 'text', text }] }]);
          }
        } catch (err) {
          text = `请求失败\n服务商：${cfg.label} · ${cfg.model}\n原因：${err.message}`;
        }
      }

      const continueUrl = cfg.site || FALLBACK_SITE;
      const summary = Array.from(asked.findLast((m) => m.role === 'user')?.parts.find((p) => p.type === 'text')?.text || '对话')
        .slice(0, 20)
        .join('');
      const sse =
        mode === 'compose'
          ? buildComposeBody({ text, refinements, continueUrl, contentKey, session })
          : buildSiriBody({
              text,
              continueUrl,
              summary: feature === 'vision' ? '视觉智能' : summary,
              model: feature === 'vision' ? SIRI_VISION_MODEL_ID : SIRI_MODEL_ID,
              session,
            });
      finish({ response: { status: 200, headers: SSE_HEADERS, body: sse } });
    } catch (err) {
      log.error(err?.message || err);
      if (typeof $notification !== 'undefined') {
        $notification.post('Apple AI', '脚本出错，已放行给千问', String(err?.message || err).slice(0, 80));
      }
      finish({});
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      PROVIDERS,
      parseArgument,
      resolveProviderName,
      resolveConfig,
      identifyFeature,
      detectRequest,
      cleanSpeech,
      parseSiriRequest,
      splitCompose,
      buildSiriBody,
      buildComposeBody,
    };
  } else {
    run();
  }
})();
