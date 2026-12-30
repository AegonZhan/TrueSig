import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSigCache } from './cache.mjs';
import { introspectNode } from './introspect_node.mjs';

const pyEngine = fileURLToPath(new URL('../engine/introspect_py.py', import.meta.url));
function problem(status, code) {
  return Object.assign(new Error(code), { status });
}

let active = 0;
export async function runPython(reqObj, signal, script = pyEngine) {
  if (signal?.aborted) throw problem(499, 'Cancelled');
  if (active >= 4) throw problem(503, 'EngineBusy');
  active++;
  try {
    return await execute(reqObj, signal, script);
  } finally {
    active--;
  }
}

function execute(reqObj, signal, script) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.PYTHON_BIN || 'python', ['-I', '-B', '-X', 'utf8', script], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const chunks = [];
    let size = 0;
    let failure;
    function stop(status, code) {
      if (failure) return;
      failure = problem(status, code);
      child.kill('SIGKILL');
    }
    const cancel = () => stop(499, 'Cancelled');
    const timer = setTimeout(() => stop(504, 'IntrospectionTimeout'), 10000);
    signal?.addEventListener('abort', cancel, { once: true });
    child.once('error', () => { failure ??= problem(503, 'PythonUnavailable'); });
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 256 * 1024) stop(413, 'OutputTooLarge');
      else if (!failure) chunks.push(chunk);
    });
    child.once('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (failure) return reject(failure);
      try {
        const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
        if (typeof data.error === 'string' && /^[A-Za-z]+$/.test(data.error)) return reject(problem(400, data.error));
        if (code !== 0 || data.data_only !== true || typeof data.exists !== 'boolean') throw new Error();
        resolve(data);
      } catch {
        reject(problem(500, 'IntrospectionFailed'));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(reqObj));
  });
}

export function createInspector() {
  const cache = createSigCache();

  async function inspect(input, signal) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(k => !['ecosystem', 'package', 'symbol', 'version'].includes(k))
        || ['ecosystem', 'package', 'symbol'].some(k => typeof input[k] !== 'string')
        || (input.version !== undefined && typeof input.version !== 'string'))
      throw problem(400, 'InvalidQuery');
    const { ecosystem: eco } = input;
    const pkg = input.package.trim();
    const sym = input.symbol.trim();
    const ver = input.version?.trim() ?? null;
    if (!pkg || !sym || input.package.length > 80 || input.symbol.length > 121 || input.version?.length > 80
        || (ver !== null && !/^[A-Za-z0-9_.+-]{1,80}$/.test(ver))) throw problem(400, 'InvalidQuery');
    const key = cache.makeKey(eco, ver, pkg, sym);
    const cached = cache.get(key);
    if (cached) return { ...cached, elapsed_ms: 0 };

    const t0 = performance.now();
    let result;
    if (eco === 'python') result = await runPython({ package: pkg, symbol: sym, version: ver }, signal);
    else if (eco === 'node') result = await introspectNode({ package: pkg, symbol: sym, version: ver });
    else throw problem(400, 'UnsupportedEcosystem');

    if (result.error) throw problem(400, result.error);
    result.evidence_sha256 ??= createHash('sha256').update(JSON.stringify(result)).digest('hex');
    const elapsed_ms = Math.round((performance.now() - t0) * 100) / 100;
    return { ...cache.set(key, result), elapsed_ms };
  }

  return { inspect, stats: cache.stats };
}

export function existence(data) {
  return {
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
  };
}
