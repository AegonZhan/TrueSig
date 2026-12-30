# TrueSig（真签名）

面向编程 AI Agent 的确定性 **真实代码签名核验网关**——专治大模型编造不存在的函数、记混参数顺序和误用弃用 API。

- **只读真实内省**：直接读取已安装的 Python 模块（`inspect` + `importlib.metadata`）与白名单 Node 内置模块（`node:crypto`、`node:fs` 等），并附静态 `.d.ts` `@deprecated` 解析。**严禁远程 `pip`/`npm` 安装，零 RCE。**
- **确定性无限缓存**：相同 `ecosystem@version::package::symbol` 首次 `cache: "miss"`，后续永久 `cache: "hit"`，边际成本趋近于零。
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
node --test tests/truesig.test.mjs
```
