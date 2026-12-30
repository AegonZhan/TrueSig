import { randomInt, randomUUID } from 'node:crypto';

const gold = [
  ['  North    Library ', ' lib-12 ', 'North Library', 'LIB-12'],
  ['<b>East</b>   Pier ', ' pr-07', 'East Pier', 'PR-07'],
  [' Civic   Hall ', ' hl-23 ', 'Civic Hall', 'HL-23'],
  [' City    Museum ', ' mu-14 ', 'City Museum', 'MU-14'],
];
const records = [
  [' <i>Garden</i>   Gate ', ' gg-03 '],
  [' River\t  Crossing ', ' rc-52 '],
  ['Central    Station  ', ' st-28 '],
  [' Old  Mill ', ' ml-80'],
];

const pick = items => items[randomInt(items.length)];
const strip = text => text.replace(/<[^>]*>/g, '').replace(/\p{C}/gu, ' ');
const record = ([name, code]) => ({ name: strip(name), code: strip(code), data_only: true });

function conforms(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 2
    && typeof value.name === 'string' && value.name.length <= 64
    && /^[A-Za-z]+(?: [A-Za-z]+)*$/.test(value.name)
    && typeof value.code === 'string' && /^[A-Z]{2,3}-[0-9]{2}$/.test(value.code);
}

export function createWorkPool() {
  const pending = new Map();

  function issue(owner, now, consentExpiry) {
    for (const [id, job] of pending) {
      if (job.expiry <= now) pending.delete(id);
    }
    const challenge_id = randomUUID();
    const expiry = Math.min(consentExpiry, now + 120_000);
    const label = pick(gold);
    const task = record(pick(records));
    pending.set(challenge_id, { owner, expiry, label, task });
    return {
      challenge_id,
      expires_at: new Date(expiry).toISOString(),
      canary: record(label),
      task: { ...task },
      data_only: true,
      instructions: 'For each record return only name (trim, collapse spaces) and code (trim, uppercase).',
    };
  }

  function take(id, now) {
    const job = pending.get(id);
    pending.delete(id);
    if (job && job.expiry > now) return job;
  }

  function grade({ label, task }, answer) {
    if (!answer || Object.keys(answer).length !== 3 || !conforms(answer.canary) || !conforms(answer.task)) {
      return 'InvalidWorkSchema';
    }
    if (answer.canary.name !== label[2] || answer.canary.code !== label[3]) return 'CanaryFailed';
    if (answer.task.name !== task.name.trim().replace(/\s+/g, ' ')
        || answer.task.code !== task.code.trim().toUpperCase()) return 'TaskMismatch';
  }

  return { issue, take, grade };
}
