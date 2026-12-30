// Shared by browser console and CLI client. Public input records only.
export function solveWork({ challenge_id, canary, task }) {
  const clean = record => ({
    name: record.name.trim().replace(/\s+/g, ' '),
    code: record.code.trim().toUpperCase(),
  });
  return { challenge_id, canary: clean(canary), task: clean(task) };
}

export function sandboxSignature(required) {
  if (required.mode !== 'sandbox' || required.x402Version !== 2) {
    throw new Error('SandboxOnly');
  }
  return btoa(JSON.stringify({
    x402Version: 2,
    mode: 'sandbox',
    resource: required.resource,
    accepted: required.accepts[0],
    payload: required.extensions.sandbox.info,
  }));
}
