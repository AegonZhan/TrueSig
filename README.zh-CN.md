# TrueSig（真签名）

面向编程 AI Agent 的确定性 **真实代码签名核验网关**——专治大模型编造不存在的函数、记混参数顺序和误用弃用 API。

- **只读真实内省**：直接读取已信任的 Python 模块（`inspect` + `importlib.metadata`）与白名单 Node 内置模块（`node:crypto`、`node:fs` 等），并附静态 `.d.ts` `@deprecated` 解析。**严禁远程 `pip`/`npm` 安装。**
- **确定性有界缓存**：相同 `ecosystem@version::package::symbol` 首次 `cache: "miss"`，驻留期间后续 `cache: "hit"`，边际成本趋近于零。
- **双轨 `HTTP 402` 通行证**：
  1. **轨 A · Work-for-Access**：必须带 `X-Owner-Consent` 主人一次性授权 -> 完成金标题微任务 -> 签发 `X-Access-Receipt`（5 credits）。
  2. **轨 B · x402 v2 沙盒**：标准 `PAYMENT-REQUIRED`（`eip155:8453` / `USDC` / `10000` 即 `0.01 USDC`，沙盒模式零真钱零私钥）。

## 快速启动

```sh
node src/server.mjs --port 8788
# 浏览器打开 http://127.0.0.1:8788/
```

## 命令行

```sh
node bin/truesig-agent.mjs discover --url http://127.0.0.1:8788
node bin/truesig-agent.mjs exists python json parse_strict --url http://127.0.0.1:8788
node bin/truesig-agent.mjs sig-via-work python json dumps --url http://127.0.0.1:8788 --owner-id demo-owner
node bin/truesig-agent.mjs sig-via-x402-sandbox node node:crypto timingSafeEqual --url http://127.0.0.1:8788
```

## 测试

```sh
python -m unittest discover -s tests -v
node --test tests/*.test.mjs
```

## MCP stdio

在仓库根目录用 Node 24 启动。Claude Code、Cursor、Antigravity 可用以下本地配置。若宿主的工作目录不同，将脚本路径改为实际位置。Smithery 的本地 stdio 适配器使用相同的 command 和 args。无需启动 HTTP 网关。

```json
{
  "mcpServers": {
    "truesig": { "command": "node", "args": ["mcp/server.mjs"] }
  }
}
```

`truesig_exists` 和 `truesig_signature` 都接受下方参数，可再加字符串 `version`。本地进程直接调用内省引擎，HTTP 402 仅用于 HTTP。缓存最多 2000 项或 16 MiB 序列化数据，重启清空。Python 用 `PYTHON_BIN` 或 `python`，以 `-I` 运行。导入会运行模块初始化代码，仅限 `engine/introspect_py.py` 中的可信模块。管理员可用 `TRUESIG_TRUSTED_MODULES` 追加英文逗号分隔的完整模块名。原生函数可能不公开签名，遇到 `…` 请查看 `warnings`。

```json
{"ecosystem":"python","package":"json","symbol":"dumps"}
```
