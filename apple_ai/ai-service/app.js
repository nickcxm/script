'use strict';

const $ = (id) => document.getElementById(id);
let state = { providers: {}, config: {} };

async function api(path, method = 'GET', body = null) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : null,
  });
  return res.json();
}

function syncProviderUI() {
  const p = $('provider').value || 'grok';
  const info = state.providers[p] || {};
  $('modelInput').value = state.config.models?.[p] || info.default_model || '';
  const mask = state.config.key_masks?.[p];
  $('keyInput').value = '';
  if (p === 'agy') {
    $('keyInput').disabled = true;
    $('keyInput').placeholder = 'AGY CLI 使用本机登录态，无需填写 API Key';
  } else {
    $('keyInput').disabled = false;
    $('keyInput').placeholder = mask ? `已配置：${mask}` : '未配置，请输入 API Key';
  }
  $('relayBox').classList.toggle('hidden', p !== 'relay');
  $('modelSelect').classList.add('hidden');
}

async function loadAll() {
  const [cfgRes, statusRes, statsRes] = await Promise.all([
    api('/api/config'),
    api('/api/status'),
    api('/api/stats'),
  ]);

  if (cfgRes.ok) {
    state = cfgRes;
    $('provider').innerHTML = Object.entries(cfgRes.providers)
      .map(([k, v]) => `<option value="${k}">${v.label} (${k})</option>`)
      .join('');
    $('provider').value = cfgRes.config.provider || 'grok';
    $('relayUrl').value = cfgRes.config.relay_url || '';
    $('relayFormat').value = cfgRes.config.relay_format || 'openai';
    $('accountText').value = cfgRes.config.account_text || '{provider} · {model}';
    $('globalEnabled').checked = cfgRes.config.enabled !== false;
    $('enableChat').checked = cfgRes.config.enable_chat !== false;
    $('enableCompose').checked = cfgRes.config.enable_compose !== false;
    $('enableVision').checked = cfgRes.config.enable_vision !== false;
    $('enableAccount').checked = cfgRes.config.enable_account !== false;
    syncProviderUI();
  }

  if (statusRes.ok) {
    $('statusLine').textContent = !statusRes.enabled
      ? '总开关已关闭 · 所有请求不经过 mini，直接放行给千问'
      : statusRes.configured
      ? `已就绪 · 当前激活：${statusRes.label} · ${statusRes.model}`
      : `未配置就绪（${statusRes.error}）· Surge 请求将原样放行给千问`;
  }

  if (statsRes.ok) {
    const s = statsRes.summary || {};
    const total = Number(s.total_calls || 0);
    const ok = Number(s.success_calls || 0);
    $('statCalls').textContent = total;
    $('statRate').textContent = total ? `${Math.round((ok / total) * 100)}%` : '-';
    $('statTokens').textContent = Number(s.total_tokens || 0).toLocaleString();
    $('statLatency').textContent = s.avg_latency_ms ? `${Math.round(s.avg_latency_ms)} ms` : '-';

    $('byModel').innerHTML = (statsRes.by_model || []).length
      ? `<table><thead><tr><th>服务商</th><th>模型</th><th>调用次数</th><th>成功</th><th>Tokens</th><th>平均耗时</th></tr></thead><tbody>${statsRes.by_model
          .map((r) => `<tr><td>${r.provider}</td><td>${r.model}</td><td>${r.count}</td><td>${r.ok_count}</td><td>${Number(r.tokens).toLocaleString()}</td><td>${Math.round(r.avg_ms || 0)} ms</td></tr>`)
          .join('')}</tbody></table>`
      : '<p class="sub">本月暂无调用记录</p>';

    $('recentLogs').innerHTML = (statsRes.recent || []).length
      ? `<table><thead><tr><th>时间</th><th>入口</th><th>模型</th><th>状态</th><th>耗时</th><th>Tokens</th><th>提问摘要</th></tr></thead><tbody>${statsRes.recent
          .map(
            (r) => `<tr class="clickable" data-id="${r.id}">
              <td>${r.created_at.replace('T', ' ').slice(0, 19)}</td>
              <td>${r.feature}/${r.mode}</td>
              <td>${r.provider} · ${r.model}</td>
              <td class="${r.status === 'success' ? 'badge-ok' : 'badge-err'}">${r.status}</td>
              <td>${r.latency_ms} ms</td>
              <td>${r.total_tokens}</td>
              <td class="summary">${r.has_image ? '<span class="tag-img">图片</span>' : ''}${escapeHtml(r.request_summary || r.error_message || '')}</td>
            </tr>`
          )
          .join('')}</tbody></table>`
      : '<p class="sub">暂无调用记录</p>';

    document.querySelectorAll('#recentLogs tr.clickable').forEach((tr) => {
      tr.onclick = () => showDetail(tr.dataset.id);
    });
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function showDetail(id) {
  const res = await api(`/api/logs/${id}`);
  if (!res.ok) return;
  const item = res.item;
  $('detailId').textContent = item.id;

  const images = [];
  const cleanMessages = (item.request_messages || []).map((m) => ({
    ...m,
    parts: (m.parts || []).map((p) => {
      if (p && p.type === 'image' && typeof p.data === 'string' && p.data) {
        const mime = /^image\/[a-z0-9.+-]+$/i.test(p.mime || '') ? p.mime : 'image/jpeg';
        images.push({ mime, data: p.data });
        return { type: 'image', mime, data: `<base64: ${p.data.length} chars>` };
      }
      return p;
    }),
  }));

  const imgBox = $('detailImages');
  if (images.length) {
    imgBox.innerHTML = '';
    images.forEach((img, idx) => {
      const el = document.createElement('img');
      el.src = `data:${img.mime};base64,${img.data}`;
      el.alt = `图片 ${idx + 1}`;
      imgBox.appendChild(el);
    });
    imgBox.classList.remove('hidden');
  } else {
    imgBox.innerHTML = '';
    imgBox.classList.add('hidden');
  }

  $('detailBody').textContent = JSON.stringify(
    {
      created_at: item.created_at,
      feature: item.feature,
      mode: item.mode,
      provider: item.provider,
      model: item.model,
      status: item.status,
      http_status: item.http_status,
      latency_ms: item.latency_ms,
      tokens: { prompt: item.prompt_tokens, completion: item.completion_tokens, total: item.total_tokens },
      request_messages: cleanMessages,
      response_text: item.response_text,
      error_message: item.error_message,
    },
    null,
    2
  );
  $('detailCard').classList.remove('hidden');
  $('detailCard').scrollIntoView({ behavior: 'smooth' });
}

$('provider').onchange = syncProviderUI;
$('modelSelect').onchange = () => {
  if ($('modelSelect').value) $('modelInput').value = $('modelSelect').value;
};
$('refreshBtn').onclick = loadAll;
$('closeDetailBtn').onclick = () => $('detailCard').classList.add('hidden');

$('fetchModelsBtn').onclick = async () => {
  $('saveMsg').textContent = '正在拉取模型列表...';
  const p = $('provider').value;
  const res = await api('/api/models', 'POST', {
    draft: {
      provider: p,
      relay_url: $('relayUrl').value.trim(),
      relay_format: $('relayFormat').value,
      key: $('keyInput').value.trim(),
    },
  });
  if (!res.ok) {
    $('saveMsg').textContent = `拉取失败：${res.error}`;
    return;
  }
  const sel = $('modelSelect');
  sel.innerHTML = `<option value="">-- 选择模型 (${res.models.length}) --</option>` + res.models.map((m) => `<option value="${m}">${m}</option>`).join('');
  sel.classList.remove('hidden');
  $('saveMsg').textContent = `已拉取 ${res.models.length} 个模型`;
};

$('saveBtn').onclick = async () => {
  const p = $('provider').value;
  const body = {
    provider: p,
    models: { [p]: $('modelInput').value.trim() },
    relay_url: $('relayUrl').value.trim(),
    relay_format: $('relayFormat').value,
    account_text: $('accountText').value.trim() || '{provider} · {model}',
    enabled: $('globalEnabled').checked,
    enable_chat: $('enableChat').checked,
    enable_compose: $('enableCompose').checked,
    enable_vision: $('enableVision').checked,
    enable_account: $('enableAccount').checked,
  };
  if ($('keyInput').value.trim()) body.keys = { [p]: $('keyInput').value.trim() };
  const res = await api('/api/config', 'POST', body);
  $('saveMsg').textContent = res.ok ? '已保存配置' : `保存失败：${res.error}`;
  if (res.ok) await loadAll();
};

$('clearKeyBtn').onclick = async () => {
  const p = $('provider').value;
  const res = await api('/api/config', 'POST', { clear_keys: [p] });
  $('saveMsg').textContent = res.ok ? `已清除 ${p} 密钥` : `清除失败：${res.error}`;
  if (res.ok) await loadAll();
};

$('testBtn').onclick = async () => {
  $('saveMsg').textContent = '正在测试当前已保存配置的连通性...';
  const res = await api('/api/test', 'POST', {});
  $('saveMsg').textContent = res.ok
    ? `连通成功：${res.provider} · ${res.model} (${res.latency_ms} ms)`
    : `测试失败：${res.error}`;
  await loadAll();
};

loadAll();
