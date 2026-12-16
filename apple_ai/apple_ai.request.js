/* Apple AI Surge request forwarder: checks mini status and forwards Siri/WritingTools/Vision requests to mini for real-time SSE streaming (zero external JS dependencies). */
(() => {
  'use strict';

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

  function buildForwardUrl(originalUrl, miniUrl) {
    const base = String(miniUrl || 'http://192.168.50.71:18747').replace(/\/+$/, '');
    const m = /^https?:\/\/[^/?#]+(\/[^#]*)/.exec(String(originalUrl || ''));
    const pathAndQuery = m ? m[1] : '/v1/sessions/responses';
    return `${base}${pathAndQuery}`;
  }

  function hostOf(miniUrl) {
    const m = /^https?:\/\/([^/?#]+)/.exec(String(miniUrl || ''));
    return m ? m[1] : '192.168.50.71:18747';
  }

  function forwardHeaders(originalHeaders, miniUrl) {
    const out = {};
    for (const [k, v] of Object.entries(originalHeaders || {})) {
      if (k.toLowerCase() === 'host') continue;
      out[k] = v;
    }
    out.Host = hostOf(miniUrl);
    return out;
  }

  function httpGetJson(url, timeout) {
    return new Promise((resolve, reject) => {
      $httpClient.get({ url, timeout }, (err, resp, data) => {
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

      let body = null;
      try {
        body = typeof $request.body === 'string' ? JSON.parse($request.body) : $request.body;
      } catch (_) {}
      const feature = identifyFeature(headerOf($request.headers, 'user-agent'), body || {});

      let statusRes;
      try {
        statusRes = await httpGetJson(`${miniUrl}/api/status`, 1.5);
      } catch (_) {
        if (cfg.debug) console.log('[AppleAI] mini 不可达，原样放行给千问');
        return finish({});
      }

      const st = statusRes.data || {};
      if (statusRes.status !== 200 || st.enabled === false || !st.configured || st.switches?.[feature] === false) {
        if (cfg.debug) console.log(`[AppleAI] 已关闭或未就绪(${feature})，原样放行给千问`);
        return finish({});
      }

      const targetUrl = buildForwardUrl($request.url, miniUrl);
      const headers = forwardHeaders($request.headers, miniUrl);
      if (cfg.debug) console.log(`[AppleAI] 转发流式请求 -> ${targetUrl}`);
      finish({ url: targetUrl, headers });
    } catch (err) {
      console.log(`[AppleAI] 异常放行：${err?.message || err}`);
      finish({});
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      parseConfig,
      identifyFeature,
      buildForwardUrl,
      forwardHeaders,
    };
  } else {
    run();
  }
})();
