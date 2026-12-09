# 原生 Sidecar 面板壳层与跨进程重连最小闭环原型（一次性验证件，非生产代码）

> **注意**：本目录为探索地图 `sidecar-refactor` 子票 `#07` 的一次性验证原型（PROTOTYPE），不进入生产构建产物。

## 验证目标（对应三份架构 ADR 的四项核心风险）

1. **稳定语义文件名多文件分包与 Windows 热覆盖**：验证 `esbuild`（`splitting: true`, `format: 'esm'`）稳定文件名分包 + `SidecarApp` 精确路径路由 + `mtime` 缓存读取 + 就地覆盖零 404。
2. **切仓防串台与 `0x0` 隐藏态自适应降频**：验证慢仓/快仓连续切仓时 `switchEpoch` + `AbortController` 丢弃旧仓晚到回包，以及 `innerWidth === 0`（`document.hidden === false`）隐藏态暂停轮询与展开即刷。
3. **单核 Sidecar 换端口重启与薄 MCP 代理容灾**：验证 `127.0.0.1:0` + 256 位 Bearer Token + `Host` 防重绑定 + `sidecar-ipc.json` 原子发现 + 4 秒建连指数退避重连 + 写操作建连后断连绝不重发。
4. **主题亮度探针与 `window.sidecar.*` 交互壳**：验证浅/深色 `--background` 探针、`#root` 覆盖 `preload.js` 的 `body` 内联样式及四大交互动作状态呈现。

## 一键运行

- **自动化实测（Node 24）**：
  ```bash
  node docs/prototype/sidecar-shell/verify-prototype.mts
  ```
- **交互式状态机演示**：直接用浏览器打开 `docs/prototype/sidecar-shell/index.html` 点击引导步骤与自由演练按钮。
