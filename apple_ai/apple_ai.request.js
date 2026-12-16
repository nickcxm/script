/* Apple AI Surge request adapter: forwards Siri/WritingTools/Vision requests to mini AI service (zero external JS dependencies). */
(() => {
  'use strict';

  const SESSIONS_KEY = 'AppleAISessions';
  const MAX_SESSIONS = 12;
  const SESSION_TTL_MS = 30 * 60 * 1000;
  const FALLBACK_SITE = 'https://m.qianwen.com/';
  const SIRI_MODEL_ID = 'qwenapp-apple-tqa';
  const SIRI_VISION_MODEL_ID = 'qwenapp-apple-vqa-siri';
  const IMAGE_GONE = '[图片：之前发送过一张图片，现在没有保留]';
  const SSE_HEADERS = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' };
  const DEFAULT_REFINEMENTS = ['改成更简短的版本', '换成更正式的语气', '换成更口语化的语气'];
  const BLANK_REFINEMENTS = ['', '', ''];

  const DEFAULT_SYSTEM_PROMPT = [
    '你是 iPhone 上 Siri 背后的智能助手。用户用什么语言提问就用什么语言回答，直接给出结果，不要寒暄和自我介绍。',
    '回答排版简洁，不要使用 emoji。',
    '写作类请求（小说、文章、文案等）直接写出完整内容，不要先反问需求。',
    '用户是对 Siri 说「问千问」「让千问……」「帮我问千问……」这类话来唤起你的。这只是唤起方式，请忽略这些说法，直接回答问题本身。',
    '回答日期、星期、时间、节日、农历之类的问题时，以系统提示最后给出的「当前时间」为准。',
  ].join('\n');

  const DEFAULT_COMPOSE_PROMPT = [
    '你是写作助手，帮用户写文字、改文字。直接给出完整的成品，不要寒暄或解释。',
    '用纯文本写，不要使用 Markdown 的标题和加粗，不要使用 emoji。',
    '回答的格式：先写正文；正文写完后，另起一行只写 @@@，再写 3 行，每行一条后续修改建议（不超过15字，不要编号）。',
  ].join('\n');

  const DEFAULT_VISION_PROMPT = [
    '你是 iPhone 视觉智能背后的助手。先说明图里主要是什么，再补充有用的信息；有文字就读出来，外文附上中文翻译。',
    '回答简洁，分成短段落，不要寒暄，不要使用 emoji。',
  ].join('\n');

  function parseConfig(raw = typeof $argument !== 'undefined' ? $argument : '') {
    if (raw && typeof raw === 'object') return raw;
    try {
      const parsed = JSON.parse(String(raw || '{}'));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (_) {}
    return { enabled: true, miniUrl: 'http://192.168.50.71:18747', debug: false };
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

  function stripImages(messages, notice = IMAGE_GONE) {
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

  function buildSiriSSE({ text, contentKey, members, continueUrl, model = SIRI_MODEL_ID, session, chunkSize = 40 }) {
    const sessionId = session?.id || `sess_${randomUUID()}`;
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
    const closing = (output, endModel) => {
      const completed = { output, moderation: [], id: choiceId, continue_url: continueUrl, status: 'completed' };
      return (
        frame(E.choiceCompleted, { index: 0, choice: completed }) +
        frame(E.choiceDone, { index: 0, choice: completed }) +
        frame(E.responseDone, { notices: [], session_id: sessionId, created_at: nowSec(), model: endModel, id: responseId, choices: [completed], object: 'session.response' })
      );
    };

    const full = `{"${contentKey}":${JSON.stringify(text)}${members}}`;
    const head = `{"${contentKey}":"`;
    const tail = `"${members}}`;
    const deltaFrame = (delta) => frame(E.delta, { item_index: 0, choice_index: 0, content_index: 0, delta });
    const middle = splitText(text, chunkSize)
      .map((chunk, i) => deltaFrame((i === 0 ? head : '') + escapeInner(chunk)))
      .join('');
    return (
      opening +
      frame(E.itemAdded, { choice_index: 0, item: messageItem([]), index: 0 }) +
      frame(E.contentAdded, { item_index: 0, choice_index: 0, index: 0, content: textContent('') }) +
      middle +
      deltaFrame(tail) +
      frame(E.valueDone, { item_index: 0, choice_index: 0, content_index: 0, value: full }) +
      frame(E.contentDone, { item_index: 0, choice_index: 0, index: 0, content: textContent(full) }) +
      frame(E.itemDone, { choice_index: 0, item: messageItem([textContent(full)]), index: 0 }) +
      closing([messageItem([textContent(full)])], model)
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

  function httpJson(method, url, body, timeout) {
    return new Promise((resolve, reject) => {
      const fn = method === 'GET' ? $httpClient.get : $httpClient.post;
      const opts = {
        url,
        timeout,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      };
      fn(opts, (err, resp, data) => {
        if (err) return reject(new Error(String(err)));
        const status = resp?.status ?? resp?.statusCode ?? 0;
        try {
          resolve({ status, data: data ? JSON.parse(data) : {} });
        } catch (_) {
          resolve({ status, data: {} });
        }
      });
    });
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
      const cfg = parseConfig();
      if (cfg.enabled === false) return finish({});
      const miniUrl = String(cfg.miniUrl || 'http://192.168.50.71:18747').replace(/\/+$/, '');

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

      try {
        const health = await httpJson('GET', `${miniUrl}/health`, null, 1.5);
        if (health.status !== 200 || !health.data?.ok) return finish({});
      } catch (_) {
        if (cfg.debug) console.log('[AppleAI] mini 不可达，原样放行给千问');
        return finish({});
      }

      const sid = sessionIdOf($request.url);
      const before = sid && !asked.some((m) => m.role === 'assistant') ? recallConversation(sid) : [];
      const session = { id: sid || `sess_${randomUUID()}`, resumed: Boolean(sid) };
      const messages = [...before, ...asked];
      const nowLine = `当前时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`;
      const basePrompt = mode === 'compose' ? DEFAULT_COMPOSE_PROMPT : feature === 'vision' ? DEFAULT_VISION_PROMPT : DEFAULT_SYSTEM_PROMPT;

      const res = await httpJson(
        'POST',
        `${miniUrl}/api/chat`,
        {
          feature,
          mode,
          sessionId: session.id,
          systemPrompt: `${basePrompt}\n\n${nowLine}`,
          messages,
        },
        75
      );

      if (res.status !== 200 || res.data?.passthrough) {
        if (cfg.debug) console.log(`[AppleAI] mini 指示放行：${res.data?.reason || res.status}`);
        return finish({});
      }

      let text = '';
      let refinements = BLANK_REFINEMENTS;
      if (!res.data?.ok) {
        text = `请求失败\n服务商：${res.data?.provider || '-'} · ${res.data?.model || '-'}\n原因：${res.data?.error || '未知错误'}`;
      } else if (mode === 'compose') {
        const parsed = splitCompose(res.data.text);
        text = parsed.body || res.data.text;
        refinements = parsed.refinements;
      } else {
        text = res.data.text;
        const talk = res.data.vision ? messages : stripImages(messages, IMAGE_GONE);
        rememberConversation(session.id, [...talk, { role: 'assistant', parts: [{ type: 'text', text }] }]);
      }

      const summary = Array.from(asked.findLast((m) => m.role === 'user')?.parts.find((p) => p.type === 'text')?.text || '对话')
        .slice(0, 20)
        .join('');
      const sse =
        mode === 'compose'
          ? buildComposeBody({ text, refinements, continueUrl: miniUrl || FALLBACK_SITE, contentKey, session })
          : buildSiriBody({
              text,
              continueUrl: miniUrl || FALLBACK_SITE,
              summary: feature === 'vision' ? '视觉智能' : summary,
              model: feature === 'vision' ? SIRI_VISION_MODEL_ID : SIRI_MODEL_ID,
              session,
            });
      finish({ response: { status: 200, headers: SSE_HEADERS, body: sse } });
    } catch (err) {
      console.log(`[AppleAI] 异常放行：${err?.message || err}`);
      finish({});
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      parseConfig,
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
