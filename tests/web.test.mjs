import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';

test('switching input, locale, repeated 402 and retries never revive stale state', async () => {
  const web = file => readFileSync(new URL('../web/' + file, import.meta.url), 'utf8');
  const html = web('index.html');
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /frame-ancestors|\sstyle\s*=/i);
  const nodes = new Map();
  const element = () => ({
    dataset: {}, classList: { add() {}, toggle() {}, remove() {} },
    append() {}, replaceChildren() {}, value: '', textContent: '',
  });
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const selector = '[data-preset]';
  const other = element();
  other.dataset.preset = 'node_timing';
  const document = {
    documentElement: {}, getElementById: $, createElement: element,
    querySelectorAll: s => s === selector ? [other] : [], querySelector: () => element(),
  };
  const requests = [];
  async function fetch(path, init) {
    if (path.startsWith('/samples/')) return new Response('%PDF-');
    if (path.startsWith('/.well-known')) return Response.json({});
    if (path.endsWith('challenge')) return Response.json({});
    if (path.endsWith('submit')) return Response.json({ receipt: 'grant', credits: 3 });
    requests.push(init.headers);
    if (path.endsWith('signature') && requests.length !== 2) {
      return Response.json({}, { status: 402, headers: { 'PAYMENT-REQUIRED': btoa('{}') } });
    }
    return Response.json({ exists: true, cache: 'hit', signature: '<img>', parameters: [], data_only: true });
  }
  const app = web('app.js');
  assert.doesNotMatch(app, /innerHTML|insertAdjacentHTML/);
  const ctx = { document, fetch, atob, solveWork: () => ({}) };
  runInNewContext(app.replace(/^import .*\r?\n/, ''), ctx);
  await setImmediate();
  const full = $('btnSig');
  await full.onclick();
  assert.equal($('gatePanel').hidden, false);
  $('consent').checked = true;
  await $('btnWork').onclick();
  assert.equal($('resultPanel').hidden, false);
  assert.equal($('consent').checked, false);
  assert.equal(requests[1]['X-Access-Receipt'], 'grant');
  $('lang').onclick();
  assert.equal($('modeBadge').textContent, '完整签名');
  await full.onclick();
  assert.equal(requests[2]['X-Access-Receipt'], 'grant');
  await full.onclick();
  assert.equal(requests[3]['X-Access-Receipt'], undefined);
  await $('btnExists').onclick();
  assert.equal($('gatePanel').hidden, true);
  await other.onclick();
  $('lang').onclick();
  assert.equal($('resultPanel').hidden, true);
  assert.equal($('gatePanel').hidden, true);
  assert.equal($('status').textContent, '');
});
