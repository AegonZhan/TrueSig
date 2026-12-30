import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const ALLOWED_BUILTINS = new Set([
  'node:crypto',
  'node:fs',
  'node:fs/promises',
  'node:http',
  'node:https',
  'node:path',
  'node:url',
  'node:util',
  'node:zlib',
  'node:buffer',
  'node:stream',
  'node:events',
]);

function closeMatches(target, candidates) {
  const lower = target.toLowerCase();
  const scored = candidates
    .map(c => {
      const cl = c.toLowerCase();
      let score = 0;
      if (cl.includes(lower) || lower.includes(cl)) score += 3;
      const prefix = Math.min(lower.length, cl.length);
      for (let i = 0; i < prefix; i++) {
        if (lower[i] === cl[i]) score += 0.6;
        else break;
      }
      const setA = new Set(lower);
      const setB = new Set(cl);
      let common = 0;
      for (const ch of setA) if (setB.has(ch)) common++;
      score += common / Math.max(setA.size, setB.size, 1);
      return { name: c, score };
    })
    .filter(x => x.score >= 1.2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  return scored.map(x => x.name);
}

function parseParamList(fn) {
  try {
    const src = Function.prototype.toString.call(fn);
    const m = src.match(/^[^(]*\(([^)]*)\)/s);
    if (!m) return [];
    const inner = m[1].trim();
    if (!inner) return [];
    return inner.split(',').map(raw => {
      const part = raw.trim();
      const [lhs, rhs] = part.split('=').map(s => s?.trim());
      return {
        name: lhs || part,
        kind: part.startsWith('...') ? 'var_positional' : 'positional_or_keyword',
        required: rhs === undefined && !part.startsWith('...'),
        default: rhs ?? null,
        annotation: null,
      };
    });
  } catch {
    return [];
  }
}

export async function introspectNode({ package: pkg, symbol, version = null }) {
  const cleanPkg = String(pkg || '').trim();
  const cleanSym = String(symbol || '').trim();
  const normPkg = cleanPkg.startsWith('node:') ? cleanPkg : 'node:' + cleanPkg;
  if (!ALLOWED_BUILTINS.has(normPkg)) {
    return {
      data_only: true,
      ecosystem: 'node',
      package: cleanPkg,
      symbol: cleanSym,
      requested_version: version,
      installed_version: null,
      version_match: false,
      exists: false,
      suggestions: [...ALLOWED_BUILTINS].slice(0, 5),
      warnings: [`Module '${cleanPkg}' is not in the read-only Node builtin allowlist.`],
    };
  }
  if (!/^[A-Za-z_$][A-Za-z0-9_$.]{0,100}$/.test(cleanSym)) {
    return { data_only: true, error: 'InvalidSymbolName' };
  }

  const mod = await import(normPkg);
  const installed = process.version;
  const versionMatch = !version || installed.includes(version);
  const warnings = version && !versionMatch
    ? [`Requested version '${version}', but local sandbox runs Node '${installed}'.`]
    : [];

  const parts = cleanSym.split('.');
  let obj = mod;
  let parent = mod;
  let missingAt = null;
  for (const part of parts) {
    parent = obj;
    if (obj != null && Object.prototype.hasOwnProperty.call(obj, part)) {
      obj = obj[part];
    } else if (obj != null && part in Object(obj)) {
      obj = obj[part];
    } else {
      missingAt = part;
      break;
    }
  }

  const base = {
    data_only: true,
    ecosystem: 'node',
    package: normPkg,
    symbol: cleanSym,
    requested_version: version,
    installed_version: installed,
    version_match: versionMatch,
    warnings,
  };

  if (missingAt !== null) {
    const pool = parent && typeof parent === 'object'
      ? Object.keys(parent).filter(k => !k.startsWith('_'))
      : [];
    const prefix = cleanSym.includes('.') ? cleanSym.slice(0, cleanSym.lastIndexOf('.') + 1) : '';
    const res = {
      ...base,
      exists: false,
      missing_segment: missingAt,
      suggestions: closeMatches(missingAt, pool).map(s => `${normPkg}.${prefix}${s}`),
    };
    res.evidence_sha256 = createHash('sha256').update(JSON.stringify(res)).digest('hex');
    return res;
  }

  const isFn = typeof obj === 'function';
  const isAsync = isFn && obj.constructor?.name === 'AsyncFunction';
  const params = isFn ? parseParamList(obj) : [];
  const sig = isFn
    ? `${normPkg}.${cleanSym}(${params.map(p => (p.default != null ? `${p.name} = ${p.default}` : p.name)).join(', ')})`
    : `${normPkg}.${cleanSym} (${typeof obj})`;

  const res = {
    ...base,
    exists: true,
    kind: isAsync ? 'async_function' : isFn ? 'callable' : typeof obj,
    signature: sig,
    parameters: params,
    return_annotation: isAsync ? 'Promise<unknown>' : null,
    deprecated: false,
    replacement_hint: null,
    doc_summary: `Node.js ${installed} built-in export (${typeof obj}).`,
    suggestions: [],
  };
  res.evidence_sha256 = createHash('sha256').update(JSON.stringify(res)).digest('hex');
  return res;
}

// Static .d.ts signature & @deprecated parser (zero code execution).
export function inspectDtsFile(dtsPath, pkgName, pkgVersion, symbol) {
  const text = readFileSync(dtsPath, 'utf8');
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `(/\\*\\*[\\s\\S]*?\\*/\\s*)?export\\s+(?:declare\\s+)?(function|const|class)\\s+${escaped}\\s*(\\([^)]*\\)\\s*(?::\\s*[^;{\\n]+)?)?`,
    'm'
  );
  const m = text.match(pattern);
  if (!m) {
    return { data_only: true, ecosystem: 'dts', package: pkgName, installed_version: pkgVersion, symbol, exists: false };
  }
  const jsdoc = m[1] || '';
  const deprecated = /@deprecated/i.test(jsdoc);
  const hintMatch = jsdoc.match(/@deprecated\s+([^\n*]+)/i);
  return {
    data_only: true,
    ecosystem: 'dts',
    package: pkgName,
    installed_version: pkgVersion,
    symbol,
    exists: true,
    kind: m[2],
    signature: `${m[2]} ${symbol}${m[3] ? m[3].trim() : ''}`,
    deprecated,
    replacement_hint: hintMatch ? hintMatch[1].trim() : null,
    evidence_sha256: createHash('sha256').update(m[0]).digest('hex'),
  };
}
