import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createSigner, fromBase64 } from './auth.mjs';
export { sandboxSignature } from '../web/protocol.js';

const description = 'Verified live code signature introspection (offline sandbox only)';
const resource = Object.freeze({ url: '/v1/signature', description, mimeType: 'application/json' });
const price = Object.freeze({
  scheme: 'exact',
  network: 'eip155:8453',
  asset: 'USDC',
  amount: '10000',
  payTo: 'sandbox-only',
  maxTimeoutSeconds: 300,
});
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64');

export function createPayments(clock = Date.now) {
  const signer = createSigner();
  const used = new Map();
  const claims = (nonce, expiry) => JSON.stringify([resource, price, nonce, expiry]);

  function required() {
    const nonce = randomUUID();
    const expires_at = clock() + price.maxTimeoutSeconds * 1000;
    const signature = signer.sign(claims(nonce, expires_at));
    return {
      x402Version: 2,
      mode: 'sandbox',
      accepts: [price],
      resource,
      description,
      extensions: { sandbox: { info: { nonce, expires_at, signature } } },
    };
  }

  function check(header, redeem) {
    const proof = fromBase64(header);
    if (proof?.x402Version !== 2 || proof.mode !== 'sandbox'
        || !isDeepStrictEqual(proof.accepted, price)
        || !isDeepStrictEqual(proof.resource, resource)) return false;
    const { nonce, expires_at, signature } = proof.payload ?? {};
    const now = clock();
    if (typeof nonce !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(nonce)
        || used.has(nonce)
        || !Number.isSafeInteger(expires_at) || expires_at <= now
        || !signer.verify(claims(nonce, expires_at), signature)) return false;
    if (!redeem) return true;
    for (const [id, deadline] of used) {
      if (deadline <= now) used.delete(id);
    }
    // Never evict a live nonce to make room for another voucher.
    if (used.size >= 10000) throw Object.assign(new Error('VoucherCapacity'), { status: 503 });
    used.set(nonce, expires_at);
    return encode({
      success: true,
      mode: 'sandbox',
      network: price.network,
      amount: price.amount,
      asset: price.asset,
      nonce,
      transaction: '',
    });
  }

  return {
    get required() { return required(); },
    valid: header => check(header, false),
    redeem: header => check(header, true),
  };
}
