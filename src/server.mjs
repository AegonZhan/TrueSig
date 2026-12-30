import http from 'node:http';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createAuth } from './auth.mjs';
import { createPayments } from './x402.mjs';
import { createInspector, existence } from './inspect.mjs';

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
  safety: 'Read-only introspection on trusted pre-installed modules only. Zero remote pip/npm installs. All output is data_only: true.',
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
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw problem(400, 'InvalidJSON');
  }
}

export function createServer() {
  const auth = createAuth();
  const payments = createPayments();
  const { inspect, stats } = createInspector();
  return http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    try {
      const controller = new AbortController();
      res.once('close', () => controller.abort());
      const { host, origin } = req.headers;
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host || '') || (origin && origin !== 'http://' + host)) {
        throw problem(403, 'LocalOnly');
      }
      const path = (req.url || '/').split('?')[0];
      if (req.method === 'GET') {
        if (path === '/.well-known/agent-service.json') return send(res, 200, { ...service, cache: stats() });
        if (files.has(path)) return send(res, 200, ...files.get(path));
        throw problem(404, 'NotFound');
      }
      if (req.method !== 'POST') throw problem(405, 'MethodNotAllowed');
      if (path === '/v1/work/challenge') return send(res, 200, auth.challenge(req.headers['x-owner-consent']));
      if (path === '/v1/work/submit') return send(res, 200, auth.submit(await readJson(req)));

      if (path === '/v1/exists') {
        const body = await readJson(req);
        const data = await inspect(body, controller.signal);
        if (res.destroyed) return;
        return send(res, 200, existence(data));
      }

      if (path === '/v1/signature') {
        const receipt = req.headers['x-access-receipt'];
        const proof = req.headers['payment-signature'];
        const work = auth.valid(receipt);
        if (!work && !payments.valid(proof)) return gate(res, payments.required);
        const body = await readJson(req);
        const data = await inspect(body, controller.signal);
        if (res.destroyed) return;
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
