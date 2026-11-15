# 变更日志 / Changelog

本文件按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 记录，
版本号按 [语义化版本](https://semver.org/lang/zh-CN/)。

> **这个文件记什么、不记什么**
>
> 本文件只记**对外交付面变了什么**——命令、行为、边界、可见的产物。
> 内部开发过程与历史证据不随公开仓库分发。

---

## [未发布]

### 新增

- **仓库治理面**：贡献指南 [`CONTRIBUTING.md`](CONTRIBUTING.md)（四层文档怎么落、改了什么跑哪些门、
  提交面纪律、PR 自检清单）、行为准则 [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)、
  安全策略 [`SECURITY.md`](SECURITY.md)（私密报告通道、支持范围表、响应口径）、
  支持说明 [`SUPPORT.md`](SUPPORT.md)（按问题类型选渠道）。
- **GitHub 协作面**：Issue 表单（Bug / Feature 两个结构化模板 + 指向私密漏洞通道的 contact link）、
  PR 模板（自检清单与贡献指南 §8 同一套判据）、[CODEOWNERS](.github/CODEOWNERS)、
  [Dependabot](.github/dependabot.yml)（npm 与 GitHub Actions，分组升级减少锁文件碎片 PR）。
- **静态安全分析**：[CodeQL 工作流](.github/workflows/codeql.yml) 覆盖 `src/`、`apps/desktop/src/`、
  `bin/`、`scripts/`（取料面与夹具不进分析面）。**告警不自动阻断合并**——
  本仓的沙箱与 fail-closed 路径天生长成「看起来危险」的样子。
- **工程规范文件**：`.editorconfig`（跨编辑器统一换行与缩进）、
  `.gitattributes`（统一 LF；二进制与取料面单独标注）。

### 变更

- **任务验收合同闭环**：`--goal` 长任务同时使用 `--verify` 声明验收命令时，目标完成（`done`）现在只认「按这套声明跑绿」的最后一次父流验证证据（`verify_result.source: "task"`）；仓库自带 lint / 探测面 / 模型自跑命令不再能替考卷盖章。未声明判据的会话行为逐字不变；`plan.verify` 仍只作方案说明，模型不能自己出考卷。裁决见 [`docs/adr/0010-task-acceptance-contract.md`](docs/adr/0010-task-acceptance-contract.md)。
- **工具底座统一（第五批）**：LSP 长驻 client 的请求接入会话取消（只发 `$/cancelRequest` 并收束该请求，不杀 client、不动 8000ms 超时）；MCP `tools/call` 的 32KB 头尾截断现在带 `tool_result.truncation`（`head-tail` + 省略量），输出文案逐字不变。另修 `plugins-check` 判卷夹具的 8 处信任表自撞：信任表移到 workspace 之外的主机临时目录，并补「workspace 内信任表必被 fail loud 拒载」的反向证人；裁决见 [`docs/adr/0011-plugins-check-trust-file-location.md`](docs/adr/0011-plugins-check-trust-file-location.md)。
- **工具底座统一（第四批）**：`spawnTracked` 新增可选取消通道（`signal` + `onAbort`），与既有超时强杀并列但不混归因；`git_read` / `render_image` 接入会话取消，取消时真杀整棵进程树。`truncation` 结构读数铺到 `git_read` / `list_dir` / `read_doc`；不传 signal 的其余 10 个 `spawnTracked` 调用点逐字旧行为。
- **工具底座统一（第三批）**：`tool_result` 新增可选 `truncation`（`count`/`bytes`/`lines`/`head-tail`/`whole-file` + 省略量），`grep`/`glob`/`read_file` 的截断事实不再只活在 `[truncated:]` 文案里；给模型看的提示逐字不变。`ToolContext.requestId` 让工具看见本轮提交幂等键（不落事件流，`callId` 仍是关联键）；`grep`/`glob` 的 rg 子进程接入会话取消信号，取消时真杀进程而非超时后继续跑。`submissionRequestId` 的既有语义（同 id 复用原提交）按 ADR 0005 保持不变。
- **工具底座统一（第一批）**：工具自己抛出的失败现在带机器可读分类（`tool_result.errorCode`：`invalid_args` / `not_found` / `path_denied` / `cap_exceeded` / `timeout` / `unwired` / `upstream_error` / `unexpected`），与「执行前就被六道闸拦下」的 `blockedBy` 分列；给模型看的回执文案逐字不变，未分类的旧行为一个字段都不多。`clarify` / `propose_plan` 显式透传会话取消信号，并补上等人门 abort/超时收束的行为证人；生产装配根原有的 `signal` + 无人值守 60s 超时接线不变。
- **方案门读盘失败不再静默放行**：会话日志损坏（中段坏行、权限、软链等）时明确拒绝该轮运行，不再折成「没有待决方案」而敞开写面；仅「会话日志尚不存在」仍算空会话。
- 持久工具授权按本机工作区保存，验证配置变更后需要重新批准。升级后可在审批提示中重新保存常用授权。
- **许可**：改为 **AGPL-3.0-only**（open-core；商业授权见 [`LICENSING.md`](LICENSING.md)）。
- **仓库面**：公开树移除内部证据、台账与历史研究材料；公开 CI 改为 `pnpm verify`（31 道产品契约门）。
- **首次启动**：桌面空屏恢复 `firstRunSub` 说明，首次打开能看到产品用途。
- **CI 最小权限**：`verify` 工作流由默认写权限收紧为 `contents: read`。
- **CI 并发组**：`verify` 按 `workflow + ref` 分组，同一 ref 上**被取代**的旧趟被取消，
  最新那趟仍跑完并给出读数。连续推送时不再叠出多趟并行——省的是计费分钟，判读口径不变。
- **默认分支更名**：`zcode` → `main`（`zcode` 作为默认分支名非常规，且落后活跃线）。

> ⚠️ 本节只记**对外可见**的变化。门禁读数、判卷条数、当前进度一律不进本文件。

---

## 0.2.0 — 2026-10-30

桌面端进入开发者预览形态（仍为 ad-hoc、未公证；受众边界见 ADR 0004）。

### 新增

- Electron + React 桌面壳：项目与会话、模型/权限档、插件/记忆/自动化、设置页与命令面板。
- 数据可携带：偏好导出/导入/恢复默认、诊断包、许可证导入、记忆导出、用量 CSV。
- 发布与支持：版本/构建来源（build-info）、启动更新提醒、DMG（含 Applications 快捷方式）、
  打包态冒烟、`--doctor` 诊断。
- 安全与诚实：演示 provider 显式标识「演示模式」，未配置更新源/插件目录/许可证显示显式状态。
- 打包可核对：版本化的运行依赖锁、`release.json`、`SHA256SUMS`，依赖声明漂移会拒绝打包。

### 不在本版

- 不在本版：Apple 公证、自动下载/安装更新、英文界面（Developer ID 签名同暂缓）。

---

## [0.1.0] - 2026-10-06

首个内测版（B1：自用/内测开发者先行；受众与范围裁决见
[`docs/adr/0002-v1-audience-b1-internal-beta.md`](docs/adr/0002-v1-audience-b1-internal-beta.md)）。

### 新增

- CLI 交付面：`cairn <任务>` 目标轮、`--goal` 目标模式、四档 `--mode`、`--replay`/`--fork`/`--compact`、
  `--serve`（调度器常驻）、`--provider demo`（零凭据预录剧本）
- 本版新增：`--version`、`--doctor`（环境自检：Node/凭据在位/沙箱/工作区可写，不回显密钥值）、
  `scripts/install.sh`

### 不在本版交付面

- 0.1.0 时不在交付面：桌面端（`apps/`，ADR 0001/0002 裁决；桌面端见 0.2.0）
- npm 发布（B2 门，见 [`docs/b2-checklist.md`](docs/b2-checklist.md)）

<!--
  链接区：Keep a Changelog 的惯例。增版本时同步加一行 [x.y.z] 链接。
  首版没有 compare 基准（仓库创建时的提交即 0.1.0 的落点）。
-->
[未发布]: https://github.com/W117C/cairn-harness/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/W117C/cairn-harness/releases/tag/v0.1.0
