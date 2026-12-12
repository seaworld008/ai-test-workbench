# 常见故障与排障速查表 (`troubleshooting.md`)

> [English Version](./troubleshooting.en.md) · [简体中文主文档](../README.md)

| 故障现象 | 首先检查 | 解决原则 |
|---|---|---|
| `doctor` 提示 `ENGINE_VERSION_MISMATCH` | 核对提示中的引擎路径、实测版本和锁定版本 | 若来源是 `AITEST_CBM_BIN`，清除或更新该变量。在本机终端执行 `aitw mcp install-engine --engine codebase-memory-mcp`，再运行一致性检查。 |
| 浏览器缺失或启动失败 | `cd qa && npx playwright --version`、`npx playwright install chromium` | 保持锁定版本与浏览器缓存一致，禁止关闭 TLS 校验 |
| Windows PowerShell 报 `.cmd` `EINVAL` 或执行策略错误 | `node -v`、`npx ai-test-workbench@6.9.13 doctor` | CLI 直接通过 `process.execPath` 调度 `cli.js`，全程 `shell: false` |
| Windows Defender / EDR 拦截 `codebase-memory-mcp.exe` 或报祖先目录 NTFS ACL 校验失败 | `npx ai-test-workbench@6.9.13 mcp engine-status`、`npx ai-test-workbench@6.9.13 doctor` | 侧车安装于 `%LOCALAPPDATA%\aitw\bin\cbm\<ver>\`（绝不在 `.aitest/` 内），按安全策略加白；受限祖先 ACL 会自动回退 `%SystemDrive%\aitw-{rt,cbm}` 并用 `icacls` 设仅当前用户可写（亦可通过 `AITEST_DATA_DIR` 或 `AITEST_CBM_BIN_DIR` / `AITEST_CBM_RUNTIME_DIR` / `AITEST_CBM_CACHE_DIR` 迁移到指定目录） |
| WSL 已安装但 Windows 提示找不到浏览器 | `which node` vs `where.exe node` | Windows 原生与 WSL 拥有独立的 Node 与 `ms-playwright` 缓存，须分别安装 |
| `init` 报 `qa/` 冲突阻断（退出码 `2`） | `<repo>/qa` 下存在非 Playwright 文件 | 传 `--qa-dir e2e-qa` 在独立目录初始化，绝不强覆原有文件 |
| `update-agents` 退出码 `2` 并提示 `CONFLICT` | `*.aitest-new` 与 `qa/.aitest/agents-manifest.json` | 保留你的手改定义，人工对比合并 `*.aitest-new` 或明确加 `--force` |
| `e2e`/`api` 启动即报 Config Error | `qa/.env` 中 `TEST_BASE_URL` 与 `TEST_ALLOWED_HOSTS` | 在线套件禁止未配 URL 静默 skip；配置测试服或改跑 `--suite smoke` |
| `stdio` MCP 客户端解析 JSON 失败 | 确认版本号为 v4.0+、不要在 `mcp-serve` 前打印调试内容 | v4.0 通过 `AITEST_MCP_CAPTURED_STDIO=1` 自动隔离控制台与子进程 stdout |
| MCP HTTP 模式返回 `403` 或 `401` | 请求头 `Origin` 与 `Authorization: Bearer ...` | 将前端 Origin 加入 `AITEST_MCP_ALLOWED_ORIGINS` 或传匹配 `--auth-token` |
| 自定义断言函数被 ESLint `expect-expect` 误报 | `qa/aitest.config.json` -> `assertFunctionNames` | 用 `expect*`/`assert*`/`verify*` 命名辅助函数或在配置白名单登记 |
| Jenkins Docker 提示浏览器版本不匹配 | `Jenkinsfile` 镜像标签 vs `qa/package-lock.json` | 严格对齐 `mcr.microsoft.com/playwright:v1.65.2-noble` |
| `gh attestation verify` 报错 404 / 未找到证明 | 校验命令是否缺少 `--predicate-type` 参数 | 本工作台 T2 证明使用自定义类型，须显式加 `--predicate-type https://github.com/seaworld008/ai-test-workbench/verdict/v1`（不带该参数会查询默认类型导致 404） |
| `TEST_STRICT_READONLY=1` 拦截幂等写接口 | `qa/.env` 中的 `TEST_SAFE_WRITE_PATHS` | 严格只读模式下，语言切换等幂等、无业务副作用的 POST 路径须显式加入 `TEST_SAFE_WRITE_PATHS` 白名单（逗号分隔） |
| `auth-login --cdp-url` 返回 `CDP_UNREACHABLE` | Chrome 是否使用独立 `--remote-debugging-port=9222` 与 `--user-data-dir` 启动 | 运行期需复用已登录浏览器时，先以独立调试端口及独立 `--user-data-dir` 启动浏览器并访问测试站；否则改用交互式 `auth-login` |
| 在工作台源码仓目录内执行 `npx ai-test-workbench@6.9.13` 自解析异常 | 当前工作目录是否为 `ai-test-workbench` 本身 | 在工作台源码仓内直接使用 `node tools/aitest.mjs <cmd>`；在外部业务项目目录下使用 `npx ai-test-workbench@6.9.13 <cmd>` |
