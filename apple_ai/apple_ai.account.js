/* Apple AI account name override via mini service (zero external JS dependencies). */
(() => {
  'use strict';

  const SEPARATOR = ' · ';

  function parseConfig(raw = typeof $argument !== 'undefined' ? $argument : '') {
    if (raw && typeof raw === 'object') return raw;
    try {
      const parsed = JSON.parse(String(raw || '{}'));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (_) {}
    return { enabled: true, miniUrl: 'http://192.168.50.71:18747' };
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

  function run() {
    if (typeof $request === 'undefined' || typeof $done === 'undefined') return;
    const cfg = parseConfig();
    if (cfg.enabled === false) return $done({});
    const miniUrl = String(cfg.miniUrl || 'http://192.168.50.71:18747').replace(/\/+$/, '');

    $httpClient.get({ url: `${miniUrl}/api/status`, timeout: 2 }, (err, resp, data) => {
      if (err || (resp?.status ?? resp?.statusCode ?? 0) !== 200) return $done({});
      try {
        const status = JSON.parse(data || '{}');
        if (status.enabled === false || !status.configured || status.switches?.account === false) return $done({});
        const display =
          renderAccountName(status.account_text || '{provider} · {model}', {
            provider: status.label || status.provider,
            model: status.model,
          }) || status.label;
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
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { renderAccountName, accountId };
  } else {
    run();
  }
})();
