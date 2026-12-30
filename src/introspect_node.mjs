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

// Keep literal contents opaque and preserve offsets for exact source slices.
function tokenize(source) {
  const tokens = [];
  const pattern = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|=>|\.\.\.|[\w$]+|[^\s]/g;
  for (const match of source.matchAll(pattern)) {
    const value = match[0];
    if (value.startsWith('//') || value.startsWith('/*') && !value.startsWith('/**')) continue;
    tokens.push({ value, start: match.index, end: match.index + value.length });
  }
  return tokens;
}

function boundary(tokens, start, stops, types = false) {
  const stack = [];
  const pairs = new Map([['(', ')'], ['{', '}'], ['[', ']']]);
  if (types) pairs.set('<', '>');
  for (let i = start; i < tokens.length; i++) {
    const { value } = tokens[i];
    if (!stack.length && stops.includes(value)) return i;
    if (pairs.has(value)) stack.push(pairs.get(value));
    else if (stack.at(-1) === value) stack.pop();
  }
  return tokens.length;
}

export function parseParamList(fn) {
  const src = Function.prototype.toString.call(fn);
  if (src.includes('[native code]')) return null;
  const tokens = tokenize(src).filter(t => !t.value.startsWith('/**'));
  const isClass = tokens[0]?.value === 'class';
  const open = isClass ? tokens.findIndex(t => t.value === 'constructor') + 1
    : tokens.findIndex(t => t.value === '(' || t.value === '=>');
  if (open < 0 || isClass && !open) return null;
  const single = tokens[open].value === '=>';
  const params = [];
  for (let i = single ? open - 1 : open + 1; i < tokens.length && tokens[i].value !== ')';) {
    const nameEnd = single ? open : boundary(tokens, i, ['=', ',', ')']);
    const hasDefault = tokens[nameEnd]?.value === '=';
    const end = hasDefault ? boundary(tokens, nameEnd + 1, [',', ')']) : nameEnd;
    if (end === tokens.length || nameEnd === i) return null;
    const rest = tokens[i].value === '...';
    params.push({
      name: src.slice(tokens[i].start, tokens[nameEnd - 1].end),
      kind: rest ? 'var_positional' : 'positional_or_keyword',
      required: !hasDefault && !rest,
      default: hasDefault ? src.slice(tokens[nameEnd + 1].start, tokens[end - 1].end) : null,
      annotation: null,
    });
    if (tokens[end].value !== ',') break;
    i = end + 1;
  }
  return params;
}

export async function introspectNode({ package: pkg, symbol, version = null }) {
  if (typeof pkg !== 'string' || !/^(?:node:)?[\w-]+(?:\/[\w-]+)*$/.test(pkg) || pkg.length > 80
      || version !== null && (typeof version !== 'string' || !/^[\w.+-]{1,80}$/.test(version)))
    return { data_only: true, error: 'InvalidQuery' };
  if (typeof symbol !== 'string' || symbol.length > 121 || !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(symbol)
      || symbol.split('.').some(k => ['__proto__', 'constructor', 'caller', 'arguments'].includes(k)))
    return { data_only: true, error: 'InvalidSymbolName' };
  const cleanSym = symbol;
  const normPkg = pkg.startsWith('node:') ? pkg : 'node:' + pkg;
  if (!ALLOWED_BUILTINS.has(normPkg)) {
    return {
      data_only: true,
      ecosystem: 'node',
      package: normPkg,
      symbol: cleanSym,
      requested_version: version,
      installed_version: null,
      version_match: false,
      exists: false,
      suggestions: [...ALLOWED_BUILTINS].slice(0, 5),
      warnings: [`Module '${normPkg}' is not in the read-only Node builtin allowlist.`],
    };
  }

  const mod = await import(normPkg);
  const installed = process.version;
  const wanted = version?.replace(/^v/, '');
  const versionMatch = !version || installed.slice(1) === wanted || installed.slice(1).startsWith(wanted + '.');
  const warnings = version && !versionMatch
    ? [`Requested version '${version}', but local sandbox runs Node '${installed}'.`]
    : [];

  const parts = cleanSym.split('.');
  let obj = mod;
  let parent = mod;
  let missingAt = null;
  let matched = 0;
  for (const part of parts) {
    parent = obj;
    const descriptor = obj == null ? null : Object.getOwnPropertyDescriptor(obj, part);
    if (descriptor && 'value' in descriptor) {
      obj = descriptor.value;
      matched++;
    } else if (descriptor) {
      return { data_only: true, error: 'AccessorNotEvaluated' };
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
    const pool = parent && ['function', 'object'].includes(typeof parent)
      ? Object.getOwnPropertyNames(parent).filter(k => !k.startsWith('_'))
      : [];
    const prefix = parts.slice(0, matched).map(p => p + '.').join('');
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
  let params = isFn ? parseParamList(obj) : [];
  // V8 exposes no source for native bindings. Use the documented two-argument API.
  if (normPkg === 'node:crypto' && cleanSym === 'timingSafeEqual') {
    params = ['a', 'b'].map(name => ({
      name, kind: 'positional_only', required: true, default: null, annotation: null,
    }));
  }
  if (!params) warnings.push('Parameter names unavailable for this native or opaque function.');
  const sig = !params ? `${normPkg}.${cleanSym}(…)` : isFn
    ? `${normPkg}.${cleanSym}(${params.map(p => (p.default != null ? `${p.name} = ${p.default}` : p.name)).join(', ')})`
    : `${normPkg}.${cleanSym} (${typeof obj})`;

  const res = {
    ...base,
    exists: true,
    kind: isAsync ? 'async_function' : isFn ? 'callable' : typeof obj,
    signature: sig,
    parameters: params ?? [],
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
  const tokens = tokenize(text);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].value !== 'export') continue;
    let j = i + 1;
    while (tokens[j]?.value.startsWith('/**')) j++;
    if (tokens[j]?.value === 'declare') j++;
    while (tokens[j]?.value.startsWith('/**')) j++;
    const kind = tokens[j]?.value;
    if (!['function', 'class', 'const'].includes(kind) || tokens[j + 1]?.value !== symbol) continue;
    const prev = tokens[i - 1]?.value;
    const doc = prev?.startsWith('/**') ? prev : '';
    const end = boundary(tokens, j + 2, [';', 'export', ...(kind === 'class' ? ['{'] : [])], true);
    let last = end - 1;
    while (tokens[last].value.startsWith('/**')) last--;
    const signature = text.slice(tokens[j].start, tokens[last].end);
    const hint = doc.match(/@deprecated\b\s*([^*\r\n]*)/i);
    return {
      data_only: true, ecosystem: 'dts', package: pkgName, installed_version: pkgVersion, symbol,
      exists: true, kind, signature, deprecated: Boolean(hint), replacement_hint: hint?.[1].trim() || null,
      evidence_sha256: createHash('sha256').update(doc + signature).digest('hex'),
    };
  }
  return { data_only: true, ecosystem: 'dts', package: pkgName, installed_version: pkgVersion, symbol, exists: false };
}
