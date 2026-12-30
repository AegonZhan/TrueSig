import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createAuth } from './auth.mjs';
import { createPayments } from './x402.mjs';
import { createSigCache } from './cache.mjs';
import { introspectNode } from './introspect_node.mjs';

const pyEngine = fileURLToPath(new URL('../engine/introspect_py.py', import.meta.url));
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'";

const files = new Map();
function expose(route, rel, mime) {
  files.set(route, [readFileSync(new URL('../' + rel, import.meta.url)), mime]);
}
expose('/', 'web/index.html', 'text/html; charset=utf-8');
expose('/app.js', 'web/app.js', 'text/javascript; charset=utf-8');
expose('/protocol.js', 'web/protocol.js', 'text/javascript; charset=utf-8');
expose('/style.css', 'web/style.css', 'text/css; charset=utf-8');
expose('/mark.svg', 'web/mark.svg', 'image/svg+xml');
expose('/SKILL.md', 'SKILL.md', 'text/markdown; charset=utf-8');
expose('/llms.txt', 'llms.txt', 'text/plain; charset=utf-8');

const service = {
  name: 'truesig',
  data_only: true,
  mode: 'sandbox',
  capabilities: ['python-introspection', 'node-builtin-introspection', 'deprecation-detection', 'hallucination-suggestions', 'deterministic-cache'],
  ecosystems: ['python', 'node'],
  skill: '/SKILL.md',
  exists: '/v1/exists',
  signature: '/v1/signature',
  price: { exists: 'free', signature: '1 credit or simulated 0.01 USDC (cache hits retain determinism)' },
  rails: {
    work: { consent: 'X-Owner-Consent', scope: 'public-data-cleaning', challenge: '/v1/work/challenge', submit: '/v1/work/submit', receipt: 'X-Access-Receipt', credits_per_task: 5 },
    x402: { version: 2, header: 'PAYMENT-SIGNATURE', network: 'eip155:8453', amount: '10000', asset: 'USDC' },
  },
  safety: 'Read-only introspection on pre-installed packages only. Zero remote pip/npm installs. All output is data_only: true.',
};

function problem(status, code) {
  return Object.assign(new Error(code), { status });
}

function send(res, status, value, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'Content-Type': type, ...headers });
  res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
}

function gate(res, required) {
  send(res, 402, {
    ...required,
    error: 'PaymentRequired',
    data_only: true,
    work: { ...service.rails.work, instructions: 'With owner consent, POST challenge, clean both records, POST submit and retry with receipt.' },
    sandbox: 'Simulate exact payment using the offer in PAYMENT-REQUIRED. Retry with PAYMENT-SIGNATURE. Never send funds.',
  }, undefined, {
    'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(required)).toString('base64'),
    'X-Work-For-Access': '/v1/work/challenge; consent=X-Owner-Consent; scope=public-data-cleaning; docs=/SKILL.md',
  });
}

async function readJson(req, limit = 8192) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw problem(413, 'PayloadTooLarge');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw problem(400, 'InvalidJSON');
  }
}

function runPython(reqObj) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.PYTHON_BIN || 'python', ['-B', '-X', 'utf8', pyEngine], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const chunks = [];
    const timer = setTimeout(() => { child.kill(); reject(problem(504, 'IntrospectionTimeout')); }, 10000);
    child.once('error', () => { clearTimeout(timer); reject(problem(503, 'PythonUnavailable')); });
    child.stdout.on('data', c => chunks.push(c));
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (data.error) return reject(problem(400, data.error));
        resolve(data);
      } catch {
        reject(problem(500, 'IntrospectionFailed'));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(reqObj));
  });
}

export function createServer() {
  const auth = createAuth();
  const payments = createPayments();
  const cache = createSigCache();

  async function inspect(reqObj) {
    const eco = String(reqObj?.ecosystem || 'python').trim().toLowerCase();
    const pkg = String(reqObj?.package || '').trim();
    const sym = String(reqObj?.symbol || '').trim();
    const ver = reqObj?.version ? String(reqObj.version).trim() : null;
    if (!pkg || !sym) throw problem(400, 'MissingPackageOrSymbol');

    const key = cache.makeKey(eco, ver, pkg, sym);
    const cached = cache.get(key);
    if (cached) return { ...cached, elapsed_ms: 0 };

    const t0 = performance.now();
    let result;
    if (eco === 'python') result = await runPython({ package: pkg, symbol: sym, version: ver });
    else if (eco === 'node') result = await introspectNode({ package: pkg, symbol: sym, version: ver });
    else throw problem(400, 'UnsupportedEcosystem');

    if (result.error) throw problem(400, result.error);
    const elapsed_ms = Math.round((performance.now() - t0) * 100) / 100;
    return { ...cache.set(key, result), elapsed_ms };
  }

  return http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    try {
      const { host, origin } = req.headers;
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host || '') || (origin && origin !== 'http://' + host)) {
        throw problem(403, 'LocalOnly');
      }
      const path = (req.url || '/').split('?')[0];
      if (req.method === 'GET') {
        if (path === '/.well-known/agent-service.json') return send(res, 200, { ...service, cache: cache.stats() });
        if (files.has(path)) return send(res, 200, ...files.get(path));
        throw problem(404, 'NotFound');
      }
      if (req.method !== 'POST') throw problem(405, 'MethodNotAllowed');
      if (path === '/v1/work/challenge') return send(res, 200, auth.challenge(req.headers['x-owner-consent']));
      if (path === '/v1/work/submit') return send(res, 200, auth.submit(await readJson(req)));

      if (path === '/v1/exists') {
        const body = await readJson(req);
        const data = await inspect(body);
        return send(res, 200, {
          data_only: true,
          ecosystem: data.ecosystem,
          package: data.package,
          symbol: data.symbol,
          installed_version: data.installed_version,
          version_match: data.version_match,
          exists: data.exists,
          deprecated: Boolean(data.deprecated),
          suggestions: data.suggestions || [],
          warnings: data.warnings || [],
          cache: data.cache,
          cache_hits: data.cache_hits,
          elapsed_ms: data.elapsed_ms,
        });
      }

      if (path === '/v1/signature') {
        const receipt = req.headers['x-access-receipt'];
        const proof = req.headers['payment-signature'];
        const work = auth.valid(receipt);
        if (!work && !payments.valid(proof)) return gate(res, payments.required);
        const body = await readJson(req);
        const data = await inspect(body);
        const paid = work ? auth.spend(receipt) : payments.redeem(proof);
        if (!paid) return gate(res, payments.required);
        if (!work) res.setHeader('PAYMENT-RESPONSE', paid);
        return send(res, 200, data);
      }

      throw problem(404, 'NotFound');
    } catch (err) {
      if (!res.destroyed && !res.headersSent) {
        const status = Number.isInteger(err.status) ? err.status : 500;
        send(res, status, { error: status === 500 ? 'InternalError' : err.message, reputation: err.reputation, data_only: true });
      }
    } finally {
      req.resume();
    }
  });
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { port: { type: 'string' } } });
  const port = Number(values.port ?? process.env.PORT ?? 8788);
  if (!Number.isInteger(port) || port < 0 || port > 65535 || port === 4173) throw new Error('Invalid or reserved port');
  createServer().listen(port, '127.0.0.1', function () {
    console.log('TrueSig sandbox http://127.0.0.1:' + this.address().port);
  });
}
