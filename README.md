# Cairn — 可重放的 AI 编码 agent

> 事件溯源（event-sourced）的 agent 内核：每一步都落成 JSONL 事件，因此**同一份日志可以被重放、分叉、审计**。

[![verify](https://github.com/W117C/cairn-harness/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/W117C/cairn-harness/actions/workflows/verify.yml)
[![license](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](./LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20.11%20%3C25-5FA04E?logo=node.js)](https://nodejs.org)
[![pnpm](https://img.shields.io/badge/pnpm-11.21.0-F69220?logo=pnpm)](https://pnpm.io)

Cairn 是一个面向本地项目的 AI 编码助手：CLI 和 macOS 桌面应用共用同一套事件溯源内核。
它在你的工作区里读代码、改代码、跑测试，并把每一次工具调用、权限判定和验证结果写进可重放的 JSONL。

> **产品主交付面是 macOS 桌面应用（`apps/desktop/`）；CLI 保留为技术底座与高级入口。** 当前版本 1.0.0：中文界面，默认使用 DeepSeek（`deepseek-flash`），下载 DMG 即可使用，无需安装 Node 或 pnpm。安装包为本地 ad-hoc 封装、未经 Apple 公证，首次打开步骤见 [`docs/macos-trial.md`](docs/macos-trial.md)。许可证见 [`LICENSING.md`](LICENSING.md)。

## 隐私与数据

- 桌面应用不需要账号，也不做遥测：Cairn 不收集、不上传使用数据。
- 代码、会话记录与设置都保存在这台 Mac 上；对话内容与读取的代码只会发送给你自己配置的模型服务。
- 桌面端的 API Key 保存在本机仅当前用户可读写的文件里，不弹钥匙串。旧版钥匙串里的密钥不会自动迁过来，需要重新粘贴。CLI 走环境变量。
- 你的代码与密钥属于你；本仓库不附带任何发行方密钥。

## 快速开始

需要 Node `>=20.11 <25`（以 `package.json` 的 `engines` 为准）与 pnpm 11.21.0（运行 pnpm 需要 Node `>=22.13`）。

```sh
git clone https://github.com/W117C/cairn-harness.git
cd cairn-harness
./scripts/install.sh
./bin/cairn.mjs --doctor
```

真实任务（CLI 示例）：

```sh
export DEEPSEEK_API_KEY=<你的 key>
./bin/cairn.mjs --provider deepseek "把 tests 里失败的那个用例修好"
```

## 这是什么

- **事件溯源**：每轮一份 JSONL，事件 id 就是 1-based 行号；`replay()` 原样返回事件，控制记录由投影解释。
- **可分叉**：会话分叉是 `{parent, boundary}` 指针，不复制父会话事件。
- **fail-closed**：审批没人应答时当场拒绝，不伪装成工具失败；默认档下改工作区内的文件自动放行（快照可撤回），跑命令、联网、改工作区外的文件逐次审批。
- **本地优先**：状态、会话、记忆与插件都在本机。桌面端的 API Key 保存在仅当前用户可读写的本机文件中，CLI 用环境变量。
- **可审计**：工具调用、权限判定、验证结果都留痕；`--replay` 能回放一条会话的决策链。

## 桌面应用（macOS）

没有打开项目时，每个新对话的文件单独保存在 `~/CairnWorks/temp-workspaces/` 下。点击输入框下方的「作品文件夹」或作品卡上的「在 Finder 中显示」即可找到文件。要继续修改，请打开原对话。打开已有项目时，改动直接保存在原目录。

**普通用户（直接使用）**：从 [GitHub Releases](https://github.com/W117C/cairn-harness/releases) 下载 `Cairn.dmg`（Apple Silicon，macOS 13 或更高），打开后把 `Cairn.app` 拖进「应用程序」。运行应用不需要安装 Node、pnpm 或任何开发环境——便携运行时与终端助手已随包附带。首次打开向导会让你粘贴 DeepSeek API Key 并测试连接，然后选择默认权限档。

桌面端默认使用 DeepSeek 的 `deepseek-flash`（可在模型选择里切到 `deepseek-v4-pro`）；其他内置 provider（GLM / OpenAI / Anthropic / Gemini）可在「设置 → 当前通道与密钥」里配置。没有账号体系，不需要登录。

安装包未经 Apple 公证，首次打开被系统拦截时按 [`docs/macos-trial.md`](docs/macos-trial.md) 操作（「仍要打开」或 `xattr -dr com.apple.quarantine /Applications/Cairn.app`）。

**桌面壳源码**在 `apps/desktop/`（Electron + React + Vite），与 CLI 共用 `src/main/` 服务。从源码构建需要 Node 与 pnpm（见上方快速开始）；构建产物是 ad-hoc 签名、未公证的安装包。

![Cairn 首页：项目选择、任务输入与工作区](assets/readme/cairn-home.png)

![关于与更新：版本、构建来源、许可证与偏好备份](assets/readme/cairn-settings-about.png)

```sh
pnpm install --frozen-lockfile
pnpm --filter cairn-desktop build
pnpm --filter cairn-desktop smoke
node apps/desktop/scripts/package.mjs --out apps/desktop/release-$(date +%Y%m%d)
```

产物含 `Cairn.app`、`Cairn.dmg`（`hdiutil` 不可用时回退 `Cairn-macOS.zip`）、`release.json`、
`SHA256SUMS` 与 `build-info.json`（版本、lock 哈希、`packagedSmoke: passed`、签名方式、构建时间）。
DMG 内是 `Cairn.app` + `Applications` 快捷方式与安装说明。默认仍为 `ad-hoc` 封装（未公证）；
维护者可设置 `CAIRN_SIGN_IDENTITY` 走 Developer ID 签名，并设置 `CAIRN_NOTARY_KEYCHAIN_PROFILE`
或 `CAIRN_APPLE_ID` 触发公证与 stapler（未设置时保持未公证）。
首次打开说明见 [`docs/macos-trial.md`](docs/macos-trial.md)，打包细节见 [`docs/desktop-preview.md`](docs/desktop-preview.md)。

发布更新清单：

```sh
node --import tsx scripts/update-manifest.ts \
  --version 1.0.0 \
  --url https://example.com/Cairn.dmg \
  --sha256 <64位小写十六进制归档哈希> \
  --notes "桌面端 1.0.0" \
  --out update.json
```

清单为 `{ version, url, notes?, sha256? }`：version 必须三段 semver、url 必须 https、
`sha256` 可选（提供时校验 64 位十六进制）；带 `sha256` 的更新在暂存前校验归档哈希，
迁移失败会回滚到迁移前快照。

脱敏分享（账户菜单「分享…」）：导出/导入前先给出范围预览；API key/密钥、本地路径与未授权会话日志
在两侧都会被剥离；可签发访问令牌并在 `share-grants.json` 中撤销（账本只存 token 哈希）。绑定的
分享包内嵌由令牌派生密钥认证的 `grantProof`（只含摘要/认证标签，不含明文令牌），另一台机器可离线
校验范围、过期与内容完整性；本机账本存在匹配授权时仍以撤销/过期/范围为准。

## Provider

| provider | 环境变量 |
|---|---|
| `deepseek`（默认） | `DEEPSEEK_API_KEY` |
| `glm` | `CAIRN_API_KEY` |
| `openai` | `OPENAI_API_KEY` |
| `anthropic` | `ANTHROPIC_API_KEY` |
| `gemini` | `GEMINI_API_KEY` |

OpenAI 兼容网关可直接用 `OPENAI_BASE_URL` + `OPENAI_API_KEY`；表外模型用 `--model` 显式点名。
缺 key 会明确报错退出，不会静默换一家。

## 权限档（默认 fail-closed）

| 档 | 含义 |
|---|---|
| `read-only` | 只读面，写工具一律拒 |
| `default` | **默认档**：改工作区内的文件自动放行（快照可撤回）；跑命令、联网、改工作区外逐次审批 |
| `guided` | 按风险分级放行 |
| `auto` | 自动放行——必须显式 `--mode auto` |
| `full-access` | 全部放行（仅限受信任环境） |

审批门在管道 / CI / `--unattended` 下当场按拒绝收束。`run_shell` 在 macOS 上走 Seatbelt 沙箱：
写收敛到工作区、敏感目录拒读、默认断网；沙箱不可用时会明说，不假装有。

项目的权限规则可以要求审批或拒绝操作。本机的「总是允许」记录按工作区保存在应用数据目录。升级后需要重新批准旧项目里的持久授权。除 `full-access` 外，写入全局记忆需要逐次批准。

## 内核档位（运行起点选版）

同一套 loop，按任务换一组**有界参数**：步数帽、思考档、自动返修、压缩触发线、工具面宽窄。
事件模型、权限层、终止语义不动——所以「为什么这轮花了这么多钱、为什么停在这里」仍然可归因。

| 档 | 适合 | 步数 | 思考 | 验证/交付返修 | 压缩 | 工具面 |
|---|---|---|---|---|---|---|
| `lean` | 只读短问答 | 16 | 低 | 关 / 关 | 85% | 只留 7 把读与检索 |
| `standard` | 日常改代码（产品缺省） | 50 | 跟随默认 | 关 / 关 | 90% | 全部 |
| `deep` | 长任务 / 高难 | 120 | 高 | 开 / 开 | 70% | 全部 |

- CLI：`--profile lean|standard|deep`；不给就按任务形状自动选。
- 桌面：设置 → 运行内核（自动 / 精简 / 标准 / 深度），下一轮对话生效。
- **自动档不收窄工具面**：只有显式 `lean` 才会。收窄是用户的选择，不是自动替用户决定「哪些工具你看不见」。
- 选档依据（`explicit` / `auto:long-task` …）随运行时面写进日志：`cairn --replay` 与检查器
  「内核」页都能回答「为什么自动选了这一档」。依据不参与指纹、不产生漂移。

动态加载的边界（配置热加载、模块包子进程沙箱、运行时面指纹）见 [ADR 0010](docs/adr/0010-dynamic-runtime-face.md)；
模块包作者指南见 [docs/evolution-bundles.md](docs/evolution-bundles.md)。

## 事件日志

每轮落一份 JSONL，默认在 `<workspace>/.agent/sessions/cli-<时间戳>.jsonl`：

```
user_message → assistant_message → tool_call → tool_result → … → usage
```

重放一份日志：

```ts
import { replay } from "./src/events";
const events = await replay("<path>.jsonl");
```

会话分叉、目标、worker 事件都落在同一份；worker 的 diff 借 `callId: "diff-<agentId>"` 的 `tool_result` 落地。

## 工具

静态注册表 19 个（[`src/tools/index.ts`](src/tools/index.ts)；`tools-check` 钉着这个数）：

`read_file` · `read_image` · `render_image` · `write_file` · `edit_file` · `apply_patch` ·
`run_shell` · `grep` · `glob` · `lsp` · `clarify` · `propose_plan` · `todo_write` ·
`task_output` · `task_stop` · `git_read` · `calc` · `list_dir` · `read_doc`

`verify` — 系统验证门，由 loop 的 verify 钩子处理（未接线 = fail-closed），不在静态工具表里。

运行时还会按装配注入 `remember`、`spawn_agent` / `wait_for_agents` / `cancel_agents`、
`refine_goal`、`web_fetch`、`web_search`、`diagnose`。工具面不是提示词自觉：`allowedTools`
给出时不在表内的工具一律拒绝执行。

## 桌面与 CLI 的结构

- `src/agent/` — 事件循环、编排、worker、压缩、判卷层
- `src/events/` — append-only 事件流 + 重放 / 分叉
- `src/tools/` — 工具实现
- `src/permissions/` — 权限策略
- `src/providers/` — provider 适配器与模型注册表
- `src/main/` — electron-free 的应用服务（装配根）
- `apps/desktop/` — 桌面壳（Electron + React + Vite）
- `scripts/` — 构建、安装、评测与维护脚本

桌面 IPC 现读 **177 个 invoke 通道**（事实源 [`apps/desktop/src/main/channels.ts`](apps/desktop/src/main/channels.ts)，表长判据 [`apps/desktop/tests/channels.test.ts`](apps/desktop/tests/channels.test.ts)）。

## 开发与验证

```sh
pnpm verify          # 公开 CI 的 L1 全套
pnpm typecheck      # 只做类型检查
pnpm test           # 核心行为测试
pnpm test:capped    # 核心测试，限两个 worker（8GB 机器上的可复现读数）
pnpm --filter cairn-desktop test   # 桌面行为测试
```

测试与验证分层见 [`docs/TESTING.md`](docs/TESTING.md)。开发规则见 [`AGENTS.md`](AGENTS.md)；
架构索引见 [`docs/CODE-WIKI.md`](docs/CODE-WIKI.md)。

## 参与、支持与安全

- 贡献流程：[`CONTRIBUTING.md`](CONTRIBUTING.md)
- 问题反馈：[`SUPPORT.md`](SUPPORT.md)
- 安全漏洞：[`SECURITY.md`](SECURITY.md)（走私密通道，不要开公开 Issue）
- 行为准则：[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)

## 许可

Cairn 采用 **open-core** 模式：

- 本仓库代码以 **AGPL-3.0-only** 发布，全文见 [`LICENSE`](LICENSE)；
- Cairn 名称、Logo 与品牌视觉保留；商业版/云端/企业模块不在本仓库；
- 需要闭源集成、OEM 或 SaaS 托管可通过仓库的 GitHub Issues 联系维护者获取商业授权。

详见 [`LICENSING.md`](LICENSING.md)。
