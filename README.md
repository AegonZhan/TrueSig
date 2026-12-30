# TrueSig

A deterministic **real-code API signature verifier** for AI agents — built to stop LLMs from calling hallucinated functions or outdated parameter orders.

- **Read-only introspection** against trusted pre-installed Python (`inspect` + `importlib.metadata`) and allowlisted Node.js built-in modules (`node:crypto`, `node:fs`, `node:http`, etc.), plus static `.d.ts` `@deprecated` parsing. **Zero remote `pip`/`npm` installs.**
- **Bounded deterministic cache** (`cache: "miss" -> "hit"`) so identical `ecosystem@version::package::symbol` queries cost near zero on repeat calls.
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
node --test tests/*.test.mjs
```

## MCP stdio

Run with Node 24 from the repository root. Claude Code, Cursor and Antigravity can use this local configuration. Adjust the script path if the client starts elsewhere. For a Smithery local stdio adapter, use the same command and args. No HTTP gateway is needed.

```json
{
  "mcpServers": {
    "truesig": { "command": "node", "args": ["mcp/server.mjs"] }
  }
}
```

`truesig_exists` and `truesig_signature` accept the arguments below plus optional string `version`. Local stdio directly invokes the inspector. Only HTTP uses the 402 gate. Cache limits are 2000 entries and 16 MiB serialized per process. Python uses `PYTHON_BIN` or `python` with `-I`. Imports execute initialization code. Only modules trusted in `engine/introspect_py.py` are enabled. Operators may extend `TRUESIG_TRUSTED_MODULES` with comma-separated exact trusted names. Check `warnings` when a native signature is opaque (`…`).

```json
{"ecosystem":"python","package":"json","symbol":"dumps"}
```
