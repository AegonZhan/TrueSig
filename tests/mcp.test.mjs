import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test('real stdio lifecycle, protocol errors and tool boundaries', { timeout: 30000 }, async t => {
  const child = spawn(process.execPath, ['mcp/server.mjs'], { cwd: new URL('../', import.meta.url), windowsHide: true });
  t.after(() => child.kill());
  const exit = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.on('data', c => { stderr += c; });
  let id = 0;
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  async function packet() {
    const line = await lines.next();
    assert.equal(line.done, false, stderr);
    const reply = JSON.parse(line.value);
    assert.equal(reply.jsonrpc, '2.0');
    return reply;
  }
  async function rpc(method, params, code) {
    send({ method, params, id: ++id });
    const reply = await packet();
    assert.equal(reply.id, id);
    assert.equal(reply.error?.code, code);
    return reply.result;
  }
  async function tool(name, args, fail = false) {
    const result = await rpc('tools/call', { name, arguments: args });
    assert.equal(result.isError, fail, result.content[0].text.slice(0, 200));
    assert.equal(result.content[0].type, 'text');
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    assert.equal(result.structuredContent.data_only, true);
    return result.structuredContent;
  }
  child.stdin.write('{\n');
  assert.equal((await packet()).error.code, -32700);
  child.stdin.write('x'.repeat(16384 + 1) + '\n');
  assert.equal((await packet()).error.code, -32600);
  await rpc('tools/list', {}, -32002);
  const init = await rpc('initialize', {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' },
  });
  assert.equal(init.protocolVersion, '2025-03-26');
  assert.deepEqual(init.capabilities, { tools: {} });
  assert.equal(init.serverInfo.name, 'truesig');
  send({ method: 'notifications/initialized' });
  send({ method: 'ignored/notification' });
  assert.deepEqual(await rpc('ping'), {});
  const { tools } = await rpc('tools/list');
  function checkDescriptions(schema, path) {
    for (const [key, property] of Object.entries(schema.properties ?? {})) {
      const label = path + '.' + key;
      assert.equal(typeof property.description, 'string', label);
      assert.ok(property.description.trim(), label);
      checkDescriptions(property, label);
    }
    if (schema.items) checkDescriptions(schema.items, path + '[]');
  }
  for (const tool of tools) checkDescriptions(tool.inputSchema, tool.name);
  assert.deepEqual(tools.map(t => t.name), ['truesig_exists', 'truesig_signature']);
  assert.ok(tools.every(t => t.inputSchema.type === 'object'));
  assert.ok(tools.every(t => !('oneOf' in t.inputSchema) && !('anyOf' in t.inputSchema) && !('allOf' in t.inputSchema)));
  assert.ok(tools.every(t => t.annotations?.readOnlyHint === true));
  await rpc('unknown', {}, -32601);
  await rpc('tools/call', { name: 'unknown', arguments: {} }, -32602);
  const [a, b] = tools.map(t => t.name);
  const q = { ecosystem: 'python', package: 'json', symbol: 'dumps' };
  assert.equal((await tool(a, q)).cache, 'miss');
  const sig = await tool(b, q);
  assert.equal(sig.cache, 'hit');
  assert.match(sig.signature, /json\.dumps\(/);
  assert.equal(sig.parameters[0].name, 'obj');
  assert.match(sig.evidence_sha256, /^[\da-f]{64}$/);
  assert.equal((await tool(a, { ...q, symbol: 'Dumps' })).exists, false);
  assert.ok((await tool(a, { ...q, symbol: 'dumpp' })).suggestions.includes('json.dumps'));
  assert.equal((await tool(a, { ...q, package: 'optparse', symbol: 'OptionParser' })).deprecated, true);
  const n = { ecosystem: 'node', package: 'crypto', symbol: 'timingSafeEqual' };
  const first = await tool(b, n);
  assert.deepEqual(first.parameters.map(p => p.name), ['a', 'b']);
  assert.equal((await tool(a, { ...n, package: 'node:crypto' })).cache, 'hit');
  for (const [field, size] of [['package', 80], ['symbol', 121], ['version', 80]])
    await tool(b, { ...q, [field]: ' '.repeat(size) + (q[field] ?? '1') }, true);
  await tool(b, { ...q, symbol: [] }, true);
  await tool(b, { ...q, package: 'this' }, true);
  send({ method: 'ping', id: 'string-id' });
  assert.equal((await packet()).id, 'string-id');
  child.stdin.write('null\n');
  assert.equal((await packet()).error.code, -32600);
  child.stdin.end();
  assert.equal((await lines.next()).done, true);
  assert.equal((await exit)[0], 0, stderr);
  assert.equal(stderr, '');
});
