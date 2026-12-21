# CLAUDE.md

@AGENTS.md

本文件是给 Claude Code 的项目工作指南。上面的导入是**硬规则**（架构边界、工作树、验证、渲染层、事件日志、设计系统）；本文件只补它没覆盖的部分：行为纪律、命令速查、代码与插件地图。

## 项目一句话

Cairn 是一个可重放、可审计的 AI 编码 agent：`src/` 是事件溯源内核（Electron-free），`apps/desktop/` 是 macOS 桌面壳，CLI 入口是 `bin/cairn.mjs`。每轮对话落成 JSONL，事件 id = 1-based 行号，`replay()` 原样读回。Node `>=20.11 <25`，pnpm 11.21.0（事实源：`package.json`）。

## 行为纪律

改编自 [Karpathy guidelines](https://github.com/multica-ai/andrej-karpathy-skills)。非平凡任务默认全用；一行修 typo 这类小事按常识省略。

### 1. 先想再写

- 动手前把假设写出来；不确定就问，不替用户静默选一个解释。
- 存在多种合理解法时列出取舍再选；有更简单的方案就直说。
- 需求自相矛盾或看不懂时停下来点名，不猜着往下做。

### 2. 简单优先

- 只写解决当前问题的最小代码：不加没人要的功能、抽象、配置项。
- 200 行能压到 50 行就重写；单次使用的代码不抽公共层。
- 优先复用仓库已有的 helper、脚本和模式；不为几行代码新增依赖。

### 3. 外科手术式改动

- 每一行改动都能追溯到本次请求；不顺手重构、不重排相邻代码、不改无关格式。
- 发现无关死代码只说，不删；自己改动产生的孤儿 import/变量要清掉。
- 保留其他会话的未提交改动；不 reset、不 stash、不把它们卷进本次提交。

### 4. 目标驱动执行

- 把任务翻译成可验证的成功标准：先写复现测试再修，或先定验收命令再改。
- 多步任务先给「步骤 → 验证」计划；每步跑对应检查。
- 收尾报告实际跑过的命令、真实断言数、失败/跳过/未证项；不把「应该能过」写成「已通过」。

## 命令

从仓库根目录跑。提交前默认 `pnpm verify`。

| 目的 | 命令 |
|---|---|
| 公开 CI L1 全套 | `pnpm verify` |
| 只做类型检查 | `pnpm typecheck` |
| 核心测试 | `pnpm test` |
| 核心测试（8GB 机器可复现读数） | `pnpm test:capped` |
| 桌面测试 + 边界检查 | `pnpm --filter cairn-desktop test` |
| 渲染层规则 | `pnpm renderer-layer-check` |
| 插件运行时验收 | `pnpm plugins-check` |
| 桌面构建 / 冒烟 | `pnpm --filter cairn-desktop build` / `pnpm --filter cairn-desktop smoke` |
| 维护者发布认证（测 HEAD，先提交） | `pnpm mutate-verify` / `pnpm head-cert-check` |

核心测试只证明核心；改桌面必须再跑桌面测试。

## 代码地图

- `src/agent/` — 事件循环、编排、worker、压缩、判卷
- `src/events/` — append-only 事件流 + 重放 / 分叉
- `src/tools/` — 静态 19 个工具 + 运行时注入
- `src/permissions/` — L0–L4 固定序权限判定
- `src/providers/` — provider 适配器与模型注册表
- `src/main/` — Electron-free 应用服务（装配根）
- `src/agent/plugins/` — 插件运行时：发现 → 信任 → hook / MCP / skill
- `apps/desktop/` — Electron 主进程、preload、React 渲染层
- `scripts/` — 门禁、验收与维护脚本
- `docs/CODE-WIKI.md` — 架构索引；`docs/adr/` — 决策记录；`docs/TESTING.md` — 验证分层

## 插件

- 仓库自带三个 first-party MCP 插件：`plugins/office-pptx`、`plugins/office-docx`、`plugins/office-xlsx`。每个含 `.claude-plugin/plugin.json`、`.mcp.json` 与 `server/index.mjs`；manifest 是 Claude Code `plugin.json` 的超集（未知字段警告、不阻断）。
- 一个插件容器可装 skill / prompt / hook / agent 四类内容；MCP 是唯一外部协议。skill 调用名是 `/plugin:skill`，MCP 工具名是 `mcp__plugin_<plugin>_<server>__<tool>`。
- 信任门 fail-closed：未信任插件只列出，不跑 hook、不连 MCP；项目信任表必须落在工作区之外。
- skill 渐进披露：常驻上下文只有路由清单（1536 字符），触发后才注入全文。
- 改 `src/agent/plugins/` 或插件加载逻辑，跑 `pnpm plugins-check`；它覆盖发现、skill、hook、信任门、MCP 与权限门。

## 改动前的三个入口

- 改事件形状、重放、分叉、游标：先读 `AGENTS.md` 的 Event log 一节和 `docs/adr/0005-log-structural-records.md`。
- 改桌面渲染层：先读 `AGENTS.md` 的 Renderer layering 一节；超行数上限先拆文件。
- 改设计系统 / CDS 适配：先读 `AGENTS.md` 的 Design-system parity 一节；验收用 `apps/desktop/scripts/cds-values-probe.cjs` 量真实 `getComputedStyle`。

## 不要做

- 不提交密钥、私有会话、真实用户数据或本机绝对路径。
- 不提交或推送，除非用户明确要求。
- 其余禁区（冻结 fixtures、弱化断言、core 引 UI、手改 `tokens.css`）见 `AGENTS.md`，不要绕过。
