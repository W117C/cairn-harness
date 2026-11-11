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

- **插件市场发布链**：第一方声明式插件源码、可复现 `.tgz` 打包、真实能力扫描、Ed25519 签名目录、随包离线目录与离线安装解析器；新增 `pnpm plugin-marketplace:build` / `pnpm plugin-marketplace:verify` 和 [`docs/plugin-marketplace.md`](docs/plugin-marketplace.md)。在线目录仍由环境变量覆盖，私钥不入库。
- **首次使用入口**：空屏新增可跳过、可重跑的非阻断四步引导；沿用既有设置持久化，不接管主区、不自动发送任务。
- **普通用户任务模板**：按 ADR 0004 提供「做展示网页 / 做轻量工具 / 改已有项目」三类可点击起点；点击只填入输入框，发送前可修改。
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

- **许可**：改为 **AGPL-3.0-only**（open-core；商业授权见 [`LICENSING.md`](LICENSING.md)）。
- **仓库面**：公开树移除内部证据、台账与历史研究材料；公开 CI 改为 `pnpm verify`（31 道产品契约门）。
- **首次启动**：桌面空屏恢复 `firstRunSub` 说明，首次打开能看到产品用途。
- **CI 最小权限**：`verify` 工作流由默认写权限收紧为 `contents: read`。
- **公开契约门**：`PUBLIC_GATES` 增加随包插件目录验签（31 → 32 道），目录、包、签名与来源定义漂移会挡住 PR。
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
