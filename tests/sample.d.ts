/**
 * @deprecated Use `createClientV2(options)` since v2.0.0.
 */
export function createLegacyClient(host: string, port?: number): { ok: boolean };

export function createClientV2(options: { host: string; port?: number }): { ok: boolean };

/** @deprecated use newer */
export function old(): void;
// export function fake(): void;
export declare function mapValues<T extends Record<string, unknown>>(
  value: T, transform: (key: string, x: T) => T
): Promise<{ ok: boolean; value: T }>;

export /** inline */ declare function withDocs(): void
/** section */
/** @deprecated use withDocs */
export function older(): void;
/* unclosed comment
export function phantom(): void;
