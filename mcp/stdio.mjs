import pkg from '../package.json' with { type: 'json' };
import { once } from 'node:events';

const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const error = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const decoder = new TextDecoder('utf8', { fatal: true });

// Bound input before decoding. Discard oversized frames through the next LF.
async function* frames(limit) {
  let parts = [], bytes = 0;
  for await (const chunk of process.stdin) {
    let start = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const slice = chunk.subarray(start, lf < 0 ? chunk.length : lf);
      bytes += slice.length;
      if (bytes <= limit) parts.push(slice);
      if (lf < 0) break;
      yield bytes > limit ? null : Buffer.concat(parts);
      parts = [];
      bytes = 0;
      start = lf + 1;
    }
  }
  if (bytes) yield bytes > limit ? null : Buffer.concat(parts);
}

function toolResult(data, isError) {
  const structuredContent = { ...data, data_only: true };
  return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent, isError };
}

export async function serve(name, tools, call, limit = 16384) {
  let state = 'new';
  let protocolVersion = '2025-03-26';
  async function dispatch(msg) {
    const { id, method, params = {} } = msg ?? {};
    if (!object(msg) || msg.jsonrpc !== '2.0' || typeof method !== 'string'
        || id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id))
      return error(null, -32600, 'Invalid Request');
    if (id === undefined) {
      if (method === 'notifications/initialized' && state === 'starting' && object(params)) state = 'ready';
      return;
    }
    const ok = result => ({ jsonrpc: '2.0', id, result });
    const invalid = () => error(id, -32602, 'Invalid params');
    if (!object(params)) return invalid();
    switch (method) {
      case 'initialize':
        if (state !== 'new') return error(id, -32600, 'Already initialized');
        if (typeof params.protocolVersion !== 'string') return invalid();
        if (['2025-06-18', '2025-11-25'].includes(params.protocolVersion)) protocolVersion = params.protocolVersion;
        state = 'starting';
        return ok({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: pkg.version } });
      case 'ping': return ok({});
      case 'tools/list':
      case 'tools/call':
        if (state !== 'ready') return error(id, -32002, 'Not initialized');
        if (method === 'tools/list') return ok({ tools });
        if (!tools.some(tool => tool.name === params.name) || !object(params.arguments)) return invalid();
        try {
          return ok(toolResult(await call(params.name, params.arguments), false));
        } catch (err) {
          return ok(toolResult({ error: err.status ? err.message : 'ToolFailed' }, true));
        }
      default: return error(id, -32601, 'Method not found');
    }
  }

  // Serialize calls and observe output backpressure, including pipelined requests.
  async function write(text) {
    if (!process.stdout.write(text)) await once(process.stdout, 'drain');
  }
  for await (const raw of frames(limit)) {
    if (!raw) {
      await write(JSON.stringify(error(null, -32600, 'Frame too large')) + '\n');
      continue;
    }
    let msg;
    try { msg = JSON.parse(decoder.decode(raw)); }
    catch {
      await write(JSON.stringify(error(null, -32700, 'Parse error')) + '\n');
      continue;
    }
    const batch = Array.isArray(msg);
    if (batch && (!msg.length || protocolVersion !== '2025-03-26' || msg.length > 32)) {
      await write(JSON.stringify(error(null, -32600, 'Invalid batch')) + '\n');
      continue;
    }
    let sent = false;
    for (const item of batch ? msg : [msg]) {
      const reply = await dispatch(item);
      if (!reply) continue;
      await write((batch ? sent ? ',' : '[' : '') + JSON.stringify(reply));
      sent = true;
    }
    if (sent) await write(batch ? ']\n' : '\n');
  }
}
