import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createSigCache } from '../src/cache.mjs';
import { inspectDtsFile, parseParamList, introspectNode } from '../src/introspect_node.mjs';
import { runPython } from '../src/inspect.mjs';

test('cache partitions identities, clones every boundary and replaces without eviction', () => {
  const c = createSigCache(2);
  const key = c.makeKey;
  const unique = [['python', null, 'foo', 'bar'], ['python', 'local', 'foo', 'bar'],
    ['python', null, 'foo', 'Bar'], ['python', null, 'Foo', 'bar'], ['node', null, 'foo', 'bar'],
    ['node', '1', 'foo', 'bar'], ['node', '2', 'foo', 'bar']];
  assert.equal(new Set(unique.map(a => key(...a))).size, unique.length);
  assert.equal(key('node', null, 'crypto', 'a'), key('node', null, 'node:crypto', 'a'));
  const v = { a: [1] };
  c.set('a', v).a.push(2);
  v.a.push(3);
  c.get('a').a.push(4);
  c.set('b', v);
  c.set('b', v);
  assert.deepEqual(c.get('a').a, [1]);
  c.set('c', v);
  assert.equal(c.get('a'), null);
  const small = createSigCache(2, 5);
  small.set('x', v);
  assert.equal(small.get('x'), null);
});

test('nested defaults, destructuring, comments and arrows preserve parameter boundaries', () => {
  const list = parseParamList(({ a, b = 3 } = {}, f = (x, y) => [x, y], z = 'a,b=)', ...rest) => f(a, b));
  assert.deepEqual(list.map(p => p.name), ['{ a, b = 3 }', 'f', 'z', '...rest']);
  assert.deepEqual(list.map(p => p.default), ['{}', '(x, y) => [x, y]', "'a,b=)'", null]);
  assert.equal(parseParamList(x => String(x))[0].name, 'x');
  assert.equal(parseParamList(function f(a /* ,) */, b = Math.max(1, 2)) {})[1].default, 'Math.max(1, 2)');
  assert.equal(parseParamList(Math.max), null);
});

test('dts matches complete tokens, adjacent docs and nested multiline types', () => {
  const query = name => inspectDtsFile(new URL('sample.d.ts', import.meta.url), 'p', '1', name);
  for (const name of ['create', 'fake', 'map']) assert.equal(query(name).exists, false);
  assert.equal(query('phantom').exists, false);
  assert.equal(query('withDocs').signature, 'function withDocs(): void');
  assert.equal(query('older').deprecated, true);
  const m = query('mapValues');
  assert.equal(m.deprecated, false);
  assert.ok(m.signature.endsWith('Promise<{ ok: boolean; value: T }>'));
  assert.ok(query('createClientV2').signature.endsWith('{ ok: boolean }'));
});

test('node avoids inherited properties and substring versions', async () => {
  const query = symbol => introspectNode({ package: 'fs', symbol, version: '4' });
  assert.equal((await query('readFile')).version_match, false);
  assert.equal((await query('readFile.toString')).exists, false);
  assert.equal((await query('readFile.constructor')).error, 'InvalidSymbolName');
});

test('worker output and concurrency bounds, abort before/during spawn, slot recovery', async () => {
  const file = fileURLToPath(new URL('worker.py', import.meta.url));
  const controller = new AbortController();
  const run = () => runPython({}, controller.signal, file);
  const jobs = Array.from({ length: 4 }, () => assert.rejects(run(), { status: 499 }));
  await assert.rejects(run(), { status: 503 });
  controller.abort();
  await Promise.all(jobs);
  await assert.rejects(run(), { status: 499 });
  await assert.rejects(runPython({ flood: true }, undefined, file), { status: 413 });
});

test('hung worker is terminated at the deadline', { timeout: 14000 }, async () => {
  const file = fileURLToPath(new URL('worker.py', import.meta.url));
  await assert.rejects(runPython({}, undefined, file), { status: 504 });
});
