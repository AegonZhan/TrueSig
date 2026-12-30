import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWorkPool } from './work_pool.mjs';

export function createSigner() {
  const key = randomBytes(32);
  const sign = data => createHmac('sha256', key).update(data).digest('base64url');
  function verify(data, signature) {
    if (typeof signature !== 'string' || !/^[\w-]{43}$/.test(signature)) return false;
    return timingSafeEqual(Buffer.from(signature), Buffer.from(sign(data)));
  }
  return { sign, verify };
}

export function fromBase64(header) {
  if (typeof header !== 'string' || !header.length || header.length > 8192) return;
  const bytes = Buffer.from(header, 'base64');
  if (bytes.toString('base64') !== header) return;
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return; }
}

function reject(status, code, reputation) {
  throw Object.assign(new Error(code), { status, reputation });
}

function consent(header, now) {
  let value;
  try { value = JSON.parse(header); } catch { value = fromBase64(header); }
  const { owner_id, scope, max_tasks_per_day, expires_at } = value ?? {};
  const stamp = typeof expires_at === 'string' &&
    /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.exec(expires_at);
  const date = stamp && Date.parse(stamp[1]);
  const expiry = Number.isFinite(date) && new Date(date).toISOString().startsWith(stamp[1])
    ? Date.parse(expires_at) : NaN;
  const scopes = Array.isArray(scope) ? scope : [scope];
  if (typeof owner_id !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(owner_id)
      || scopes.length !== 1 || scopes[0] !== 'public-data-cleaning'
      || !Number.isInteger(max_tasks_per_day) || max_tasks_per_day < 1 || max_tasks_per_day > 50
      || !(expiry > now)) reject(403, 'OwnerConsentRequired');
  return { owner_id, limit: max_tasks_per_day, expiry };
}

export function createAuth(clock = Date.now) {
  const signer = createSigner();
  const pool = createWorkPool();
  const accounts = new Map();
  const receipts = new Map();

  function challenge(header) {
    const now = clock();
    const { owner_id, limit, expiry } = consent(header, now);
    for (const [id, account] of accounts) {
      if (account.last + 86_400_000 <= now) accounts.delete(id);
    }
    if (!accounts.has(owner_id)) {
      if (accounts.size >= 1000) reject(429, 'OwnerCapacity');
      accounts.set(owner_id, { owner_id, reputation: 100, failures: 0, cooldown: 0, recent: [] });
    }
    const owner = accounts.get(owner_id);
    const day = Math.floor(now / 86_400_000);
    if (owner.day !== day) Object.assign(owner, { day, issued: 0 });
    owner.recent = owner.recent.filter(time => time + 60_000 > now);
    if (owner.cooldown > now || owner.recent.length >= 10) reject(429, 'RateLimited', owner.reputation);
    if (owner.issued >= limit) reject(429, 'DailyQuota', owner.reputation);
    owner.issued++;
    owner.recent.push(now);
    owner.last = now;
    return pool.issue(owner, now, expiry);
  }

  function submit(answer) {
    const now = clock();
    const job = pool.take(answer?.challenge_id, now);
    if (!job) reject(403, 'InvalidOrUsedChallenge');
    const { owner } = job;
    if (owner.cooldown > now) reject(429, 'RateLimited', owner.reputation);
    const failure = pool.grade(job, answer);
    if (failure) {
      owner.reputation = Math.max(0, owner.reputation - 10);
      if (++owner.failures >= 3) {
        owner.cooldown = now + 60_000;
        owner.failures = 0;
        reject(429, 'RateLimited', owner.reputation);
      }
      reject(403, failure, owner.reputation);
    }
    owner.failures = 0;
    owner.reputation = Math.min(100, owner.reputation + 1);
    for (const [token, grant] of receipts) {
      if (grant.expiry <= now) receipts.delete(token);
    }
    const expiry = now + 3_600_000;
    const credits = 5;
    const expires_at = new Date(expiry).toISOString();
    const payload = Buffer.from(JSON.stringify({
      id: randomUUID(), owner_id: owner.owner_id, credits, expires_at,
    })).toString('base64url');
    receipts.set(payload, { expiry, credits });
    return { receipt: payload + '.' + signer.sign(payload), credits, reputation: owner.reputation, expires_at };
  }

  function check(receipt, consume) {
    if (typeof receipt !== 'string') return false;
    const parts = receipt.split('.');
    const grant = receipts.get(parts[0]);
    if (!grant || parts.length !== 2 || grant.expiry <= clock() || !signer.verify(...parts)) return false;
    if (consume && --grant.credits === 0) receipts.delete(parts[0]);
    return true;
  }

  return { challenge, submit, valid: token => check(token, false), spend: token => check(token, true) };
}
