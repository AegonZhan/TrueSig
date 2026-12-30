import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createServer } from '../src/server.mjs';
import { inspectDtsFile } from '../src/introspect_node.mjs';
import { solveWork, sandboxSignature } from '../web/protocol.js';

const execFileAsync = promisify(execFile);

function makeConsent(owner_id, overrides = {}) {
  return JSON.stringify({
    owner_id,
    scope: 'public-data-cleaning',
    max_tasks_per_day: 10,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    ...overrides,
  });
}

async function withServer(fn) {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('discovery endpoints work and leak zero local paths', async () => {
  await withServer(async base => {
    for (const p of ['/.well-known/agent-service.json', '/llms.txt', '/SKILL.md']) {
      const res = await fetch(base + p);
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.ok(!/[A-Za-z]:\\Users\\|D:\\ai-project/i.test(text));
    }
  });
});

test('free exists probe catches hallucinated APIs and caches results', async () => {
  await withServer(async base => {
    const r1 = await (await fetch(base + '/v1/exists', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ecosystem: 'python', package: 'json', symbol: 'dumpp' }),
    })).json();
    assert.equal(r1.exists, false);
    assert.equal(r1.cache, 'miss');
    assert.ok(r1.suggestions.includes('json.dumps'));

    const r2 = await (await fetch(base + '/v1/exists', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ecosystem: 'python', package: 'json', symbol: 'dumpp' }),
    })).json();
    assert.equal(r2.cache, 'hit');
    assert.equal(r2.cache_hits, 2);
  });
});

test('signature endpoint enforces 402, consent 403, canary fraud, replay, cache hit, and x402 replay block', async () => {
  await withServer(async base => {
    // 402 gate
    const gate = await fetch(base + '/v1/signature', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ecosystem: 'python', package: 'json', symbol: 'dumps' }),
    });
    assert.equal(gate.status, 402);
    assert.ok(gate.headers.get('PAYMENT-REQUIRED'));
    assert.ok(gate.headers.get('X-Work-For-Access'));

    // Missing consent -> 403
    assert.equal((await fetch(base + '/v1/work/challenge', { method: 'POST' })).status, 403);

    // Wrong canary -> 403 CanaryFailed & reputation drop & replay block
    const badCh = await (await fetch(base + '/v1/work/challenge', {
      method: 'POST', headers: { 'X-Owner-Consent': makeConsent('cheater') },
    })).json();
    const badAns = solveWork(badCh);
    badAns.canary.code = 'XX-00';
    const fail = await fetch(base + '/v1/work/submit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(badAns),
    });
    assert.equal(fail.status, 403);
    assert.equal((await fail.json()).reputation, 90);
    assert.equal((await fetch(base + '/v1/work/submit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(solveWork(badCh)),
    })).status, 403);

    // Honest flow + cache miss -> hit
    const ch = await (await fetch(base + '/v1/work/challenge', {
      method: 'POST', headers: { 'X-Owner-Consent': makeConsent('good-owner') },
    })).json();
    const grant = await (await fetch(base + '/v1/work/submit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(solveWork(ch)),
    })).json();
    assert.equal(grant.credits, 5);

    const s1 = await (await fetch(base + '/v1/signature', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Receipt': grant.receipt },
      body: JSON.stringify({ ecosystem: 'python', package: 'json', symbol: 'dumps' }),
    })).json();
    assert.equal(s1.exists, true);
    assert.equal(s1.cache, 'miss');
    assert.ok(s1.signature.includes('json.dumps('));

    const s2 = await (await fetch(base + '/v1/signature', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Receipt': grant.receipt },
      body: JSON.stringify({ ecosystem: 'python', package: 'json', symbol: 'dumps' }),
    })).json();
    assert.equal(s2.cache, 'hit');
    assert.equal(s2.cache_hits, 2);

    // x402 sandbox on Node builtin + replay block
    const offer = JSON.parse(Buffer.from(gate.headers.get('PAYMENT-REQUIRED'), 'base64').toString('utf8'));
    const sig = sandboxSignature(offer);
    const n1 = await fetch(base + '/v1/signature', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'PAYMENT-SIGNATURE': sig },
      body: JSON.stringify({ ecosystem: 'node', package: 'node:crypto', symbol: 'timingSafeEqual' }),
    });
    assert.equal(n1.status, 200);
    assert.ok(n1.headers.get('PAYMENT-RESPONSE'));
    const nBody = await n1.json();
    assert.equal(nBody.exists, true);
    assert.ok(nBody.signature.includes('node:crypto.timingSafeEqual'));

    const reused = await fetch(base + '/v1/signature', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'PAYMENT-SIGNATURE': sig },
      body: JSON.stringify({ ecosystem: 'node', package: 'node:crypto', symbol: 'timingSafeEqual' }),
    });
    assert.equal(reused.status, 402);
  });
});

test('static .d.ts parser detects @deprecated and replacement hint', () => {
  const dtsPath = fileURLToPath(new URL('./sample.d.ts', import.meta.url));
  const res = inspectDtsFile(dtsPath, 'demo-lib', '2.1.0', 'createLegacyClient');
  assert.equal(res.exists, true);
  assert.equal(res.deprecated, true);
  assert.ok(res.replacement_hint.includes('createClientV2'));
});

test('CLI completes discover, exists, work rail, and x402 sandbox', async () => {
  await withServer(async base => {
    const cli = fileURLToPath(new URL('../bin/truesig-agent.mjs', import.meta.url));
    const d = JSON.parse((await execFileAsync(process.execPath, [cli, 'discover', '--url', base])).stdout);
    assert.equal(d.name, 'truesig');

    const e = JSON.parse((await execFileAsync(process.execPath, [cli, 'exists', 'python', 'json', 'dumpp', '--url', base])).stdout);
    assert.equal(e.exists, false);

    const w = JSON.parse((await execFileAsync(process.execPath, [cli, 'sig-via-work', 'python', 'json', 'dumps', '--url', base, '--owner-id', 'cli-owner'])).stdout);
    assert.equal(w.rail, 'work-for-access');
    assert.equal(w.result.exists, true);

    const x = JSON.parse((await execFileAsync(process.execPath, [cli, 'sig-via-x402-sandbox', 'node', 'node:crypto', 'timingSafeEqual', '--url', base])).stdout);
    assert.equal(x.rail, 'x402-sandbox');
    assert.equal(x.result.exists, true);
  });
});
