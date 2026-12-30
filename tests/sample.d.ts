/**
 * @deprecated Use `createClientV2(options)` since v2.0.0.
 */
export function createLegacyClient(host: string, port?: number): { ok: boolean };

export function createClientV2(options: { host: string; port?: number }): { ok: boolean };
