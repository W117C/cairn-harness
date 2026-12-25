# Cairn 项目介绍与设计文档

> 适用版本：`1.0.0`（`package.json`；桌面 IPC 协议 v62）
> 文档日期：2026-12-25（原 2026-12-22）
> 依据范围：本仓库当前检出的源码、`README.md`、`AGENTS.md`、`CLAUDE.md`、`docs/` 与 `apps/desktop/PRODUCT.md`。
> 说明：本文是**架构与设计说明**，不是新的规范来源。字段、常量、门禁名单与行为以代码和对应 ADR 为准；出现冲突时以源码与测试为准。
> 本轮修订：协议 v59→v62；invoke 通道 174→177。

---

## 目录

1. [项目概览](#1-项目概览)
2. [快速开始](#2-快速开始)
3. [总体架构](#3-总体架构)
4. [核心设计](#4-核心设计)
5. [桌面应用设计](#5-桌面应用设计)
6. [数据与存储](#6-数据与存储)
7. [质量保障与验证体系](#7-质量保障与验证体系)
8. [开发指南与工程约定](#8-开发指南与工程约定)
9. [关键设计取舍、已知边界与路线图](#9-关键设计取舍已知边界与路线图)
10. [附录](#10-附录)

---

## 1. 项目概览

### 1.1 一句话定位

**Cairn 是一个可重放、可审计的本地 AI 编码 agent，由事件溯源内核（`src/`）、CLI（`bin/cairn.mjs`）与 macOS 桌面应用（`apps/desktop/`）组成。**

每一轮对话都会落成一份 append-only JSONL 事件日志。事件 id 就是 1-based 行号，`replay()` 逐字读回，因此同一份日志可以被重放、分叉、审计，并用稳定的投影重建界面与上下文。

### 1.2 它解决什么问题

普通 coding agent 的常见问题是：执行过程只存在于进程内存或模型输出里，事后无法准确回答“当时调用了什么工具、权限怎么判的、为什么停在这里、模型看到了哪些上下文”。Cairn 的设计目标是把这些问题变成**日志里的事实**：

- **可重放**：同一份 JSONL 能读回同一串事件；上下文是事件流的投影，不是隐藏状态。
- **可审计**：工具调用、权限判定（`gate`）、验证结果（`verify_result`）、目标（`goal_*`）、运行时面（`runtimeFace`）都留痕。
- **可分叉**：会话分叉是一条指针（`{parent, boundary}`），不复制父会话事件，也不继承父会话的在飞状态。
- **fail-closed**：审批无人应答、未知工具、未知权限档、缺失验证面等情况默认拒绝或报错，不静默放行。
- **本地优先**：代码、会话、记忆、插件与设置都保存在本机；桌面端 API Key 保存在本机 0600 文件，不走系统钥匙串；无账号、无遥测实现。
- **可解释的运行时面**：每次 run 在第一次模型请求前记录“这一轮按哪张面跑”，包括工具面、插件面、模型/档位、内核参数与失败状态。

### 1.3 产品形态与交付面

| 形态 | 位置 | 定位 |
|---|---|---|
| **macOS 桌面应用** | `apps/desktop/` | **1.0.0 的产品主交付面**：中文界面、下载 DMG 即用、默认 DeepSeek（`deepseek-flash`） |
| **CLI** | `bin/cairn.mjs` → `src/cli.ts` | 技术底座与高级入口；支持运行任务、回放、分叉、压缩、定时服务、互操作服务等 |
| **核心内核** | `src/` | Electron-free 的事件溯源 agent 内核与应用服务；CLI、桌面与测试共用 |
| **MCP 插件** | `plugins/office-{pptx,docx,xlsx}` | 仓库自带三个 first-party MCP 插件 |

> 决策演进说明：`docs/adr/0001-core-only-vs-desktop.md` 与 `docs/adr/0002-v1-audience-b1-internal-beta.md` 是早期范围裁决；后续 `docs/adr/0004-desktop-first-nontechnical-audience.md`、`README.md`、`CHANGELOG.md` 的 1.0.0 条目把桌面优先、面向非专业创作者的桌面应用确立为当前产品方向。阅读 ADR 时应保留时间顺序。

### 1.4 目标用户

- **主用户**：不太懂代码、希望通过自然语言做网页、小工具或修改已有项目的创作者（`apps/desktop/PRODUCT.md`）。
- **次要用户**：开发者与技术操作者，使用高级插件、权限、自动化、CLI、本地互操作与评估能力。
- 桌面端围绕“一个活动项目 + 多个持久目的地（对话 / 插件 / 记忆 / 自动化 / 设置）”组织；对话是默认且最高频的工作区。

### 1.5 核心特性

| 能力 | 摘要 |
|---|---|
| 事件溯源 | 每轮一份 JSONL；39 种已登记事件类型；追加拒绝未知类型；落盘前脱敏 |
| 重放与分叉 | `replay()` / `replayIncremental()`；产品分叉是指针（一行 `session_meta.fork`），旧 `forkSession()` 仍可复制前缀 |
| Agent 循环 | `runLoop()`：模型流式输出 → 工具调用 → 权限门 → 工具执行 → 事件落流 → 验证/交付检查 |
| 权限模型 | 5 档权限 + 四层固定序判定（L0–L4），每次判定以 `GateMeta` 留痕 |
| 沙箱 | macOS Seatbelt：写收敛到工作区、敏感目录拒读、默认断网；沙箱与权限是两道独立的闸 |
| 工具系统 | 19 个静态注册工具 + 运行时注入工具（记忆、子代理、web、diagnose 等）+ 插件/MCP/模块包工具 |
| 多智能体 | `Orchestrator`：worker 生命周期长于父 turn，支持只读/写入 mode、worktree、合并控制塔、崩溃恢复 |
| 验证与交付 | 宿主声明验收契约（`VerifyDeclaration`）、验证门、交付断言（幽灵交付）、goal 自动续跑与证据四态 |
| Provider | DeepSeek 默认；GLM / OpenAI / Anthropic / Gemini；OpenAI 兼容网关与自定义 provider |
| 内核档位 | `lean` / `standard` / `deep` 三档，只调整步数帽、思考档、返修、压缩线、工具面等有界参数 |
| 记忆 | 项目层 + 全局层文件记忆、索引 + 词面检索注入、强度账本、会话末沉淀 |
| 地图与影响面 | tree-sitter WASM 符号地图、个性化 PageRank、写后跨文件波及注回 |
| 插件运行时 | 三级作用域发现、内容指纹信任门、skill/command/hook/MCP/LSP、懒加载 MCP、SEMA 模块包 |
| 自进化 / Evolve | 收束信号 → 策略补丁 → 下一轮系统提示；实验臂、经验 playbook、技能毕业、模块包门禁 |
| 自动化 | 定时任务定义、单 tick 调度、补跑/并发/重叠闸、新会话执行、`--serve` 常驻 |
| 互操作 | AgentClient SDK、ACP JSON-RPC 适配器、A2A 任务桥 |
| 桌面端 | Electron + React + Vite；177 个 invoke 通道 + 10 个 push 通道；渲染层严格分层 |
| 设计系统 | 暖奶油底色 + 陶土强调色；CDS 官方 token 表逐字节 vendored，经 adapter 映射而非复制 |
| 质量门禁 | 33 项 L1 公开门禁（`pnpm verify`）、核心/桌面行为测试、变异测试、HEAD 认证 |

### 1.6 当前版本的非目标

据 `docs/ROADMAP.md`：

- 账号体系、团队协作、云端托管、支付；
- 数据库/后端服务托管；
- 跨软件桌面操作；
- 对未验证模型的“能力排名”或营销式评分。

### 1.7 技术栈与运行要求

- **Node**：`package.json` 的 `engines` 写 `>=20.11.0 <25`，但 `pnpm@11.21.0` 要求 Node `>=22.13`——开发与 CI 实际按 **`>=22.13`** 准备。
- **包管理**：`pnpm@11.21.0`，workspace 包含 `apps/*` 与 `apps/desktop/preview`。
- **语言**：TypeScript 5.9（内核与桌面），ESM；桌面主进程通过 `tsx/cjs` 直接加载 TS 源，不打包 core 链。
- **核心依赖**：`@modelcontextprotocol/sdk`、`@vscode/ripgrep`、`croner`、`docx`、`exceljs`、`pptxgenjs`、`smol-toml`、`tar`、`tree-sitter-wasms`、`web-tree-sitter`、`vscode-languageserver-protocol`。
- **桌面依赖**：Electron 45、React 19、Vite 8、Radix Dropdown、lucide-react、xterm、cmdk、react-resizable-panels、sonner；测试使用 Vitest。
- **测试**：Vitest（核心与桌面各自配置）；大量脚本门禁运行于 `tsx`。
- **许可证**：AGPL-3.0-only（open-core；品牌与商业模块说明见 `LICENSING.md`）。

---

## 2. 快速开始

### 2.1 普通用户（macOS 桌面）

从 GitHub Releases 下载 `Cairn.dmg`（Apple Silicon，macOS 13+），把 `Cairn.app` 拖入“应用程序”。运行应用不需要本机 Node / pnpm / python3：便携运行时与终端助手随包附带。

首次启动向导：欢迎（说明数据只保存在本机）→ 粘贴 DeepSeek API Key 并测试连接 → 选择默认权限档（默认“可改文件、命令先问”）。默认模型 `deepseek-flash`，可在模型选择器中切换到 `deepseek-v4-pro`。

当前安装包为 ad-hoc 签名、未经 Apple 公证；首次打开若被系统拦截，按 `docs/macos-trial.md` 操作（“仍要打开”或 `xattr -dr com.apple.quarantine /Applications/Cairn.app`）。

### 2.2 开发者：CLI

```sh
git clone https://github.com/W117C/cairn-harness.git
cd cairn-harness
./scripts/install.sh
./bin/cairn.mjs --doctor

export DEEPSEEK_API_KEY=<你的 key>
./bin/cairn.mjs --provider deepseek "把 tests 里失败的那个用例修好"
```

常用 CLI 入口（`src/cli.ts`）：

| 场景 | 示例 |
|---|---|
| 环境自检 | `./bin/cairn.mjs --doctor` |
| 指定权限档 | `cairn --mode default "任务"` |
| 内核档位 | `cairn --profile lean` / `standard` / `deep` |
| 质量模式 | `cairn --quality "任务"` |
| 无人值守 | `cairn --unattended "任务"`（审批门 fail-closed） |
| 会话续跑 | `cairn --session <id> --message "..."` |
| 只读回放 | `cairn --replay <会话id>` |
| 分叉 | `cairn --fork <会话id> --from <轮次> "新任务"` |
| 压缩已有会话 | `cairn --compact --session <id>` |
| 目标续跑 | `cairn --goal "目标" --max-turns N --max-usd X "首轮任务"` |
| 列出会话 | `cairn --sessions` |
| 常驻调度 | `cairn --serve` |
| 模型发现 | `cairn --discover ...` |

Provider 环境变量：`DEEPSEEK_API_KEY`（默认）、`CAIRN_API_KEY`（**GLM 专用**，不是 Cairn 通用密钥）、`OPENAI_API_KEY`（可用 `OPENAI_BASE_URL` 指向兼容网关）、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`。缺 key 明确报错退出，不静默换家。

### 2.3 从源码构建桌面应用

```sh
pnpm install --frozen-lockfile
pnpm --filter cairn-desktop build
pnpm --filter cairn-desktop smoke
node apps/desktop/scripts/package.mjs --out apps/desktop/release-$(date +%Y%m%d)
```

构建分三段并行（`apps/desktop/scripts/build-parallel.mjs`）：

1. `build:preload`：esbuild 把 `src/preload/index.ts` 打成 CJS `dist-electron/preload.cjs`；
2. `vite build`：渲染层构建到 `dist/`；
3. `tsc -p tsconfig.json --noEmit`：桌面类型检查。

打包产物包含 `Cairn.app`、`Cairn.dmg`（或回退 `Cairn-macOS.zip`）、`release.json`、`SHA256SUMS`、`build-info.json`。默认 `signing: "ad-hoc"`、`notarized: false`；可用 `CAIRN_SIGN_IDENTITY` 走 Developer ID 签名，用 `CAIRN_NOTARY_KEYCHAIN_PROFILE` 或 `CAIRN_APPLE_ID` 触发公证与 stapler。更多见 `docs/desktop-preview.md`。

### 2.4 开发与验证命令速查

| 目的 | 命令 |
|---|---|
| 类型检查 | `pnpm typecheck` |
| 核心测试 | `pnpm test` |
| 核心测试（8GB 机器可复现读数） | `pnpm test:capped` |
| 桌面测试 + 边界检查 | `pnpm --filter cairn-desktop test` |
| 渲染层分层检查 | `pnpm renderer-layer-check` |
| 插件运行时验收 | `pnpm plugins-check` |
| 公开 L1 全套 | `pnpm verify` |
| 全部门 | `pnpm gates:all` |
| 维护者变异测试（量 HEAD） | `pnpm mutate-verify` |
| 维护者 HEAD 认证 | `pnpm head-cert-check` |

---

## 3. 总体架构

### 3.1 分层总览

```
┌─────────────────────────────────────────────────────────────┐
│ apps/desktop  (Electron 壳：main / preload / renderer)      │
│  main：kernel-host + 175 invoke / 10 push IPC 通道           │
│  preload：contextBridge → window.agent                       │
│  renderer：state → derived → components/panes → App.tsx     │
└──────────────────────────────┬──────────────────────────────┘
                               │ 只能单向依赖（apps/desktop → src）
┌──────────────────────────────▼──────────────────────────────┐
│ src/main  (Electron-free 应用服务 / 装配根)                  │
│  agent-runner · sessions · settings · memory · plugins IPC  │
│  project-registry · automation · updater · share-bundle …   │
└──────────────────────────────┬──────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────┐
│ src/agent   事件循环、上下文投影、编排、压缩、验证、记忆、  │
│             插件运行时、进化、恢复、路由、安全              │
│ src/events  append-only 事件流、重放、分叉、投影、脱敏      │
│ src/tools   19 个静态工具 + 运行时注入工具                  │
│ src/permissions  5 档权限 + 固定序 evaluate                │
│ src/providers    provider 适配器与模型注册表                │
│ src/routing / src/interop / src/orchestration               │
└─────────────────────────────────────────────────────────────┘
                               │
                    文件系统：<workspace>/.agent/*、appData、~/.config/cairn
```

### 3.2 模块地图与职责

| 路径 | 职责 | 关键符号 / 文件 |
|---|---|---|
| `src/events/` | 事件协议、JSONL 存储引擎、重放/分叉/投影/脱敏/会话链 | `types.ts`（`AgentEvent`、`KNOWN_TYPES`）、`log.ts`（`createEventLog`、`replay`、`replayIncremental`、`forkSession`）、`projection.ts`、`session.ts`（`replaySession`、`forkSessionPointer`）、`verify-declaration.ts`、`redact.ts` |
| `src/agent/loop.ts` | 主事件循环：调用模型、执行工具、权限/安全/验证挂钩、收束检查 | `runLoop` |
| `src/agent/context.ts` | 事件流 → 模型消息的上下文投影、增量折叠、token 预算 | `createContextProjector`、`projectContext` |
| `src/agent/compaction.ts` | 阈值摘要压缩：双条件、切点、摘要模板、降级链 | `CompactionConfig`、`DEFAULT_COMPACTION_CONFIG` |
| `src/agent/orchestrator*.ts` | 多智能体 spawn、审批解耦、取消链、预算/并发/依赖门、worktree 合并 | `Orchestrator`、`HARNESS_HOLD_REASONS` |
| `src/agent/kernel-profile.ts` | 运行起点选档与选档依据 | `KERNEL_PROFILES`、`selectKernelProfileDecision` |
| `src/agent/verify.ts` 等 | 验证门、验收契约、交付断言、目标续跑、卡死/无进展检测、恢复 | `verify`、`delivery-guard`、`goal`、`stuck`、`no-progress`、`recovery` |
| `src/agent/plugins/` | 插件发现、信任、skill/command/hook/MCP/LSP 激活、MCP 懒加载与重连 | `PluginRuntime`、`TrustStore`、`HookEngine`、`McpManager`、`skills.ts` |
| `src/agent/memory/` | 两层记忆存储、注入、检索、强度、沉淀、经验 | `store.ts`、`inject.ts`、`retrieval.ts`、`distill.ts` |
| `src/agent/map/` 与 `impact/` | 符号地图、PageRank 排序、检索、跨文件影响面 | `build.ts`、`retrieve.ts`、`rank.ts` |
| `src/agent/evolution/` 与 `evolve/` | 自进化信号/补丁/账本/反思、实验、候选、技能毕业、离线评估 | `evolution/index.ts`、`evolve/*` |
| `src/agent/security/` | LLM 安全审查、合并门、扫描 | `llm-review.ts`、`merge-gate.ts`、`scan.ts` |
| `src/permissions/` | 权限档与固定序判定、规则、风险、网络分类、方案门 | `autonomy.ts`（`evaluate`、`GateMeta`）、`modes.ts`、`rules.ts`、`risk.ts`、`plan-state.ts` |
| `src/tools/` | 工具实现与注册表 | `index.ts`（`TOOLS`）、`base.ts`、各工具文件 |
| `src/providers/` | 多 provider 适配、模型注册表、能力、重试、发现、自定义 provider | `registry.ts`、`deepseek.ts`、`openai.ts`、`anthropic.ts`、`glm.ts`、`gemini.ts`、`capabilities.ts` |
| `src/routing/` | 模型路由：pin > 档位表 > 降级链，可选 bandit | `policy.ts`、`bandit.ts` |
| `src/main/` | Electron-free 应用服务与装配根：run、会话、设置、项目、自动化、插件市场、备份、共享包、更新 | `agent-runner.ts`、`sessions.ts`、`settings.ts`、`ipc-protocol.ts`、`kernel-host` 的 core 依赖 |
| `src/interop/` | SDK、ACP、A2A、基准接口 | `sdk.ts`、`acp.ts`、`a2a.ts` |
| `apps/desktop/src/main/` | Electron 主进程：窗口、菜单、IPC 路由、kernel-host、终端/浏览器/预览宿主、安全硬化 | `index.ts`、`kernel-host.ts`、`channels.ts` |
| `apps/desktop/src/preload/` | 程序化生成 `window.agent` 的 invoke/push 桥 | `index.ts` |
| `apps/desktop/src/renderer/` | React 渲染层：状态簇、纯投影、组件、面板、组合根 | `App.tsx`、`state/*`、`derived/*`、`components/*`、`panes/*` |
| `apps/desktop/src/shared/` | 主/渲染共享的菜单命令字面量 | `menu-commands.ts` |
| `scripts/` | 门禁、评测、探针、打包、维护工具 | `gates.ts`、`gate-manifest.ts`、`renderer-layer-check.ts` 等 |
| `tests/` | 核心行为测试与契约测试（约 697 个测试文件） | Vitest |
| `apps/desktop/tests/` | 桌面行为/渲染/契约测试（约 347 个测试文件） | Vitest + react-dom/server |
| `fixtures/` | 冻结靶子与基准（todo-app、bench、acceptance、gym、lsp、providers 等） | 不可随意弱化 |
| `plugins/` | first-party MCP 插件 | office-pptx / office-docx / office-xlsx |

### 3.3 一次 run 的端到端数据流

```
用户消息 / 队列 / 定时任务 / Bot 派发
          │
          ▼
apps/desktop main（或 CLI）
  ├─ 解析请求：workspace、session、model、mode、attachments、kernel profile
  ├─ 选 provider / 模型 / 思考档（registry + capabilities）
  ├─ 装配运行时面：工具面、插件面、模块包面、系统提示词、记忆注入
  └─ 创建 EventLog（<workspace>/.agent/sessions/<id>.jsonl）
          │
          ▼
runLoop
  1. 追加 user_message（+ 可选 attachments/origin/skill）
  2. 追加 session_meta_update.runtimeFace（早于第一次模型请求）
  3. 投影上下文（projectContext / 增量 projector）
  4. 调 provider 流式输出 → assistant_delta / thinking_delta
  5. 模型给出 tool_call
       ├─ 六道执行前闸：tool-table / skill-denial / verify-unwired / hook / permission / unknown-tool
       ├─ 权限 evaluate：L0-hard → L1-deny → L2-ask → L3 → L4；需要审批则出卡等待
       ├─ 执行工具（路径守卫、沙箱、超时、输出环）
       └─ 追加 tool_result（含 ok/output/gate/exitCode/changedPaths/snapshotId 等）
  6. 循环直到收束：模型回复完成 / 步数帽 / 取消 / 验证/交付返修 / 错误
  7. 收束检查：verify、幽灵交付、空转、goal 决策、压缩
  8. 落 usage、goal/stopped、error 等事件；关闭/刷新会话状态
          │
          ▼
桌面：事件推送 → renderer 投影 → 界面更新；日志可 --replay 回放
```

### 3.4 依赖方向与边界（机器强制）

- **core-only**：`src/` 不得 import `electron` 或 `apps/desktop`；`pnpm desktop-boundary-check` 扫描 `src/`。
- **桌面边界**：`apps/desktop` 可以 import `src/`，反向禁止；共享 IPC 类型在 `src/main/ipc-protocol.ts`。
- **渲染层分层**：`pnpm renderer-layer-check` 强制执行六条不变量（详见第 5.3 节），包括组件不回引 `App.tsx`、状态层不 import 组件、派生层纯函数、行数帽、`src/` 传递依赖不得拖入 `node:`/`electron`、可达代码不得使用宿主全局（`Buffer`、`process.*`、`require` 等）。
- **Electron-free 应用服务**：`src/main/` 是应用服务装配根，但不得依赖 Electron 或渲染层；headless 检查与桌面共用同一入口。
- **循环依赖**：`pnpm arch-cycle-check` 检查架构环。
- **事件层单向**：事件层只以 `import type` 引用权限/恢复等类型，不在运行时反向依赖上层。

---

## 4. 核心设计

### 4.1 事件溯源与重放契约

#### 4.1.1 日志形态

- 每个会话对应一份 append-only JSONL：默认 `<workspace>/.agent/sessions/<id>.jsonl`（CLI 时间戳命名；桌面会话 id 也按时间戳/会话名规则）。
- 每条事件一行 JSON；**事件 id = 1-based 行号**，追加后永不改写。
- 写入口 `createEventLog(path).append(event)`：
  1. 校验事件类型在 `KNOWN_TYPES` 中（未知类型直接拒绝写入）；
  2. 对 `tool_result` / 消息等做轻量 payload 校验（缺 `output`/`content` 拒绝写入）；
  3. 统一在落盘处补 `ts`（若事件未带）；
  4. 经 `redactEventForLog` 落盘。**内存流是原件，写盘的是脱敏副本**，脱敏只在持久化边界做，且只替换字符串叶子、不改变事件形状；
  5. 常驻 `FileHandle` 直接 `write`，逐事件立即落盘，不做微批；有界句柄缓存（32 个）并以 `dev/ino` 校验避免写到被 unlink 的旧 inode；启动时修复半写尾行（尾部坏行截断续写，完整但缺换行的尾部补换行保留，读时变化则拒绝修改原文件）。
- `replay(path)`：逐行解析，容忍**尾部**坏行并警告；**中段坏行**（坏行之后还有合法事件）直接抛错，防止下标错位。
- `replayIncremental(path)`：按 `(ino, 完整行偏移)` 缓存已解析事件，每轮只读尾部新增行，并保持与 `replay` 相同的坏行裁决；缓存总量有 32MB 预算。

#### 4.1.2 事件类型（39 种已登记）

`src/events/types.ts` 的 `KNOWN_TYPES` 是 append 校验的事实源，且以 `Record<AgentEvent["type"], true>` 形式让漏登记变成编译错误。事件可归为：

| 类别 | 事件 |
|---|---|
| 对话与流式输出 | `user_message`、`assistant_message`、`assistant_delta`、`thinking_delta` |
| 工具 | `tool_call`、`tool_result` |
| 用量 | `usage` |
| 会话与身份 | `session_meta`、`session_meta_update`、`file_restored`、`session_rewind` |
| 澄清与计划 | `clarify_requested`、`plan_proposed`、`plan_approved`、`card_action` |
| 验证与影响 | `verify_result`、`impact_report`、`security_report` |
| 压缩 | `compaction` |
| 多智能体 | `agent_spawned`、`agent_status`、`agent_message`、`agent_result`、`approval_requested`、`approval_resolved` |
| 路由与自动化 | `routing_decision`、`automation_triggered`、`automation_skipped`、`automation_completed` |
| 目标 | `goal_set`、`goal_stopped`、`goal_paused`、`goal_resumed` |
| 异常与截断 | `turn_truncated`、`turn_stop_missing`、`error` |
| 其它观测 | `surface_account`、`diff_comment`、`todo_updated` |

关键纪律：

- **不为“agent 做了什么”新增事件类型**：优先挂在既有事件的可选字段（如 `user_message.origin` 承载 sidechat 提升 / goal 续跑 / 轮中插话 / Bot 派发；`tool_result.gate` 承载权限留痕；`tool_result` 的 `blockedBy`/`hold`/`exitCode`/`changedPaths` 等）。
- **日志结构控制记录**（ADR 0005）是例外：只描述日志本身的变化（回退指针、会话元数据更新），且形状限于既有 `session_meta` / `session_meta_update` 等控制记录；`replay()` 仍逐字返回，解释归投影（`src/events/projection.ts` 的 `effectiveEvents` / `sessionMetaPatch` / `effectiveBoundary`）。
- **“缺席”与“零”不是一回事**：
  - `tool_result.exitCode` 缺席 = 不是跑进程的工具，`null` = 进程没起来；
  - `usage.cacheReadInputTokens` 缺字段 = provider 未上报，不等于 0，且不得与 `inputTokens` 再相加；
  - `tool_result.blockedBy` 缺席 = 走到了执行面；`hold` 缺席 = 没有人按住这次编排扩张；
  - `session_meta.fork` 缺席 = 独立会话，不是“边界为 0”的分叉；
  - 旧日志缺 `runtimeFace` 等字段时界面显示“未记录”，不冒充正常/默认。
- **运行时数组即事实源**：`TOOL_BLOCK_REASONS`、`HARNESS_HOLD_REASONS`、`GATE_VERDICTS`、`GATE_LAYERS` 都是运行时数组，供复跑矩阵穷举；新增枚举漏配会编译或判卷变红。

#### 4.1.3 分叉的两种形态

| 形态 | 实现 | 行为 |
|---|---|---|
| 产品指针分叉 | `forkSessionPointer()`（`src/events/session.ts`） | 子会话只写一行 `session_meta`，携带 `fork: { from_session_path, boundary_event_id, from_session_id? }`；不复制父事件；`boundary_event_id` 为父文件 raw 行号（含），`0` 表示有父但不继承事件；目标文件以 `wx` 排他创建，绝不覆盖已有转录。读取时由 `replaySession()` 解析父链并按边界拼接有效视图，做环/越界/格式校验 |
| 旧复制分叉 | `forkSession()`（`src/events/log.ts`） | 读取父会话前 N 条事件写入新目录，再追加一条 `session_meta{branch_of}`；原文件只读不变。保留兼容，不是当前产品分叉的主路径 |

游标（`src/agent/session-cursor.ts`）不透明且 fail-closed：kind 不支持、载荷畸形、位置越界、session 不匹配一律拒绝，绝不替换成另一个游标。

提交幂等：`requestId` 经 `SubmissionLedger`（`src/agent/submission-ledger.ts`）记录；同一 `requestId` 重复提交返回既有结果，不第二次执行工作。

#### 4.1.4 增量投影与性能

`createContextProjector` 与 `replayIncremental` 支持跨步/跨轮复用：普通追加走数组浅拷贝 + 增量判净，遇到 `compaction`/`verify`/`user_message` 等会改写投影元数据的事件或日志重建时回退全量重建。CHANGELOG 记录该热路径把“每步事件流折叠成模型消息”的基准从百毫秒级降到亚毫秒级（1602 事件 / 400 步约 192×，64002 事件 / 1600 步约 492×），并以逐字节差分测试保证与 `projectContext` 等价。

### 4.2 Agent 事件循环与完成契约

#### 4.2.1 `runLoop` 管线

`runLoop(options)`（`src/agent/loop.ts`）是唯一主循环。关键输入（LoopOptions）包括：

- `provider`（流式 `stream(messages, tools)` 或兼容的 `next()`）、`events`、`workspace`、`sessionLogPath`；
- `mode`、`maxSteps`、`interactive`、`signal`（取消）；
- `clarify` / `plan` 门通道（未接线即 fail-closed）；
- `verify` 钩子、`autoVerify`、`autoVerifyRepair`、`requireGreenVerify`、`deliveryRepair`；
- `allowedTools`（硬白名单）、`disallowedTools` / `skillDenial`（运行中动态摘除）；
- `runtimeFace`（运行时面印章）、`hooks`（HookEngine）、`tools` / `resolveTool`（worker 或插件工具面）、`agentId`、`impact`、`externalReadGrants`、`experienceNudge`。

一轮的基本步骤：

1. 用户任务以 `user_message` 落流（可带 `origin` / `skill` / `attachments`）；
2. 紧接其后写 `session_meta_update.runtimeFace`（早于第一次模型请求）；
3. `projectContext` 把事件流折叠为模型消息，追加系统提示、记忆、地图、验收契约等注入块；
4. 调用 provider 流式生成：`assistant_delta`、`thinking_delta`、最终 `assistant_message`，用量以 `usage` 落流；
5. 若模型发出 `tool_call`，进入六道执行前闸与权限判定，执行后写 `tool_result`；
6. 达到终止条件前循环；收束时执行压缩、验证、交付检查、goal 决策、后置读数。

#### 4.2.2 六道执行前闸

所有工具调用共用 `TOOL_BLOCK_REASONS`：

1. `tool-table`：工具不在 `allowedTools` / 工具面白名单内（硬闸，不是提示词劝告）；
2. `skill-denial`：run 中途被激活的 skill/command 动态摘除；
3. `verify-unwired`：`verify` 钩子未接线时调用验证工具，fail-closed；
4. `hook`：插件 hook 拒绝；
5. `permission`：权限层拒绝/未批准；
6. `unknown-tool`：未知工具名 fail-closed。

被拦下的调用写 `tool_result{ok:false, blockedBy}`；六道闸不在档位机内，不冒充 `GateMeta.mode`。

#### 4.2.3 上下文压缩

`src/agent/compaction.ts`：

- 触发为阈值摘要压缩（双条件 + 切点三纪律），压缩只产出 `compaction` 事件（摘除 id 集 + offset 注入），**事件流永不删改**；
- 默认比例 `DEFAULT_COMPACTION_RATIO` 当前为 `0.8`；不同内核档位可覆盖（lean 0.85 / deep 0.7 / standard 引用同一常量）；
- 支持微观压缩与成本/经济闸（`economics.ts`）、失败重试退避、降级链；
- 压缩事件本身可被 `--replay` 与投影解释，界面必须出卡，不静默发生；
- 上下文投影会处理悬挂 tool call、重复/乱序结果等形状（`tests/projection-invariant.test.ts`）。

#### 4.2.4 完成契约：声明、证据、交付分三件事

Cairn 不把“模型说做完了”当成证据，而是拆成三个独立事实：

1. **宿主声明（VerifyDeclaration）**：用户/宿主写入 `session_meta.verify` 或 `session_meta_update.verify` 的验收命令清单；模型不能自提判据。`findEffectiveVerifyDeclaration()` 按当前任务窗口取最后一条合法声明，坏声明 fail-closed、不跨新用户轮次继承；`acceptance-contract.ts` 将其渲染为有界、经控制标签中和的 user 资料信封（防提示注入）。
2. **验证证据（verify_result）**：`source="task"` 证明跑的是宿主声明命令，`ok` 证明其绿；`verify` 配置来自目标仓库 `.agent/config.json` 的 `verify` 字段，或探测 `package.json` 的 `lint`/`test` 脚本；两者皆无则 fail-closed。环境类失败（包管理器错误、命令被取消/信号杀掉）会单独归因，不诱导模型改正确代码。
3. **交付证据（delivery-guard）**：`findPhantomDelivery()` 把获批方案里承诺 create/modify 的文件与实际落盘（事件凭据 + 最终工作区状态）比对；只判“在不在”，不判内容对错。另检查空跑（`EMPTY_RUN_DELIVERY`）、无进展（`no-progress.ts`）、卡死（`stuck.ts`）。
4. **goal 自动续跑判定**：`goalStopDecision()` 依据目标、轮次、花费（`null` = 价格不可知，不等于 0）、`workerVerificationEvidence()` 的四态 `verified/failed/stale/absent` 决定继续/停止/暂停；`goal_*` 事件留痕。
5. **退出码**：CLI 由 `runFailed()` 从错误事件、验证红、工具失败、门拒绝和交付断言取事实；桌面 `RunResponse.ok` 只表示 run 生命周期正常，不等价于验收全绿。

相关开关（默认值见 `src/main/settings.ts`）：`autoVerify` 默认开（收束前若写过盘且模型没自调 verify，补一拍验证）；`autoVerifyRepair` 默认关（红后再要一轮修，最多一次）；`deliveryRepair` 默认关；`requireGreenVerify` 由质量模式打开。

#### 4.2.5 内核档位（运行起点选版）

`src/agent/kernel-profile.ts` 是纯函数、零 IO、零时钟：

| 档 | 适合 | 步数帽 | 思考档 | 验证/交付返修 | 压缩线 | 工具面 |
|---|---|---|---|---|---|---|
| `lean` | 只读短问答 | 16 | low | 关 / 关 | 0.85 | 仅 7 把读/检索/澄清工具 |
| `standard` | 日常改代码（缺省锚点） | 50 | 跟随默认 | 关 / 关 | `DEFAULT_COMPACTION_RATIO` | 全量 |
| `deep` | 长任务 / 高难 | 120 | high | 开 / 开 | 0.7 | 全量 |

- 选档顺序：显式 `requested`（`--profile` / 设置）> 质量模式固定 deep > 自动判据（只读问答且问句开头 → 自动 lean；文本 ≥400 字符或出现多阶段动词 → deep；否则 standard）。
- 自动选中的 `lean` **不收窄工具面**；工具面收窄只在用户显式选 `lean` 时生效，避免“装了却看不见”。
- 选中档位的 id 与参数写入运行时面指纹；选档依据（`explicit` / `quality` / `auto:default` 等）也记录，但不参与指纹、不产生漂移。
- 生效边界是**下一个 run 起点**，在途 run 不换档；档位只能加返修，不能摘掉用户显式打开的开关。
- 档位不改变 loop 语义、事件模型、权限层（ADR 0010 补篇）。

### 4.3 权限、安全与沙箱

#### 4.3.1 权限档

`PermissionMode` 五档（`src/permissions/modes.ts`、`autonomy.ts`）：

| 档 | 含义 | 关键策略 |
|---|---|---|
| `read-only` | 只读面 | 写工具在 L0 被摘除；读与检索可用 |
| `default` | **默认档** | 写操作逐次审批；风险线 `high`；支持“本会话允许这类” |
| `guided` | 按风险分级放行 | 写不逐笔问；风险送审线 `medium`；保留 scope 记忆 |
| `auto` | 自动放行 | 写不逐笔问；**不吃 scope 记忆**；风险线 `high`；仍需过 deny/ask 规则与 L4 风险层 |
| `full-access` | 全部放行（仅受信任环境） | `askNothing=true`（L4 全放行）；仍保留判卷面冻结闸等硬边界；**沙箱不可用（`sandboxAvailable=false`）时写向操作退回逐次审批**（不走短路） |

`auto` 也必须显式选择（CLI `--mode auto`）；未知档位按默认档 fail-closed，不会掉到最松档。表以 `Record<PermissionMode, ModePolicy>` 固定，少一档编译失败。

#### 4.3.2 四层固定序 `evaluate`

真身是 `src/permissions/autonomy.ts` 的纯函数 `evaluate(tool, args, session)`，零私有状态，规则库与放行集是仅有的输入源：

```
L0-hard    硬边界：只读档摘除 + 判卷面冻结闸 + 方案门（deny 位次最前）
   ↓
L1-deny    显式 deny 规则
   ↓
L2-ask     显式 ask 规则（任何档位都绕不过）
   ↓
L3         档位层：L3-rule（规则库 allow）/ L3-scope（会话记忆）/ L3-mode（档位规定要问）
   ↓
L4         风险层：L4-critical（强制审批，allow 规则也批不掉）
                     / L4-risk / L4-mcp-unannotated / L4-network / L4-pass
```

- 先命中先短路；`GATE_LAYERS` 还包含 `X-distill`（发生在 `evaluate` 之外的会话末沉淀判定）。
- 每次判定以 `GateMeta{layer, verdict, risk?, mode?, scope?, ruleId?}` 随 `tool_result.gate` 落流，`verdict` 取值：`auto-approved` / `approved` / `rejected` / `timeout` / `unattended` / `denied`；自动放行来源由 `autoOf(gate)` 派生（规则 / session_scope / mode）。
- 审批 `AskScope`：`once` / `session_kind` / `always`；本机“总是允许”记录按工作区保存在应用数据目录，且升级后旧项目需重新批准（安全策略）。
- 审批门在管道/CI/`--unattended` 下当场按拒绝收束（`unattended` / `timeout`）；不伪装成工具失败。
- 会话内断路器：连续自动放行上限 50；critical 连续被拒 3 次提示降档。
- 方案门（plan gate）：当启用 plan 相关约束且方案未获批准时，写操作被拦；`plan_state` 从事件流投影。

#### 4.3.3 沙箱（macOS Seatbelt）

`src/main/sandbox.ts` 与 `run_shell` / 模块包共用沙箱路径：

- SBPL profile 默认 `(deny default)`，允许进程/信号等最小集合；**写收敛到工作区**（realpath）与 `/dev/null`，并在工作区内把 `.agent/` 钉成只读（`deny file-write*`，排在允许写工作区之后）；敏感路径（`SENSITIVE_HOME_PATHS`：`.ssh`、`.aws`、`.config/gcloud`、`Library/Keychains`，加 `.netrc`、`.npmrc`、`.git-credentials`、`.pypirc`、`.yarnrc.yml`、`.config/gh`、`.config/hub`、`.kube`、`.docker`、`.gnupg`、`.azure`、`.config/cairn`、`.claude`、`.claude.json`、`.codex`、`.gemini`）拒读——其他项目的 `.env`、`~/.gitconfig` 等仍在可读范围，见 9.2；
- **网络默认全拒**。出网 `networkProfileFor()` 的基础规则：命令被识别为网络类 + 真的问过人工 + 获批（非无人值守）才给 `allow`；代码中 `full-access` 是明确的唯一按档放行例外（避免“门说行、执行说不行”的两套口径）。没有“网络开关”环境变量；
- 需网络的一次性批准不落“总是允许”规则；`web_fetch` 等主进程侧网络工具另走权限层的风险/网络分类；
- 沙箱不可用时明确说明（`SandboxStatus`），不假装有；`workspaceWrite: "deny"` 与 `denyWritePaths` 支持模块包按已批权限词执行，并把包安装目录强制只读；
- 子进程环境经 `sanitizedEnv()` 白名单裁剪并剥除秘密名；输出有环（截断）、超时强杀进程组；
- 非 macOS 平台或自检失败时**没有** Seatbelt：`tool-gates` 落回原执行路径；权限层 `sandboxRisk` 把写向调用判为 `high`，`full-access` 档也不走 `askNothing` 短路而是退回逐次审批（交互出审批卡；无人值守/无 `askGate` 按 fail-closed 拒绝）。`verifyExec` 同样不再直跑：`available === false` 时每条验证命令都过同一只 `askGate`（卡名 `verify_exec`，带命令与 cwd、风险 `high`，批准只对这一次生效、不入 scope、不落规则），无审批门 / 拒绝 / 超时 / 无人值守一律不执行并返回 `cause: "skipped"`（见 9.2）。`sandbox === null`（未接线：判卷脚本 / 非沙箱宿主）仍直接 `defaultExec`，与 `sandboxRisk`「null 不触发」同口径。

沙箱与权限是两道独立的闸：权限层负责“谁批准”，沙箱负责“OS 上真的只能做这些”。

#### 4.3.4 其他安全设计

- **秘密不落盘/不出站**：`src/events/redact.ts` 是唯一密钥尺；事件写盘前脱敏；hook prompt 档出站前命中 critical（私钥块等）整条不出站并记 `notes`。
- **桌面 API Key**：固定 `local-file`（0600 写入 `<userData>/provider-keys.local.json`，不弹钥匙串）。桌面启动忽略已存的 `keychain` 选择，也不读取旧的 `<userData>/provider-keys.json` 密文；旧钥匙需要重新粘贴。CLI 走环境变量。`safeStorage` 实现仍留给 headless 测试。
- **路径守卫**：`project-path-gate.ts`、`temp-file.ts`、`workspace-fs.ts` 等限制 IPC 路径到已注册项目/临时工作区；`pathOf` 不信任渲染层传任意路径；会话归属由 kernel-host 解析。
- **插件信任**：未信任项目级插件只列出，不跑 hook、不连 MCP/LSP；信任绑定内容指纹，不在可移动名称上。
- **窗口硬化**：`contextIsolation: true`、`nodeIntegration: false`；外部链接交给系统浏览器；带 `window.agent` 的应用壳窗口不加载外部页面；浏览器窗格无 preload。
- **协议失配 fail-closed**：渲染层构建期注入期望 `IPC_PROTOCOL_VERSION`，挂载时与主进程实况比对，不一致显示 fatal 面，不静默错位。
- **分享脱敏**：`src/main/share-bundle.ts` 在导出与导入两侧剥离密钥、本地路径、未授权会话日志；授权令牌只存哈希；范围/格式/大小/撤销/过期均 fail-closed。
- **更新校验与回滚**：可选 `sha256` 校验归档；迁移前原子快照，失败自动 `rollbackStateSnapshot` 并标 `rolledBack: true`。

### 4.4 工具系统

静态注册表 19 个（`src/tools/index.ts`；`tools-check` 钉住数量）：

`read_file` · `read_image` · `render_image` · `write_file` · `edit_file` · `apply_patch` · `run_shell` · `grep` · `glob` · `lsp` · `clarify` · `propose_plan` · `todo_write` · `task_output` · `task_stop` · `git_read` · `calc` · `list_dir` · `read_doc`

- `verify` 是系统验证门，由 loop 的 verify 钩子处理（未接线 = fail-closed），不在静态工具表。
- 运行时按装配注入：`remember`、`spawn_agent` / `wait_for_agents` / `cancel_agents`、`refine_goal`、`web_fetch`、`web_search`、`diagnose`、`search_history`、影响面查询、浏览器代理工具、模块包工具等。
- 工具面不是提示词自觉：`allowedTools` 给出时不在表内的工具执行面直接拒绝；模型可见面与执行面在每请求重算并核对；`resolveTool` 支持 run 中途新出现的工具（如刚批准插件的 MCP 工具）。
- 写工具具有覆盖前快照（`tool_result.snapshotId`，存于 `.agent/snapshots/`），支持“撤销此文件改动”并以 `file_restored` 落流。
- `apply_patch` 与 `write_file`/`edit_file` 共享补丁解析与路径守卫；补丁卡在渲染层复用 `patch-parse` 时须保持浏览器同源实现（I5/I6 约束）。
- `run_shell`：超时、输出环、进程组清理、沙箱 profile、网络拒绝归因、`exitCode`/`timedOut` 结构化回执。
- `lsp`：按扩展名/服务器配置传真实 `languageId`；能力协商双向使用；`workspaceSymbol` 逐台询问并合并来源；状态面只读、不起进程；运行态与配置/授权分离展示。

### 4.5 Provider 与模型层

#### 4.5.1 Provider 适配

`src/providers/` 提供统一流式接口与适配器：

| Provider | 适配器 | 环境变量 / 配置 |
|---|---|---|
| `deepseek`（产品默认） | `deepseek.ts` | `DEEPSEEK_API_KEY`；默认模型 `deepseek-flash`，另有 `deepseek-v4-pro` |
| `glm` | `glm.ts` | `CAIRN_API_KEY` |
| `openai` | `openai.ts` | `OPENAI_API_KEY`，可配 `OPENAI_BASE_URL` |
| `anthropic` | `anthropic.ts` | `ANTHROPIC_API_KEY` |
| `gemini` | `gemini.ts` | `GEMINI_API_KEY` |
| `demo` | `mock.ts` / 脚本化 | 核心保留的显式演示/测试通道，1.0 客户界面不再展示 |
| 自定义 provider | `provider-config.ts` / `custom-provider-store.ts` | 设置页配置，支持本地端点（需显式允许） |

核心设置 `DEFAULT_SETTINGS.provider` 仍为 `demo`（脚本化与测试的零行为基线）；桌面 1.0 首次向导与产品配置把用户引导到 DeepSeek / `deepseek-flash`，演示通道不出现在客户界面。

#### 4.5.2 模型注册表与能力

- `registry.ts`：`PROVIDER_IDS`、`DEFAULT_MODEL_TABLE`、`resolveModel`、`effectiveModelTable`；模型规格含 `tier`（cheap/standard/strong）、上下文窗口等；`deepseek-flash` 与 `deepseek-v4-pro` 的 ctxWindow 登记为 1,000,000。
- `capabilities.ts`：模型支持的思考档（`off/low/medium/high/xhigh`）等能力校验与夹取（只降不升）。
- 思考档优先级（ADR 0010 补篇 + CHANGELOG）：用户显式指定 > 质量档策略 > 内核档位 > 模型缺省；显式标记区分“用户说过”与“系统填的缺省”，并写入运行时面。
- `retry.ts`、`stop-reason.ts`、`round-marker.ts`、`reasoning.ts`：重试、截断/停止原因、轮次标记、推理状态。
- 流式事件映射：`assistant_delta`、`thinking_delta` 与 `usage`；`usage` 的缓存/token 分列按“缺字段 = 未知”处理。
- Provider 装配唯一出口：`src/main/provider-assembly.ts` 的 `sessionModelTransport`；主 run 与 hook 模型调用都从它取家与档，避免旁路自取料发错家。

### 4.6 多智能体编排

`src/agent/orchestrator.ts` 的 `Orchestrator` 与会话级编排器：

- **生命周期**：编排器在父 turn 收束后继续存活，worker 卡在审批时父 turn 已结束，审批应答与取消仍可路由（`orchestratorForApproval` / `orchestratorForMerge` / `orchestratorForAgent`）。
- **并发与深度**：并发上限 4（超限直接拒绝，不排队）；深度恒为 1——worker 工具表构造时即不含 `spawn_agent`，永不继承主对话，只接收 task + context + 项目记忆注入。
- **模式**：`read` / `write` worker；`write` 在独立 worktree 中执行，diff 经 `callId: "diff-<agentId>"` 的 `tool_result` 落到主会话流，合并走唯一“合并控制塔”（批准合并是写主分支的唯一通道）。
- **事件**：worker 的 `agent_*` 与带 `agent_id` 的 `tool_call`/`tool_result`/`usage` 落在主会话 JSONL；主上下文投影跳过带 `agent_id` 的事件，父上下文唯一接收物是 `agent_result`。
- **持有原因**：`HARNESS_HOLD_REASONS` = `budget` / `concurrency-limit` / `cancelled` / `dependency-failed` / `chain-failed`；与工具闸 `blockedBy` 分列，`ok:false` 的 worker 失败也不等同于 hold。
- **路由**：`src/routing/policy.ts` 按 pin > 档位表（按环角色）> 降级链选模型；可选 bandit 在线学习（默认关）与 cascade 重跑（默认关）。
- **崩溃恢复**：`recovery.ts` 扫描无终态 worker，标 `failed(interrupted)` 并生成恢复卡；重派按原 `spawn` 参数（含角色/基线/worktree/模型）以新 `agent_id` 重跑，不做热恢复。
- **预算与集成**：`orchestrator-budget.ts`、`lease-conflicts.ts`、`worker-merge.ts`、`worker-report.ts`（四态验证证据）、`worker-projection.ts`。

---

## 5. 桌面应用设计

### 5.1 进程结构与启动链

```
Electron main  (apps/desktop/src/main/index.ts)
  ├─ entry.cjs：注册 tsx/cjs → require index.ts（core 链零打包，ROOT/import.meta 语义逐文件保真）
  ├─ 启动早期：CAIRN_SMOKE 时把 userData 指到 mkdtemp（不污染真实用户数据）
  │            → 单实例闸 → appLog（<userData>/logs）→ 工作区缺省（打包态 userData/workspace）
  ├─ createKernelHost({ workspaces, activeWorkspace, userDataDir, outbox })
  ├─ new BrowserWindow({ webPreferences: { preload, contextIsolation: true, nodeIntegration: false } })
  └─ ipcMain.handle(每个 INVOKE_CHANNELS) → 薄映射到 core / kernel-host / 宿主服务
preload  (apps/desktop/src/preload/index.ts)
  └─ 由 INVOKE_CHANNELS 程序化生成 window.agent；push 通道显式包装（需要退订语义）
renderer (apps/desktop/src/renderer/)
  └─ React 19 + Vite；挂载即比对协议版本，失配显示 fatal 面
```

关键点：

- **core 链不打包**：`entry.cjs` 用 `tsx/cjs` 直接加载 TS 源。理由写在文件头——esbuild 打包会把 `agent-runner` 的 `ROOT` 漂到 `<repo>/apps`，导致 fixtures 运行时静默落空；且 `"type": "module"` 下 Electron 以 `import()` 装载 CJS main 会崩，故用 `.cjs` shim。
- **装配单点**：`kernel-host.ts` 是 Electron-free 的内核装配缝，headless 判卷直接 import；Electron main 只消费其出口。它是进程级单例（`createKernelHost` 每进程只建一次）。
- **多工作区**：`KernelHostDeps.workspaces[] + activeWorkspace`；会话→工作区归属走 `sessions.ts` 的 root 注入族，run 以 `RunOverrides.logPath/workspace` 第一优先注入，多工作区并发 run 零 core 改动。
- **漂移检测**：每会话记 `{size, mtimeMs}` 快照，run 启动前重读 stat，不一致则拒绝该次 run（不静默覆盖）。
- **每会话取消**：run 建 per-session `AbortController` 经 `RunOverrides.signal` 注入；`cancel(sessionId)` 只 abort 该会话。
- **轮中插话（steering）**：`steer()` 把一句话递进正在跑的轮次，落 `user_message{origin:{kind:"steering"}}` 且**不开新轮**；会话不在跑则 fail-visible，渲染层回落为入队。

### 5.2 窗口、宿主与平台集成

| 模块 | 职责 |
|---|---|
| `window-state.ts` | 窗口位置/大小持久化与工作区裁剪 |
| `window-vibrancy.ts` / `boot-theme.ts` | 窗口材质实验开关；启动期主题（避免白闪） |
| `menu.ts` / `menu-template.ts` / `shared/menu-commands.ts` | 原生菜单；命令 id 经 push 通道交渲染层执行（多数动作的真身在渲染层，主进程没有那些状态） |
| `terminal-host.ts` + `pty-bridge.ts` | PTY 起停、输入、resize、退出；随包原生 PTY 助手 |
| `browser-host.ts` + `browser-agent-tools.ts` | `WebContentsView` 浏览器窗格；无 preload；元素选择/清除数据；代理工具 |
| `project-preview.ts`（core）+ 预览运行时 | 项目预览服务与快照 |
| `thumb.ts` / `temp-file.ts` | 附件缩略图；粘贴落盘临时文件与清理 |
| `crash-recovery.ts` / `app-log.ts` / `diagnostics-bundle.ts` | 崩溃恢复、主进程日志、诊断包导出 |
| `single-instance.ts` / `quit-guard.ts` / `run-notification.ts` | 单实例、退出前警告（在跑会话）、运行完成系统通知 |
| `settings-migration.ts` / `project-path-gate.ts` | 设置迁移；IPC 路径只允许已注册项目/临时工作区 |
| `smoke-probe.ts` | `CAIRN_SMOKE=1` 的真实窗口冒烟探针 |

### 5.3 IPC 协议与桥面

- **通道名唯一事实源**：`apps/desktop/src/main/channels.ts` 的 `INVOKE_CHANNELS` / `PUSH_CHANNELS`；映射类型是完整性红线（`AgentApi` 增方法而这里不加行 ⇒ typecheck 红）。
- **当前规模**：**177 个 invoke 通道 + 10 个 push 通道**（`channels.test.ts` 钉住表长）。
- **协议版本**：`src/main/ipc-protocol.ts` 的 `IPC_PROTOCOL_VERSION = 62`（v60 `browserCapture` / v61 作品导出与 Bot 创建 / v62 作品直存本机）；渲染层期望版本经 vite define 构建期注入，挂载即比对，失配 fail-closed 亮 fatal 面。
- **preload 不手抄第二份**：invoke 由通道表 `Object.fromEntries` 程序化生成；push 通道显式包装以提供退订函数。
- **类型面**：`AgentApi` 与 `src/main/ipc-protocol.ts` 是共享类型；跨层 `import type` 编译期擦除，渲染层产物零运行时 import `src`。
- **错误文本**：`src/error-text.ts` 统一把异常折成可读一句话，IPC 拒绝路径不吞错。

### 5.4 渲染层架构

#### 5.4.1 分层与方向

```
derived/ （纯投影：事件流 → 视图数据）
   ↑
state/   （状态簇钩子：状态 + 动作，无 JSX）
   ↑
panes/ + components/ （props 进、事件出）
   ↑
App.tsx  （组合根：只接线）
```

`App.tsx` 现在是极薄的组合根（`useWorkbenchModel()` → `WorkbenchView`），实现住在 `panes/` 与 `state/`。

目录现态（文件数为量出值，不做承诺）：`state/` 34 个、`derived/` 19 个、`components/` 139 个、`panes/` 12 个。

#### 5.4.2 六条机械不变量（`pnpm renderer-layer-check`）

| 规则 | 内容 | 为什么 |
|---|---|---|
| **I1** | `components/**`、`panes/**` 不许 import `App.tsx` | 防止模块图成环；否则热更新与单测都会拉起整个应用 |
| **I2** | `state/**` 不许 import `components/**` | 状态层不许长出界面；两份会长歪 |
| **I3** | `derived/**` 必须纯：无时钟、无随机、无 IO、无 `await/async`、无未登记运行时依赖、无模块级可变态 | 投影必须可判卷；时钟要当参数传入 |
| **I4** | 行数帽：渲染层每文件 ≤ **1200** 行；`App.tsx` ≤ **900** 行，只许收紧 | 逼单体拆分；帽是阶梯不是理想值 |
| **I5** | 渲染层可达的 `src/` 模块（含传递依赖）不得 import `node:*` / `electron` | 2026-12-17 实测事故：`kernel-profile` 拖入 `node:timers/promises`，设置页整页打不开而单测全绿 |
| **I6** | 同一张图不得摸宿主全局：`Buffer` / `__dirname` / `__filename` / `process.env` / `process.platform` / `process.cwd` 等 / `require()` | `patch-parse` 的 `Buffer` 让补丁卡遇非 ASCII 文件名整张崩 |

要点：

- import 提取用 **TypeScript 解析器**而不是逐行正则——本仓 16 个渲染层文件是多行 import，旧正则对它们等于没长牙。
- 判据先剥注释与字符串再扫，注释里写禁词不算犯规。
- 规矩本体在 `apps/desktop/src/renderer/LAYERING.md`；`tests/renderer-layer.test.ts` 在临时目录造违规样本，钉「每条规则真的会红」。

#### 5.4.3 渲染层的三个关键底座（含一处与 CODE-WIKI 的差异）

1. **图标**：本检出中渲染层**直接使用 `lucide-react`**（`grep -rl 'lucide-react' apps/desktop/src/renderer` 现读 79 个文件，如 `components/AppRail.tsx` 的 `const icons = { chat: MessageCircle, … }`）。`docs/CODE-WIKI.md` 提到的 `components/icons.tsx` 与 `Ic` 表、`providerHue()` 在本次检出里**不存在**，按代码为准；新增图标沿用 lucide 即可，不要再造第二套图标层。
2. **markdown 渲染**：`markdown.tsx` 的 `parseBlocks`（纯函数）+ `<Markdown>`。零依赖、零 `dangerouslySetInnerHTML`，全 React 文本节点转义，链接只放行 http(s)；未闭合围栏按「开放代码块」渲染（流式不闪烁）；样式全部 `.md-*` 前缀（不许裸选 `pre`，会漏进 `.kv pre`）。
3. **粘底滚动**：`useStickyScroll.ts`。程序化滚动必须 `behavior:"instant"`（`.stream` 有 `scroll-behavior:smooth`，否则高频写入排队成动画、「近底」判定抖动）；「回到底部」浮钮挂 `.zone-stream`，不挂滚动容器内；消息重排必须保留 `.row user/assistant`、`.toolcluster`、`data-round-anchor` 这些锚（TurnRail 的跳轮/flash 靠 DOM 查询它们）。

#### 5.4.4 交互与状态

- **状态簇**：`state/` 下按职责切（`workbench`、`sessions`、`drafts`、`run-queue`、`projects`、`chrome`、`inspector-layout`、`plugins-marketplace`、`update-notice` 等）。新簇的判据是「状态能不能用一句话说清」。
- **纯投影**：`derived/` 提供 `stream`、`timeline`、`session`、`run`、`todo`、`usage`、`process-fold`、`tool-verbs`、`change-labels`、`verification-labels`、`plugins`、`runtime-face`、`orchestration`、`trail` 等。
- **窗格**：`panes/`（`WorkbenchView`、`WorkbenchSidebar`、`DestinationWorkspace`、`QueueDock` 等）与 `components/` 的 `PaneDock`/`PaneMenu`。
- **窗格登记**：`pane-registry.ts` 的 `PaneKind` = `changes` / `plan` / `tasks` / `file` / `terminal` / `browser` / `sidechat` / `plugins` / `session`；`movePane`、`lastOpenedPane` 等纯函数在此。
- **目的地**：`navigation.ts` 的 `APP_DESTINATIONS` = 对话 / Bot / 插件 / 记忆 / 自动化；插件、记忆、自动化是带左侧分类栏的持久页。
- **快捷键与浮层**：`shortcuts.ts`、`pane-shortcuts.ts`、`overlay-mutex.ts`（浮层互斥）、`overlay-focus.ts`（焦点管理）、`ime.ts`（中文输入法回车守卫）、`CommandPalette`。
- **无障碍**：全部目的地与主要页面动作键盘可达、焦点可见；密集控件最小 28px，主要触控控件 ≥32px；状态不单靠颜色；跟随系统与 App 内 reduced-motion。

### 5.5 设计系统

- **暖奶油底色 + 陶土强调色 + 克制的深色主题**（`apps/desktop/PRODUCT.md` 品牌承诺）；不引入紫蓝渐变、卡内卡、装饰球背景、展示体字。
- **CDS 官方 token 逐字节 vendored**：`vendor/cds-official/tokens.css` 来自 Claude Desktop 3.6556.2 的 `@ant/cds` 令牌表（sha256 与来源在 `UPSTREAM.json`）；**永不手改**，只能重新抽取；`tests/cds-parity.test.ts` 对摘要与名字计数漂移即红。
- **adapter 只映射不复制**：`cds-adapter.css` 右侧必须是 `var(--official)` 或 `from var(--official) h s l`；写字面量会与上游脱钩。禁止 `--x: var(--x)` 自引用（CSS 循环 → 声明被丢弃）。
- **色彩桥接**：Cairn 颜色是 HSL 三元组（`hsl(var(--bg-100))`），CDS 发整色；用相对色彩桥接，避免改 ~900 处调用点。
- **深色双写**：CDS 深色按 `[data-mode="dark"]`，Cairn 主题写 `data-theme`；两处都写（`themeKeysOf`），否则深色静默回落浅色。
- **双轴缩放**：`html[data-text-size=sm|md|lg]` → `--rem-scale`；`html[data-ui-size="1..5"]` → `--size-scale`，乘在每个几何 calc 上。缺省 `md`/`2` 对既有用户逐像素零变化。
- **验收是量出来的**：用 `apps/desktop/scripts/cds-values-probe.cjs` 在真实渲染器读 `getComputedStyle`，不是看 CSS 文本像不像。

### 5.6 桌面测试与视觉自查

- **行为/渲染测试约 347 个文件**（`apps/desktop/tests/`）：既有纯逻辑与契约测试，也有 `react-dom/server` 渲染结构判卷（分组头、`标准 · 窗口 128.0k`、`class="check">✓<`、设置导航六分区顺序、`<Switch` 恰 3 处等）。
- **读源码文本的断言必须读整个面**：`apps/desktop/tests/helpers/app-surface.ts` 的 `readAppSurface()` / `readAppShell()`。指着单个文件做 `not.toContain`，代码一搬就空转通过——空转不是通过，是断言被削弱。
- **离屏视觉自查**：`apps/desktop/scripts/ui-gallery.cjs`（`capturePage` + 假 `AgentApi`，不跑真模型、不触发系统录屏权限）；另有大量 `*-smoke.cjs` 覆盖布局、交互、审批、队列、终端、浏览器、设置、分享、更新等真实窗口路径。
- **打包冒烟**：`scripts/smoke.mjs`（构建产物）+ `package.mjs` 的 strict 校验与 `packagedSmoke` 标记。

---

## 6. 数据与存储

### 6.1 落点总表

| 数据 | 位置 | 说明 |
|---|---|---|
| 会话事件日志 | `<workspace>/.agent/sessions/<id>.jsonl` | append-only；事件 id = 1-based 行号 |
| sidechat | `<workspace>/.agent/sessions/sidechats/<id>/events.jsonl` | 首行 `session_meta{kind:"sidechat", parent_session_id}` |
| 覆盖前快照 | `<workspace>/.agent/snapshots/` | `tool_result.snapshotId` 指向；支持还原并落 `file_restored` |
| 语言服务器配置 | `<workspace>/.agent/lsp.json` | 扩展名 → `languageId` 映射；插件 `.lsp.json` 是另一入口 |
| 验证配置 | `<workspace>/.agent/config.json` 的 `verify` | 缺省探测 `package.json` 的 `lint`/`test` |
| 项目层记忆 | `<workspace>/.agent/{ARCHITECTURE.md,DECISIONS.md,preferences.md,memory/}` | `memory/MEMORY.md` 为索引 |
| 项目权限规则 | `<workspace>/.agent/permissions.json` | 要求审批 / 拒绝的规则库 |
| 全局记忆 | `~/.config/cairn/memory/`（可配 `M2D_MEMORY_HOME`；桌面注入 `userData/memory`） | 全局层只有 `MEMORY.md` 与主题正文 |
| 插件数据与信任表 | `~/.config/cairn/plugin-data/`（`M2E_PLUGIN_DATA` 可覆盖） | `plugin-trust.json` 与插件 userConfig |
| LSP 运行态 | `CAIRN_LSP_HOME ?? ~/.config/cairn/lsp-runtime` | 按工作区路径哈希分文件；**指进工作区即拒写** |
| 桌面设置 | `<userData>/settings.json` | `AppSettings`；原子写 |
| Provider 密钥 | `<userData>/provider-keys.local.json` | 0600 本机文件；桌面不再读写钥匙串密文 `provider-keys.json` |
| 插件密钥 | `<userData>/plugin-secrets.local.json` | 0600 本机文件；桌面不再读写钥匙串密文 `plugin-secrets.json` |
| 项目注册表 | `<userData>/projects.json` | 已登记工作区 |
| 窗口状态 / 日志 / 诊断 | `<userData>/window-state.json`、`<userData>/logs/`、诊断包 | |
| 用量账本 | 各会话日志 + 读侧缓存 | 跨工作区只读扫描 |
| 分享授权账本 | `share-grants.json` | 只存 token 的 SHA-256 |
| 自进化 | `<workspace>/.agent/evolve/`（playbook / ledger / 实验 / 候选） | 跨轮读料 |
| 模块包 | `<workspace>/modules/{staging,installed}/` + `grants.json` | 安装期批权限、执行期落沙箱 |

### 6.2 工作区路径的唯一构造点

`src/app-data.ts` 的 `projectAgentPath(workspace, ...segments)` 是 `<workspace>/.agent/…` 的唯一构造器：

- **空工作区硬拒**（`WorkspaceRequiredError`）。历史事故：`join("", ".agent", "memory")` 返回相对路径，写入静默落到调用方 cwd——实测把测试文本写进本仓真实项目记忆并进了 `MEMORY.md` 索引，导致之后每场会话提示词都带上那句话。
- 相对工作区（`"."`、`"../x"`）照旧放行：那是调用方的显式意图，由 `resolveRunWorkspace` 锚到 cwd。
- 守卫（判断某段路径是不是 `.agent`）与构造分开写：合并会让改名时两边一起错。

### 6.3 事件日志的写侧语义

- **立即落盘、不做微批**：保持「先落 JSONL 再回调」与崩溃窗口语义。
- **句柄缓存 32 个 + `dev/ino` 校验**：`agent-runner` 会先 `rm(logPath)` 再 `createEventLog`，不校验会把事件写进已 unlink 的旧 inode。
- **半写尾行修复**：尾部无换行时倒扫找最后一个换行；若尾段能解析成完整事件则补换行保留，否则截断并告警；读取期间文件变化则报错且**不修改原文件**；超过 64MiB 无换行拒绝处理。
- **拒绝软链**：`open` 带 `O_NOFOLLOW`，`ELOOP` 直接报错。
- **写入前校验**：未知事件类型、`tool_result` 缺 `output`、消息缺 `content` 都拒绝写入（fail-loud 在写入口，比读路径深处抛类型错好诊断）。
- **`ts` 盖在落盘这一处**：不让每个生产者自己记得；producer 自带值原样保留。
- **脱敏在持久化边界**：内存流是原件（安全扫描要真内容），写盘是脱敏副本；只换字符串叶子，不改事件形状。

### 6.4 会话链与来源视图

- `src/events/session.ts` 的 `replaySession()` 解析父链并按 `boundary_event_id` 拼接有效视图；环、越界、格式错误均抛 `SessionReplayError`。
- `src/events/session-ref.ts` 与 `session-view.ts` 支持「来源引用」（指针分叉下的跨文件事件引用），压缩重挂与 sidechat 提升沿用同一口径。
- `src/events/projection.ts` 只做**解释**：`effectiveEvents` 施加回退指针 / 元数据补丁，`sessionMetaPatch` 汇总会话元数据补丁，`effectiveBoundary` 给出有效边界；`replay()` 自身不解释。

### 6.5 记忆系统

- **两层**：项目层（随代码走）+ 全局层（跨项目）。
- **注入**（`memory/inject.ts`）：固定回注名单（`ARCHITECTURE.md` >4KB 只注大纲、`DECISIONS.md` 最近 N 条、两层 `MEMORY.md` 索引）+ 总预算（默认 6K token，按 token 而非字符计）+ 超限整行丢弃保尾部与截断提示 + 安全四件（立场声明、控制标签转义、工作区外 `@path` 首次批准）。
- **检索**（`memory/retrieval.ts`）：本轮问话与索引行做词面匹配（CJK 二元组 + 拉丁词，复用 `map/retrieve` 的 `tokensOf`），命中 top-k 注入**正文**（RECALL 段），并记强度账（testing effect）；休眠条目不注，强命中可唤醒。
- **强度与巩固**：`strength.ts`、`consolidate.ts`、`distill.ts`（会话末沉淀，走 `X-distill` 分层审批：项目层免批、全局层合并审批）。
- **索引硬上限**：`MEMORY.md` 行数与字节双帽，写入端拒绝并提示下沉正文。
- 注入路径上的副作用（ref 决议、强度账）**绝不抛进注入**，失败只记一次日志。

### 6.6 符号地图与影响面

- `map/build.ts`：工作区扫描 → per-file tree-sitter tags（`{mtime,size}` 缓存于应用数据目录，**绝不进用户仓库**）→ 加权图 → 个性化 PageRank → 预算渲染；任一步异常静默降级为空地图，绝不阻断 loop。
- 载荷目录（`fixtures/`、`outputs/` 作为工作区相对第一段）默认不入图——实测曾把 67% 的地图预算给了载荷。
- `map/retrieve.ts` 与 `memory/retrieval.ts` 共用切词尺；`impact/` 在写后回注跨文件波及（`impactAnalysis` 默认开），`impact/coverage.ts` 负责「这张图覆盖了多少」。

### 6.7 自进化与 Evolve 的落盘

- `evolution/`（收束信号 → 规则/反思补丁 → 账本 → 下一轮系统提示）与 `evolve/`（实验、候选、shadow、playbook、技能毕业、离线评估）分层：纯函数判据在 `src/agent/`，IO 与装配在 `src/main/evolve/`。
- 实验分配写进 `session_meta.evolve`（`SessionEvolutionStamp`）：缺席 = 不在实验中（不是对照组）；`arm:"none"` 才是「在实验中但未分配」。
- 补丁必须过确定性门（字段与读数一致、同轮去重、有界）；任何一段红都不阻塞落盘，退化为对应段缺省行为。

---

## 7. 质量保障与验证体系

### 7.1 三层验证（`docs/TESTING.md`）

| 层 | 跑什么 | 何时跑 |
|---|---|---|
| **L1 · 公开契约** | `PUBLIC_GATES`（**现读 33 项**）：类型、核心/桌面测试、权限/沙箱、安全、回放、会话语义等 | 每个 PR / push，`pnpm verify` |
| **L2 · 发布认证** | `head-cert-check`、`mutate-verify`、`mutate-needles-check`、`head-import-check`、`bench-judge-spec-check`、`gym-check` | 维护者发布前或夜跑，不阻塞公开 PR |
| **L3 · 历史审计** | 内部文档台账、历史证据与体积审计 | 私有审计仓，不随公开仓库分发 |

L1 名单的唯一事实源是 `scripts/gate-manifest.ts` 的 `PUBLIC_GATES`；CI 只调用 `pnpm verify`，不手抄第二份名单。`tests/ci-public-face.test.ts` 校验这份暴露面。

### 7.2 门禁清单与运行器

`scripts/gate-manifest.ts`：

- `GATES`：全部门清单，**现读 39 道**（含 `typecheck`、`test`、`e2e`、各类 `*-check`、`desktop-test`、`head-cert-check`、`mutate-verify` 等）。
- `PUBLIC_GATES`：公开 L1 最小可信集，**现读 33 道**。
- `CERT_GATES`：认证面替调用方跑的门，**现读 22 道**，每道带 `budgetMs` 实测读数（超预算只出声不判红）。
- `EXEMPT_SCRIPTS`：显式豁免表（当前为空）；`checkGateManifest()` 兜底「scripts 侧无孤儿」——新增 `*-check` 脚本却忘登记，会得到一道**从不运行的门**（历史实例：`provider:check`）。

`scripts/gates.ts` 运行器要点：

- `pnpm verify` = `--public --direct`；`pnpm gates:all` = 全表；`--only=a,b` 调试单门；`--direct` / `DSH_GATE_DIRECT=1` 绕过 pnpm spawn。
- **未证 ≠ 通过**：`countUnverified` / `gateUnverified` / `unverifiedBreakdown`（`scripts/assertion-health.ts`）统计未证项，**绿而零输出**按未证计入；`--strict-unverified` 或 `DSH_STRICT_UNVERIFIED=1` 让未证直接判红。
- `--only` 未命中任何门时显式报错退出，不会因为循环零次而打印「全部通过」。
- `desktop-test` 这道门里同时跑桌面套件与 `desktop-boundary-check`。

### 7.3 测试规模与配置

| 套件 | 配置 | 用例文件（现读） | 说明 |
|---|---|---|---|
| 核心 | `tests/vitest.config.ts` | **697** 个 `tests/*.test.ts` | `pool: "forks"`；`testTimeout: 30_000`（对齐实测，不是放松断言）；低内存机器（≤8.5GiB）自动 `maxWorkers: 2` |
| 桌面 | `apps/desktop/vitest.config.ts` | **347** 个 `tests/**/*.test.ts(x)` | `environment: "node"`；`pnpm --filter cairn-desktop test` 链尾还跑边界检查 |

- 两份配置都调用 `scripts/lib/vitest-isolation.ts` 的 `ensureVitestIsolation()` 隔离宿主家目录与暂存目录，判卷不读写真实用户数据。
- `pnpm test:capped` = 同一张表加 `--maxWorkers=2`，是 8GB 机器上的可复现读数口径（默认 worker 数会过订阅，报出的是负载假红灯）。
- 共用靶子 `fixtures/todo-app` 的三支判卷在 `beforeAll` 拿 `tests/app-fixture-lock.ts` 的跨 worker 文件锁，避免互相改写。
- 桌面判卷有相当比例是 `react-dom/server` 的结构断言（分组头、`标准 · 窗口 128.0k`、设置导航顺序、`<Switch` 计数等），以及读源码文本的接线断言。

### 7.4 判据纪律（改任何检查前先读）

- **不修改冻结 fixtures、不弱化断言、不降低验证要求来换绿灯**。要改判据，单独说明理由。
- **读源码文本的断言必须读整个面**：`apps/desktop/tests/helpers/app-surface.ts` 的 `readAppSurface()`（应用外壳面）与 `readAppShell()`（App.tsx + state + derived + panes）。只读单个文件做 `not.toContain`，代码一搬就**空转通过**——空转不是通过，是断言被削弱。
- **位置敏感断言**（`between`、锚点前 N 字符窗口）不要用面；跨文件拼接会让它空转或假绿，应单独读它要的那个文件。
- **恒真式体检**：`scripts/assertion-health.ts` 提供 `scanAssertionHealth` / `scanTautologies` / `scanEmptyAsserts` / `scanDisjunctions` / `scanCommentBoundaries`；`gates.ts` 用它扫描空断言与恒真形状。**让门说的话等于门测的事。**
- **反向验证是硬要求**：每条核心判据都要有一条能证明它**会红**的用例（`no-progress-check --self-test`、`renderer-layer-check` 的违规样本、`routing-check` 的换价对照等同族做法）。
- **判据有缺陷 ⇒ 换判据，不许改代码去绕**。
- **认证面 ≠ HEAD**：工作树可以替 HEAD 遮红（本仓实测过 86 笔提交跑在红灯上）。要 HEAD 认证必须在隔离 worktree 里跑整表。

### 7.5 变异测试与 HEAD 认证

| 命令 | 量的是什么 | 注意 |
|---|---|---|
| `pnpm mutate-verify` | **HEAD**，在一次性 worktree（`.worktrees/gate-mutate-verify`）里跑变异表 | 未提交的改动**测不到**；先提交再跑 |
| `pnpm head-cert-check` | **HEAD**，在 `.worktrees/gate-head-cert` 里做「切树 → 核 rev → 补依赖 → import 面 → 门表 → typecheck → 全量判卷」 | 同样只认提交；引用时必须同时给出被测提交号 |
| `pnpm mutate-needles-check` | 变异锚点与判据的配平 | 每笔交笔都应成立 |

报告纪律（`AGENTS.md` Release verification）：说清实际跑过的命令、真实断言数、失败/跳过/未证项，以及证据覆盖的是**工作树**还是**某个提交**。

### 7.6 评测、基准与探针

| 命令 | 用途 |
|---|---|
| `pnpm bench` / `bench:long30` / `bench:chain32` / `bench:chain48` | 跑 `fixtures/bench/*` 任务集，输出到 `outputs/` |
| `pnpm eval-report` | 汇总评测报告 |
| `pnpm acceptance-eval` | 验收用例（`fixtures/acceptance/`） |
| `pnpm context-quality-eval` | 上下文质量评测（`fixtures/context-quality/`） |
| `pnpm external-bench` | 外部基准接口（`src/interop/benchmarks.ts`） |
| `pnpm gym-check` / `gym-draft` | 判卷健身房：案例、草稿、评分 |
| `pnpm perf-baseline` / `perf-summary` | 投影/重放/会话列举性能基线（N≥5 取中位，含「增量 = 全量逐字节」自检） |
| `pnpm prompt-cost` / `tool-choice` / `observe-surface` / `facts` | 提示词固定成本、工具选择、可见面与事实快照 |
| `scripts/replay/*.ts` | 从真实会话语料回放读数：门判定分布、压缩承诺、卡死烧钱、延迟、验证归因等 |

评测态度（`docs/TESTING.md`）：测试证明的是**当前产品契约**，绿不等于模型能力好，也不等于用户任务一定完成；缺凭据时 `provider:check` 明确标「未证」，不写成通过。

### 7.7 桌面测试、冒烟与视觉验收

- **行为/渲染套件**：`apps/desktop/tests/`（347 个文件）覆盖通道表完整性（`channels.test.ts`）、IPC 消费普查（`invoke-consumer-census.test.ts`）、协议版本（`tests/ipc-protocol-version.test.ts`）、CDS 一致性（`cds-parity.test.ts`）、CSP 构建（`csp-build.test.ts`）、无障碍、对比度、焦点环、布局、审批、队列、终端、浏览器等。
- **真实窗口冒烟**：`apps/desktop/scripts/` 下**现读 75 个** `*-smoke*` 脚本，覆盖布局、交互、审批、取消/恢复、队列、终端、浏览器、设置导航、分享、更新提示、通知、崩溃边界等；`pnpm --filter cairn-desktop smoke` 是构建产物冒烟。
- **离屏视觉自查**：`ui-gallery.cjs`（`capturePage` + 假 `AgentApi`，不跑真模型、不触发录屏权限）；`design-audit.cjs`、`cds-values-probe.cjs` 用于量真实 `getComputedStyle`。
- **打包校验**：`package.mjs` 做严格校验与 packaged smoke，产物附 `release.json` / `SHA256SUMS` / `build-info.json`。
- **CI**：`.github/workflows/verify.yml` 在 `macos-latest`、Node 24、`pnpm install --frozen-lockfile` 后先核对 Electron 运行时版本与安装包一致，再跑 `pnpm verify`；另有 `codeql.yml`。

---

## 8. 开发指南与工程约定

### 8.1 五分钟认识改动落点

| 你想改 | 先读 | 必须跑的检查 |
|---|---|---|
| 事件形状、重放、分叉、游标 | `AGENTS.md` 的 Event log 一节、`docs/adr/0005-log-structural-records.md` | `pnpm event-semantics-check` + `pnpm test` |
| Agent 循环、权限、验证、交付 | `src/agent/loop.ts` 头注、`src/permissions/autonomy.ts` 头注 | `pnpm gate-check` / `autonomy-check` / `tools-check` |
| 工具新增或工具面 | `src/tools/index.ts`、`src/tools/base.ts` | `pnpm tools-check`、`pnpm prompt-surface-check` |
| 插件 / MCP / hook / skill | `src/agent/plugins/index.ts`、`docs/adr/0006-lazy-mcp-server-activation.md` | `pnpm plugins-check` |
| 桌面渲染层 | `apps/desktop/src/renderer/LAYERING.md`、`apps/desktop/PRODUCT.md` | `pnpm renderer-layer-check` + `pnpm --filter cairn-desktop test` |
| 设计系统 / CDS | `AGENTS.md` 的 Design-system parity 一节 | `apps/desktop/scripts/cds-values-probe.cjs` 实测 |
| 门禁与判据 | `scripts/gate-manifest.ts`、`scripts/assertion-health.ts` | `pnpm gate-check`、`pnpm verify` |
| 打包与发布 | `docs/desktop-preview.md`、`apps/desktop/scripts/package.mjs` | `pnpm --filter cairn-desktop build` + `smoke` |

### 8.2 新增能力的四条路径

1. **新增“agent 做了什么”的事实** → 优先给既有事件加可选字段，并在注释里写清**缺席语义**。
2. **新增“日志结构控制记录”**（回退指针、元数据补丁）→ 只能复用 `session_meta` / `session_meta_update` 那族既有形状，`replay()` 保持逐字；解释写进 `src/events/projection.ts`。
3. **新增权限或风险档** → 同时在 `GATE_LAYERS` / `GATE_VERDICTS` / `TOOL_BLOCK_REASONS` / `HARNESS_HOLD_REASONS` 这些**运行时数组**里登记，并在 `tests/gate-audit.test.ts` 补用例，否则穷尽断言会红。
4. **新增工具** → 在 `src/tools/index.ts` 注册（`tools-check` 钉数量，改数要同步判卷）、给 `base.ts` 规格、检查模型可见面与执行面一致（`prompt-surface-check`）、明确权限分类（`risk.ts` / `network.ts`）。

### 8.3 渲染层：新增状态簇 / 面板

依 `LAYERING.md` 五步：

1. 挑边界清楚的簇（状态能用一句话说清）；
2. 新建 `state/<簇名>.ts`，导出 `use<簇名>(deps)`，返回 `{ 状态, 动作 }`，无 JSX、不 import `components/`；
3. 搬代码时**逐行原样搬**（判卷常钉声明行与依赖数组写法）；
4. `App.tsx`（或 `WorkbenchView`）里解构，名字保持与搬走前同名；
5. 跑 `node --import tsx scripts/renderer-layer-check.ts` 与 `pnpm --filter cairn-desktop test`，两者都绿才算搬完。

搬 JSX 到 `panes/` 的额外规矩：面板是展示件（props 进、事件出）；懒加载组件要跟着搬且**不许把 `lazy(() => import(...))` 改成静态 import**（会撑大主窗闭包，体积门变红）；判卷认的字面量必须原样留在新文件里。

### 8.4 插件与模块包开发

- 插件 manifest 是 Claude Code `plugin.json` 的超集（未知字段警告、不阻断）；一个插件容器可装 skill / prompt / hook / agent / MCP / LSP。
- 三个 first-party MCP 插件在 `plugins/office-pptx`、`plugins/office-docx`、`plugins/office-xlsx`，每个含 `.claude-plugin/plugin.json`、`.mcp.json`、`server/index.mjs`。
- skill 调用名 `/plugin:skill`，MCP 工具名 `mcp__plugin_<plugin>_<server>__<tool>`。
- skill 渐进披露：常驻上下文只有路由清单（`SKILL_ROUTING_CHAR_LIMIT = 1536` 字符），触发后才注入全文。
- MCP 懒加载（ADR 0006）：服务器级激活，上限 2 台 / 20 把工具；>20 工具的单台 server 走单工具子集模式；active 生命周期 = 一次 run。
- 模块包（SEMA bundle）：见 `docs/evolution-bundles.md`；`manifest.json` + 子进程 `stdin/stdout` JSON 协议；`shell.exec` 不声明即拒载；`fs.write` 决定工作区是否可写；包安装目录永远只读；执行走沙箱，沙箱不可用则拒绝执行。
- 改 `src/agent/plugins/` 或插件加载逻辑必须跑 `pnpm plugins-check`（覆盖发现、skill、hook、信任门、MCP、权限门）。

### 8.5 代码与注释风格

本仓注释风格有明确取向，改代码时应保持一致：

- **注释解释“为什么”和“不这么写会怎样”**，尤其记录**实测事故**（日期 + 现象 + 后果）。这是本仓最强的防腐手段。
- **缺席语义必须写死在字段注释里**：这个字段没有时代表什么，禁止读成 0 / 空 / 默认。
- **同一事实只有一处**：常量、名单、路径、文案尽量抽成单一导出（如 `DEFAULT_COMPACTION_RATIO`、`projectAgentPath`、`trustFilePathOf`），不要在第二个文件里手抄。
- **纯函数优先**：判据（选档、路由、权限、压缩策略、交付检查）尽量是纯函数，零 IO、零时钟，便于判卷与进指纹。
- **不为了让检查变绿而改判据**；不引入“第二个事实源”。
- 只做外科手术式改动：每行改动可追溯到本次请求；不顺手重构、不动无关格式；自己产生的孤儿 import/变量要清掉。

### 8.6 提交与协作

- 提交前默认 `pnpm verify`；改桌面必须额外跑桌面套件（核心测试只证明核心）。
- 不提交密钥、私有会话、真实用户数据或本机绝对路径。
- **不提交或推送，除非用户明确要求**。
- 保留其他会话未提交的改动：不复位、不 stash、不卷进本次提交。
- 行为纪律（`CLAUDE.md`）：先想再写、简单优先、外科手术式改动、目标驱动执行（先定验收命令再改，收尾报告真实读数）。

---

---

## 9. 关键设计取舍、已知边界与路线图

### 9.1 八个关键取舍（附理由）

| # | 选择 | 替代方案 | 为什么选它 |
|---|---|---|---|
| 1 | **事件溯源 + 投影**（日志是唯一事实源，界面与上下文都是投影） | 内存状态机 + 可选日志 | 只有日志是事实源，「重放、分叉、审计、可解释」才能同时成立；否则界面状态与日志会各自漂移 |
| 2 | **不新增事件类型，优先加可选字段**（`origin` / `gate` / `blockedBy` / `hold` 等） | 每个新能力一个事件类型 | 新事件类型会让每条旧日志的重放都多一个分支；字段可缺省，旧日志逐字不变 |
| 3 | **控制记录只描述日志本身**，`replay()` 保持哑且逐字 | 让 `replay()` 边读边解释回退/补丁 | 一旦 `replay()` 会解释，「JSONL 逐字节可重放」与「event id = 行号」就同时破掉；解释归投影 |
| 4 | **分叉是指针不是拷贝** | 复制父会话前缀 | 拷贝会让子会话与父会话立刻分道扬镳且体积翻倍；指针保留血缘、可追溯、可撤销 |
| 5 | **沙箱与权限是两道独立的闸** | 用权限决定是否沙箱 | 权限回答「谁批准」，沙箱回答「OS 上真的只能做这些」；合并会让「批了就等于全开」 |
| 6 | **运行起点选档，不在途换档**（`lean/standard/deep`） | run 中途热替换 loop 参数 | 中途热替换会让「为什么这轮花了这么多钱 / 停在这里」无法归因；档位只改有界参数，语义不动 |
| 7 | **桌面壳不打包 core 链**（`entry.cjs` + `tsx/cjs` 直跑 TS） | esbuild 全量打包 | 打包会把 `ROOT` 漂到 `apps/`，fixtures 运行时静默落空；直跑保持 `import.meta`/ROOT 逐文件保真 |
| 8 | **失败态必须是自己的状态**（三态/四态，不压成布尔或空数组） | 「没有 / 空 / 失败」统一成空 | 「没量到」被读成「量到 0/没有」是本仓反复点名的腐坏形状（MCP 状态、LSP 状态、插件装载、账本读不动等） |

### 9.2 已知边界（写清楚，不粉饰）

- **平台**：桌面安装包是 macOS arm64、macOS 13+，ad-hoc 签名、未公证；Windows / Linux 桌面与英文 UI 尚未交付（`docs/ROADMAP.md`）。
- **模型**：默认 DeepSeek；实际能力取决于所配 provider 与网络。测试绿不等于模型任务成功，`provider:check` 在缺凭据时标「未证」。
- **打包**：DMG 默认 ad-hoc、未公证；Developer ID 签名与公证的钩子已接好，但仍需在持有证书/公证凭据的构建机上实测。
- **动态能力面**：`desktop-panel` 类型的模块包能过安装管线与装载校验，但渲染层**没有加载入口**，装载面如实拒绝并显示「已装 · 不会生效」；`tool` 与 `content-pack` 是当前真会生效的两类。
- **hook handler 档位**：`command` / `http` / `mcp_tool` / `prompt` 四档已兑现；`agent`（子代理型钩子）仍未兑现，装载期按「未兑现」拒载并点名。
- **记录在案的坑**（`docs/adr/0007`）：2026-10-25 一次对象库 pack 丢失后做过历史重建；重建段的提交粒度有折叠，引用已对齐到折叠提交，仓库自身的 DAG 拓扑与原始开发过程不完全一一对应。
- **多端同步**：V1 不做。跨机器协作只走「脱敏分享包」（`share-bundle`）。
- **`desktop-test` 进认证面较晚**：2026-10-12 之前 `apps/` 的判卷不在任何 HEAD 口径的认证面里（`scripts/gate-manifest.ts` 里如实记着这段账）。
- **单测绿 ≠ 打包能跑**：渲染层 I5/I6 两条规则正是 2026-12-17 两起「单测全绿、界面整页打不开」事故的产物。
- **沙箱读取面仍是「全读减敏感名单」**：`(allow file-read*)` 之后按 `SENSITIVE_HOME_PATHS` 逐条 deny（凭证文件/目录、其他 agent 的本地数据、`~/.config/cairn`）；名单外的其他项目 `.env`、`~/.gitconfig`、`~/.zshrc` 等仍可读，事件脱敏只在写盘侧做，读到的内容可能原样进入模型上下文。`~/.npmrc` 在名单内：依赖它配置私有源/镜像的 `pnpm install` 在沙箱内读不到配置。
- **沙箱不可用时的降级**：`tool-gates` 在 `sandbox.available === false` 时让 `run_shell` 落回原执行路径；`sandboxRisk` 判 `high`，`full-access` 也退回逐次审批（交互出审批卡；无人值守/无 `askGate` 拒绝且不执行）。`verifyExec` 同样过审批门：每条验证命令经 `currentSession()?.askGate` 发 `verify_exec` 卡（一次性，不记 scope、不落规则），批准才 `defaultExec` 直跑；无门 / 拒绝 / 超时 / 无人值守返回 `cause: "skipped"`——这是环境拍（不扣修复额度、不驱动返修，`auto` 拍到此收束，手动 `/verify` 记 `environment-red`）。`diagnose` 在降级态会先过工具层审批、随后每条命令再过 `verify_exec`（双卡、逐条知情）；worker 的 verify 走同一道门。`sandbox === null`（未接线）维持旧直跑。
- **`.agent/` 的两道写保护**：内容工具有词法段判定 + 软链 realpath 复查；`run_shell` 只有保守的词法闸（命令串出现 `.agent` 路径段即拒跑，会误伤正当命令），绕过靠 Seatbelt profile 里的 `deny file-write* .agent` 兜底。

### 9.3 路线图（`docs/ROADMAP.md`）

**现在（1.0.0）**：桌面为主交付面（中文、DeepSeek 默认、DMG 即用）；桌面壳可构建可打包；核心能力齐备（项目/会话、工具、权限五档、沙箱、记忆、插件、自动化、诊断包）；核心与桌面行为测试全绿，产品契约门在每次 PR 运行。

**下一步（按优先级）**：

1. **可分发安装包**：DMG 已发布；Developer ID 签名与公证钩子需在持证构建机实测。
2. **普通用户任务模板**：做展示页 / 做小工具 / 改已有项目（ADR 0004 的首批任务类型提供可点击起点）。
3. **平台与语言**：评估 Windows 与英文 UI；在此之前 README 首屏明确写「macOS / 中文」。

**非目标（当前版本）**：账号体系、团队协作、云端托管、支付；数据库/后端托管；跨软件桌面操作；对未验证模型的「能力排名」或营销式评分。

### 9.4 产品评审：体验、信任与定位（2026-12-23；第 1、5 条已做 v1）

> 本节记录 2026-12-23 的一次产品评审结论，面向非开发者的主用户。各条「现状」按当日工作区核对（含未提交改动）并标注已做/未做——**只有行内写明「已改 / 已做」的条目才有对应实现，其余仍是建议，未排期**。实现以代码为准。

**和谁比、卖什么。** 面向非开发者的同类选择有 Lovable、Codex 桌面应用、Claude Cowork（评审时的外部认知，未在本仓库核实）。不建议用「最强 agent」做卖点；更窄的候选定位是：**中文、用自己的 DeepSeek Key、文件留在自己电脑上、改坏了能退回去的小网页制作工具**——是否成立要找目标用户试用验证。

#### 产品体验

| # | 待改进项 | 现状（2026-12-23 核对） |
|---|---|---|
| 1 | **把「点哪里改哪里」做成主流程**：预览常驻对话旁；点一个按钮，说「大一点」，改完能对比前后。这比继续加内核能力更容易让人感到好用 | **2026-12-23 已做**：选元素时自动截「改前」，浏览器工具栏「对比改前」截当前页作「改后」并排对比（新 IPC `browserCapture`，协议 v60）；会话跑完（按工作区运行态判）且浏览器正看预览页时自动刷新预览；⌘⇧S 在没有就绪预览且当前工作区可预览（`projectDiagnose` 判 supported）时先起预览，等页面加载完再进入选择（不可预览的工作区不报预览错，退回旧行为）。**预览常驻**：预览就绪即记住该工作区上次的预览目标（`localStorage` 键 `cairn.preview.targets.v1`），进入工作区时自动重开并保证浏览器窗格在对话旁（每个工作区激活只接一次：切会话不重复抢，专注模式与用户手动关掉的窗格不抢）；从没预览过的受控静态目录（diagnose supported + static）也自动开（Vite 首次不自动，要跑 `pnpm install`；预览过一次后常驻）；首页（无会话）不自动起 |
| 2 | **需求模糊时先给选项**：只说「做个网站」时，先问用途和内容，再给两三种可视化风格让他挑；动手前用大白话列出要做什么 | `clarify` 工具与 `ClarifyCard` 已有（1–4 问，每问 2–4 个选项或自由文本，分步表单）；系统提示只有一条泛化规则「歧义会改变结果时才问 1–4 个问题」。没有「做个网站」的提问模板或风格选项预设；`propose_plan` 面向多文件/结构性改动（goal/files/approach/verify），没有「先用大白话列计划」的约束 |
| 3 | **让成果能发给别人**：做完网页后，提供打包导出与静态托管的图文指引，不必自己做云服务 | 账户菜单「分享…」是脱敏分享包（`share-bundle`：工作流 / Bot / 团队 / 产物 / 授权会话，不含网页文件或 zip）。另有项目导出（`src/main/project-export.ts`：把整个项目目录拷到所选位置，排除 `node_modules/dist/.git/.agent/.DS_Store`，静态模板双击 `index.html` 可看）；状态层已有 `exportActiveProject`（`apps/desktop/src/renderer/state/chrome.ts`）接 `projectExport`，但没有任何组件/按钮引用它。没有静态托管指引 |
| 4 | **对新手先藏起插件市场和 MCP**：非开发者很难判断一个信任提示意味着什么，先只提供审核过的几个 | **没有新手模式**：`AppRail` 对所有用户无条件显示「插件」，插件窗格随时可开，设置里「MCP 服务器」是「模型与能力」组的固定分区，插件页的三段筛选是「全部 / 连接器 / 技能」（连接器即 MCP）——与 ADR 0004 后果里「首屏不出现插件/技能/记忆/多代理等高级概念」尚未对齐。官方市场目录未配置时，发现页只显示内置精选目录（可浏览） |

#### 信任与发布

| # | 待改进项 | 现状（2026-12-23 核对） |
|---|---|---|
| 5 | **隐私说明补一句**：引导页写只保存在本机、「不会上传」，但没提对话和读取的代码会发给模型服务（默认 DeepSeek）；应直接写明 | **2026-12-23 已改**：第 1 步 `STR.onboarding.pointLocal` 去掉「不会上传」，改为「你的文件、对话记录和密钥都只保存在这台电脑上。」，并新增 `pointModel`「对话内容和你让 Cairn 读取的代码会发送给你配置的模型服务（默认 DeepSeek）。」；`README.md`「隐私与数据」同步改为「对话内容与读取的代码只会发送给你自己配置的模型服务」。第 2 步在工作区改动里已扩成 provider 选择（DeepSeek / Anthropic / OpenAI / Gemini / GLM，默认仍为 DeepSeek + `deepseek-flash`） |
| 6 | **发布前配好默认更新源**：`updateManifestUrl` 默认为空，已安装用户收不到新版本与安全修复提示 | `DEFAULT_SETTINGS.updateManifestUrl` 默认 `""`（「未配置更新源」显式态）：为空时启动检查提前返回，手动「检查更新」也只得 `unconfigured`；全仓没有 electron-updater 或 GitHub release 等其它通知路径；只有用户在「设置 → 关于与更新」手填地址才会检查 |
| 7 | **先叫 Beta**：公证与真实用户试用完成之前，Beta 比 1.0.0 更能管理预期 | 版本号 `1.0.0`（根包与桌面包 `package.json`；`CHANGELOG.md` 记 `[1.0.0] - 2026-12-21`）；安装包默认 ad-hoc 签名、未公证（`apps/desktop/scripts/package.mjs` 默认 `signing: "ad-hoc"`、`notarize: false`）；README、文档与应用里没有 Beta 标识；真人试用尚无记录（ADR 0004 把首轮真人试用列为待校准事项） |
| 8 | **确认目标用户用什么电脑**：目前只支持 Apple Silicon Mac；要做 Windows 版，得先解决那边的沙箱方案，不能直接裸跑 | `docs/macos-trial.md` 与 README：macOS 13+、Apple Silicon（arm64）；打包入口只允许 macOS（`apps/desktop/scripts/package.mjs` 非 darwin 即报错，架构取 `process.arch`）。沙箱是 macOS Seatbelt（`src/main/sandbox.ts` 调 `sandbox-exec`）；非 macOS 或自检失败时没有 Seatbelt，只能落回逐次审批（见 4.3.3、9.2） |

**若只做两件：先做第 1 条和第 5 条**——一条决定别人愿不愿意用，一条决定别人能不能放心用。

---

## 10. 附录

### 10.1 关键常量速查

| 常量 | 值 | 位置 | 说明 |
|---|---|---|---|
| `IPC_PROTOCOL_VERSION` | 60 | `src/main/ipc-protocol.ts` | 协议形状变更即 bump；渲染层失配 fail-closed |
| invoke / push 通道 | 175 / 10 | `apps/desktop/src/main/channels.ts` | `channels.test.ts` 钉表长 |
| 静态工具数 | 19 | `src/tools/index.ts` | `tools-check` 钉数量 |
| 已登记事件类型 | 39 | `src/events/types.ts` `KNOWN_TYPES` | `Record<AgentEvent["type"], true>` 漏登记即编译错 |
| `DEFAULT_COMPACTION_RATIO` | 0.8 | `src/agent/compaction-defaults.ts` | 压缩线唯一事实源（kernel-profile 引用同一常量） |
| 内核档位步数帽 | 16 / 50 / 120 | `src/agent/kernel-profile.ts` | lean / standard / deep |
| 内核档位压缩线 | 0.85 / 0.8 / 0.7 | 同上 | standard 引用 `DEFAULT_COMPACTION_RATIO` |
| `MAX_CONCURRENT_WORKERS` | 4 | `src/agent/orchestrator-config.ts` | 超限直接拒绝，不排队 |
| `READ_MODE_MAX_TURNS` | 40 | 同上 | 只读 worker 轮次帽 |
| `MCP_ACTIVE_SERVER_LIMIT` / `MCP_ACTIVE_TOOL_LIMIT` | 2 / 20 | `src/agent/plugins/mcp.ts` | MCP 懒加载上限（ADR 0006） |
| `MAX_RECONNECTS` | 2 | 同上 | MCP 断线重连上限 |
| `SKILL_ROUTING_CHAR_LIMIT` | 1536 | `src/agent/plugins/skills.ts` | 常驻上下文的技能路由清单帽 |
| `GOAL_TURN_CAP_DEFAULT` / `MAX` | 8 / 25 | `src/agent/goal-trace.ts` | goal 自动续跑轮次帽 |
| `DEEP_TASK_CHARS` | 400 | `src/agent/kernel-profile.ts` | 自动判 deep 的文本长度阈值 |
| `MAX_AUTO_APPROVALS` | 50 | `src/permissions/autonomy.ts` | 会话内连续自动放行断路器 |
| `CRITICAL_DENIAL_LIMIT` | 3 | 同上 | critical 连续被拒提示降档 |
| `LOG_HANDLE_MAX` | 32 | `src/events/log.ts` | 事件日志常驻句柄缓存上限 |
| `REPLAY_CACHE_BUDGET_BYTES` | 32 MiB | 同上 | 增量重放缓存预算 |
| `TAIL_SCAN_CAP` | 64 MiB | 同上 | 半写尾行扫描上限 |
| 渲染层行数帽 | 1200 / 900 | `scripts/renderer-layer-check.ts` | 通用帽 / `App.tsx` 帽，只许收紧 |
| `GATES` / `PUBLIC_GATES` / `CERT_GATES` | 39 / 33 / 22 | `scripts/gate-manifest.ts` | 名单即事实源 |

### 10.2 环境变量速查

| 变量 | 用途 |
|---|---|
| `DEEPSEEK_API_KEY` / `DEEPSEEK_MODEL` / `DEEPSEEK_ENDPOINT` | DeepSeek（产品默认通道） |
| `CAIRN_API_KEY` / `CAIRN_MODEL` / `CAIRN_ENDPOINT` | GLM |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_MODEL` | OpenAI 与兼容网关 |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` / `GEMINI_API_KEY` / `GEMINI_MODEL` | 另两家 provider |
| `DSH_APPDATA` | 全局应用数据根（与桌面 `userData` 同一族） |
| `M2D_MEMORY_HOME` | 全局记忆目录覆盖（headless / 判卷） |
| `M2E_PLUGIN_DATA` / `M2E_TRUST_FILE` / `M2E_BUILTIN_PLUGINS` / `M2E_USER_PLUGINS` / `M2E_FOREIGN_SOURCES` / `M2E_LOOSE_SKILLS` | 插件数据根、信任表、各作用域插件根 |
| `CAIRN_LSP_HOME` | LSP 运行态落盘目录（指进工作区即拒写） |
| `CAIRN_EVOLVE_HOME` | Evolve 数据根 |
| `CAIRN_WINDOW_VIBRANCY` | 窗口材质实验开关 |
| `CAIRN_SMOKE` | 真实窗口冒烟探针（并把 `userData` 隔离到临时目录） |
| `CAIRN_SIGN_IDENTITY` / `CAIRN_NOTARY_KEYCHAIN_PROFILE` / `CAIRN_APPLE_ID` | 打包签名与公证 |
| `CAIRN_NODE_BIN` / `CAIRN_PNPM_DIR` | 打包时指定便携运行时来源 |
| `DSH_GATE_DIRECT` / `DSH_STRICT_UNVERIFIED` / `GATE_CONCURRENCY` / `DSH_MUTATE_BUDGET_MS` | 门禁直跑、严格未证、并发、变异预算 |
| `M0A_PROVIDER` / `M0B_WORKSPACE` / `M1E_SAFE_MODE` 等 `M*` 变量 | 判卷与演示用开关（不是产品配置面） |

### 10.3 术语表

| 术语 | 含义 |
|---|---|
| **事件 / event** | 日志里的一行 JSON；`type` 决定形状，id 是 1-based 行号 |
| **重放 / replay** | 把 JSONL 逐行读回事件数组；不解释控制记录 |
| **投影 / projection** | 把事件流折叠成模型消息或界面视图；纯函数优先 |
| **控制记录** | 描述日志本身的记录（回退指针、元数据补丁），不是「agent 做了什么」 |
| **运行面 / runtimeFace** | 每轮在第一次模型请求前记录的「这一轮按哪张面跑」印章 |
| **门 / gate** | ① 权限判定的四层固定序；② 工具执行前的六道闸；③ `scripts/` 里的验收脚本。三者语境不同 |
| **留痕 / GateMeta** | `tool_result.gate` 里的 `{layer, verdict, risk?, mode?, scope?, ruleId?}` |
| **hold** | harness 主动按住一次**编排扩张**（预算/并发/取消/依赖链），与 `blockedBy`（拦工具调用）分列 |
| **幽灵交付** | 方案里承诺 create 的文件最终不在盘上；由 `delivery-guard` 判定 |
| **验收契约 / VerifyDeclaration** | 用户/宿主声明的验收命令清单；模型不能自提判据 |
| **worker** | 子代理；深度恒为 1，不继承主对话 |
| **worker 四态证据** | `verified` / `failed` / `stale` / `absent`（`workerVerificationEvidence()`） |
| **内核档位 / kernel profile** | run 起点选定的有界参数集（`lean` / `standard` / `deep`） |
| **SEMA bundle** | 模块包：`manifest.json` + 子进程 `stdin/stdout` 协议的可执行扩展 |
| **L1 / L2 / L3** | 公开契约门 / 发布认证门 / 私有历史审计 |
| **CDS** | Claude Design System；官方 token 表逐字节 vendored，经 adapter 映射 |

### 10.4 建议阅读顺序

- **想快速用起来**：`README.md` → 本文第 1–2 节 → `docs/macos-trial.md`（首次打开）。
- **想改内核**：`AGENTS.md` → 本文第 4 节 → `docs/CODE-WIKI.md` → 对应 ADR → 相关源码头注（本仓源码头注通常比文档更细）。
- **想改桌面**：`apps/desktop/PRODUCT.md` → `apps/desktop/src/renderer/LAYERING.md` → 本文第 5 节 → `apps/desktop/tests/helpers/app-surface.ts`。
- **想看判据怎么立**：`docs/TESTING.md` → `scripts/gate-manifest.ts` → `scripts/assertion-health.ts` → 本文第 7 节。
- **想写插件 / 模块包**：`docs/evolution-bundles.md` → `docs/adr/0006-lazy-mcp-server-activation.md` → `src/agent/plugins/index.ts` 头注。

### 10.5 本文档的取材与边界

- **取材**：本文所有路径、常量、命令与数字均来自本次检出（2026-12-22）的源码与脚本现读，以及仓库既有文档；量出值（文件数、通道数、门数、测试文件数）都写了「现读」，因为它们会随提交变化。
- **一处刻意偏离既有文档**：`docs/CODE-WIKI.md` 提到的 `components/icons.tsx` / `Ic` 表 / `providerHue()` 在本次检出中**不存在**；渲染层现用 `lucide-react`（79 个文件），本文 5.4.3 节按代码写，并把这一差异标明。
- **本文不替代**：`AGENTS.md`（硬规则）、`README.md`（对外行为）、`docs/CODE-WIKI.md`（符号索引）、各 ADR（裁决）。本文是给新加入者的**整体地图**；冲突时以源码、测试与 ADR 为准。
