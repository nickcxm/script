/* Apple AI Surge Panel: checks mini AI service status and active model (zero external JS dependencies). */
(() => {
  'use strict';

  function parseConfig(raw = typeof $argument !== 'undefined' ? $argument : '') {
    if (raw && typeof raw === 'object') return raw;
    try {
      const parsed = JSON.parse(String(raw || '{}'));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (_) {}
    return { miniUrl: 'http://192.168.50.71:18747' };
  }

  function run() {
    if (typeof $done === 'undefined') return;
    const cfg = parseConfig();
    const miniUrl = String(cfg.miniUrl || 'http://192.168.50.71:18747').replace(/\/+$/, '');

    $httpClient.get({ url: `${miniUrl}/api/status`, timeout: 4 }, (err, resp, data) => {
      const code = resp?.status ?? resp?.statusCode ?? 0;
      if (err || code !== 200) {
        return $done({
          title: 'Apple AI · Mini 离线',
          content: `无法连接 ${miniUrl}\n当前将原样放行给千问`,
          style: 'error',
        });
      }
      try {
        const s = JSON.parse(data || '{}');
        if (s.enabled === false) {
          return $done({
            title: 'Apple AI · 已暂停',
            content: `Mini 总开关已关闭\n当前所有请求不经过 mini，直接放行给千问\n管理页：${miniUrl}`,
            style: 'info',
          });
        }
        if (!s.configured) {
          return $done({
            title: 'Apple AI · 未配置模型',
            content: `${s.error || '请在管理页配置 Key'}\n管理页：${miniUrl}\n当前将原样放行给千问`,
            style: 'info',
          });
        }
        $done({
          title: `Apple AI · ${s.label}`,
          content: `当前模型：${s.model}\n本月调用：${s.month_calls ?? 0} 次 · ${Number(s.month_tokens ?? 0).toLocaleString()} tokens\n管理页：${miniUrl}`,
          style: 'good',
        });
      } catch (_) {
        $done({ title: 'Apple AI · 响应异常', content: `解析 ${miniUrl}/api/status 失败`, style: 'error' });
      }
    });
  }

  run();
})();
