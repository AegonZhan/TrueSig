import { solveWork, sandboxSignature } from '/protocol.js';

const $ = id => document.getElementById(id);
let zh = false;
let lastOffer = null;
let lastData = null;
let lastModePair = null;
let lastStatusPair = null;
let activeReceipt = null;
let busy = false;

const PRESETS = {
  py_json_dumps: { ecosystem: 'python', package: 'json', symbol: 'dumps', version: '' },
  py_pdf_open: { ecosystem: 'python', package: 'pdfplumber', symbol: 'open', version: '' },
  py_hallucination: { ecosystem: 'python', package: 'json', symbol: 'parse_strict', version: '' },
  node_timing: { ecosystem: 'node', package: 'node:crypto', symbol: 'timingSafeEqual', version: '' },
  py_optparse: { ecosystem: 'python', package: 'optparse', symbol: 'OptionParser', version: '' },
};

const t = (en, cn) => (zh ? cn : en);

function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (text !== '') node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setStatus(pair, bad = false) {
  lastStatusPair = pair;
  $('status').textContent = pair ? t(...pair) : '';
  $('status').classList.toggle('bad', bad);
}

function clearView(changeInput = false) {
  lastOffer = null;
  $('gatePanel').hidden = true;
  $('x402Offer').textContent = '';
  $('resultPanel').hidden = true;
  $('consent').checked = false;
  if (changeInput) activeReceipt = null;
  lastData = lastModePair = null;
  $('modeBadge').textContent = $('cacheBadge').textContent = '';
  $('paramBody').replaceChildren();
  setStatus(null);
}

$('ownerId').oninput = () => {
  activeReceipt = null;
  $('consent').checked = false;
};

function setBusy(flag) {
  for (const node of document.querySelectorAll('[data-preset], #eco, #pkg, #sym, #ver, #ownerId, #consent')) node.disabled = flag;
  busy = flag;
  for (const id of ['btnExists', 'btnSig', 'btnWork', 'btnX402']) $(id).disabled = flag;
}

function payload() {
  return {
    ecosystem: $('eco').value,
    package: $('pkg').value.trim(),
    symbol: $('sym').value.trim(),
    version: $('ver').value.trim() || undefined,
  };
}

async function refreshCacheStats() {
  try {
    const res = await fetch('/.well-known/agent-service.json');
    if (!res.ok) return;
    const card = await res.json();
    const s = card.cache || { entries: 0, hits: 0, misses: 0 };
    $('cacheStats').textContent = t(
      `cache: ${s.entries} entries · ${s.hits} hits / ${s.misses} misses`,
      `缓存: ${s.entries} 项 · 命中 ${s.hits} / 未中 ${s.misses}`
    );
  } catch {}
}

function renderResult(data, modePair) {
  lastData = data;
  lastModePair = modePair;
  $('resultPanel').hidden = false;
  $('modeBadge').textContent = t(...modePair);
  $('cacheBadge').textContent = data.cache === 'hit'
    ? t(`CACHE HIT ×${data.cache_hits} (${data.elapsed_ms}ms)`, `命中缓存 ×${data.cache_hits} (${data.elapsed_ms}ms)`)
    : t(`CACHE MISS (${data.elapsed_ms}ms)`, `首次内省 (${data.elapsed_ms}ms)`);
  $('cacheBadge').classList.toggle('warn', data.cache !== 'hit');

  const kv = $('summaryKv');
  kv.replaceChildren(
    el('span', `${data.ecosystem}: ${data.package}.${data.symbol}`),
    el('span', t(`version: ${data.installed_version || 'missing'}`, `实际版本: ${data.installed_version || '未安装'}`)),
    el('span', t(`exists: ${data.exists ? 'YES' : 'NO'}`, `存在: ${data.exists ? '是' : '否'}`)),
    el('span', `data_only: ${String(data.data_only)}`)
  );
  if (data.evidence_sha256) kv.append(el('span', `sha256: ${data.evidence_sha256.slice(0, 14)}…`));

  if (data.signature) {
    $('sigBox').hidden = false;
    $('sigBox').textContent = data.signature;
  } else {
    $('sigBox').hidden = true;
  }

  if (data.deprecated) {
    $('depBox').hidden = false;
    $('depBox').textContent = t(
      `Deprecated API detected.${data.replacement_hint ? ' Replacement hint: ' + data.replacement_hint : ''}`,
      `检测到弃用 API。${data.replacement_hint ? ' 替代建议: ' + data.replacement_hint : ''}`
    );
  } else {
    $('depBox').hidden = true;
  }

  if (data.warnings?.length) {
    $('warnBox').hidden = false;
    $('warnBox').textContent = data.warnings.join(' | ');
  } else {
    $('warnBox').hidden = true;
  }

  if (!data.exists && data.suggestions?.length) {
    $('suggestBox').hidden = false;
    $('suggestBox').textContent = t(
      `Possible hallucination! Did you mean: ${data.suggestions.join(', ')}`,
      `疑似幻觉 API！相近真实符号：${data.suggestions.join(', ')}`
    );
  } else {
    $('suggestBox').hidden = true;
  }

  if (data.parameters?.length) {
    $('paramWrap').hidden = false;
    const body = $('paramBody');
    body.replaceChildren();
    for (const p of data.parameters) {
      const tr = el('tr');
      tr.append(
        el('td', p.name, 'mono'),
        el('td', p.kind, 'mono'),
        el('td', p.required ? t('yes', '是') : t('no', '否')),
        el('td', p.default ?? '—', 'mono'),
        el('td', p.annotation ?? '—', 'mono')
      );
      body.append(tr);
    }
  } else {
    $('paramWrap').hidden = true;
  }

  if (data.doc_summary) {
    $('docBox').hidden = false;
    $('docBox').textContent = data.doc_summary;
  } else {
    $('docBox').hidden = true;
  }
}

async function runExists() {
  if (busy) return;
  clearView();
  setBusy(true);
  setStatus(['Running free exists probe…', '正在执行免费存在探针…']);
  try {
    const res = await fetch('/v1/exists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload()),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderResult(data, ['EXISTS PROBE', '存在探针']);
    setStatus(data.exists ? ['Symbol exists.', '符号真实存在。'] : ['Symbol not found — see suggestions.', '符号不存在，请看相近建议。'], !data.exists);
    await refreshCacheStats();
  } catch (err) {
    setStatus(['Error: ' + err.message, '错误：' + err.message], true);
  } finally {
    setBusy(false);
  }
}

async function runSignature(headers = {}) {
  if (busy) return;
  clearView();
  setBusy(true);
  setStatus(['Requesting full signature…', '正在请求完整签名…']);
  try {
    const res = await fetch('/v1/signature', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload()),
    });
    const data = await res.json();
    if (res.status === 402) {
      activeReceipt = null;
      lastOffer = JSON.parse(atob(res.headers.get('PAYMENT-REQUIRED')));
      $('x402Offer').textContent = JSON.stringify({
        x402Version: lastOffer.x402Version,
        mode: lastOffer.mode,
        accepts: lastOffer.accepts,
      }, null, 2);
      $('gatePanel').hidden = false;
      setStatus(['HTTP 402 Payment Required — pick Rail A or Rail B.', '返回 HTTP 402：请选择轨 A 或轨 B。'], true);
      return;
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderResult(data, ['FULL SIGNATURE', '完整签名']);
    $('gatePanel').hidden = true;
    setStatus(data.exists ? ['Verification complete.', '真签名核验完成！'] : ['Symbol not found.', '符号不存在。'], !data.exists);
    await refreshCacheStats();
  } catch (err) {
    setStatus(['Error: ' + err.message, '错误：' + err.message], true);
  } finally {
    setBusy(false);
  }
}

async function runWork() {
  if (busy) return;
  if (!$('consent').checked) {
    setStatus(['Check owner consent first.', '请先勾选主人一次性授权。'], true);
    return;
  }
  $('consent').checked = false;
  const owner_id = $('ownerId').value.trim() || 'demo-owner';
  const consent = JSON.stringify({
    owner_id,
    scope: 'public-data-cleaning',
    max_tasks_per_day: 10,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  setBusy(true);
  setStatus(['Solving owner-consented microtask…', '正在执行授权微任务…']);
  try {
    const chRes = await fetch('/v1/work/challenge', { method: 'POST', headers: { 'X-Owner-Consent': consent } });
    const ch = await chRes.json();
    if (!chRes.ok) throw new Error(ch.error || `HTTP ${chRes.status}`);
    const subRes = await fetch('/v1/work/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(solveWork(ch)),
    });
    const grant = await subRes.json();
    if (!subRes.ok) throw new Error(grant.error || `HTTP ${subRes.status}`);
    activeReceipt = grant.receipt;
    setBusy(false);
    await runSignature({ 'X-Access-Receipt': activeReceipt });
  } catch (err) {
    setStatus(['Work error: ' + err.message, '微任务错误：' + err.message], true);
    setBusy(false);
  }
}

async function runX402() {
  if (!lastOffer) {
    setStatus(['Trigger HTTP 402 first.', '请先触发 HTTP 402。'], true);
    return;
  }
  await runSignature({ 'PAYMENT-SIGNATURE': sandboxSignature(lastOffer) });
}

for (const btn of document.querySelectorAll('[data-preset]')) {
  btn.onclick = () => {
    clearView(true);
    const p = PRESETS[btn.dataset.preset];
    $('eco').value = p.ecosystem;
    $('pkg').value = p.package;
    $('sym').value = p.symbol;
    $('ver').value = p.version;
    for (const b of document.querySelectorAll('[data-preset]')) b.classList.toggle('active', b === btn);
  };
}

for (const id of ['eco', 'pkg', 'sym', 'ver']) {
  $(id).oninput = () => {
    clearView(true);
    for (const b of document.querySelectorAll('[data-preset]')) b.classList.remove('active');
  };
}

$('btnExists').onclick = runExists;
$('btnSig').onclick = () => runSignature(activeReceipt ? { 'X-Access-Receipt': activeReceipt } : {});
$('btnWork').onclick = runWork;
$('btnX402').onclick = runX402;
$('lang').onclick = () => {
  zh = !zh;
  document.documentElement.lang = zh ? 'zh-CN' : 'en';
  for (const node of document.querySelectorAll('[data-zh]')) {
    node.dataset.en ??= node.textContent;
    node.textContent = t(node.dataset.en, node.dataset.zh);
  }
  if (lastData && lastModePair) renderResult(lastData, lastModePair);
  if (lastStatusPair) $('status').textContent = t(...lastStatusPair);
  refreshCacheStats();
};

document.querySelector('[data-preset="py_json_dumps"]').classList.add('active');
refreshCacheStats();
