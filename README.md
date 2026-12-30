# TrueSig

A deterministic **real-code API signature verifier** for AI agents — built to stop LLMs from calling hallucinated functions or outdated parameter orders.

- **Read-only introspection** against pre-installed Python (`inspect` + `importlib.metadata`) and allowlisted Node.js built-in modules (`node:crypto`, `node:fs`, `node:http`, etc.), plus static `.d.ts` `@deprecated` parsing. **Zero remote `pip`/`npm` installs.**
- **Infinite deterministic cache** (`cache: "miss" -> "hit"`) so identical `ecosystem@version::package::symbol` queries cost near zero on repeat calls.
- **Dual-rail HTTP 402 access** behind `/v1/signature`:
  1. **Rail A · Work-for-Access**: explicit `X-Owner-Consent` -> gold canary microtask -> HMAC-signed `X-Access-Receipt` (5 credits).
  2. **Rail B · x402 v2 Sandbox**: standard `PAYMENT-REQUIRED` (`eip155:8453`, `USDC`, `10000` = `0.01 USDC`, sandbox mode only — no real money or private keys).

## Quick start

```sh
# Optional: specify Python binary via PYTHON_BIN
node src/server.mjs --port 8788
# Open http://127.0.0.1:8788/
```

## CLI

```sh
node bin/truesig-agent.mjs discover --url http://127.0.0.1:8788
node bin/truesig-agent.mjs exists python json parse_strict --url http://127.0.0.1:8788
node bin/truesig-agent.mjs sig-via-work python json dumps --url http://127.0.0.1:8788 --owner-id demo-owner
node bin/truesig-agent.mjs sig-via-x402-sandbox node node:crypto timingSafeEqual --url http://127.0.0.1:8788
```

## Tests

```sh
python -m unittest discover -s tests -v
node --test tests/truesig.test.mjs
```
