# 公开仓库整理与「面向大众」可用性审计

> 日期：2026-11-08（Asia/Shanghai）
> 对象：`W117C/cairn-harness`（GitHub）+ 本地公开候选分支 `product/public-candidate-20261108`
> 方法：只读盘点 Git 跟踪树、GitHub API、`package.json` / `workflow` / 文档与构建产物；未改产品代码、未发布、未重写历史。

## 0. 三句话结论

1. **判卷（测试/验收）不是都要放上去，但也不该一刀切删掉。** 产品契约判卷要留，`outputs/` 这类判卷证据和 `PROGRESS.md` 台账不用公开；详见 [判卷保留与退役清单](judging-retention.md)。
2. **产品现在不是「面向大众」，是「面向开发者的技术内测」。** CLI 能跑通，桌面能开，但安装门槛、首次启动、签名分发、语言/平台覆盖都还是内测面。
3. **仓库当前最大的问题不是代码质量，是「公开面」和「内部证据面」混在一起。** 公开候选树 8,594 个文件 / 310.4 MiB，其中 `outputs/` 占 5,425 个文件 / 228.4 MiB（按字节 73.6%），还有 825 个文件写着本机 `/Users/ze` 路径；`LICENSE` 又是「保留所有权利 / 仅限内测授权」，与公开仓库的语义冲突。

## 1. 仓库现状（可核对）

| 项目 | 读数 | 说明 |
|---|---|---|
| GitHub 可见性 | `PUBLIC` | 仓库已是公开状态（创建 2026-10-12） |
| GitHub 体积 | 168,046 KB（约 164 MiB） | `gh api repos` 的 `size` 字段 |
| 默认分支 | `main`（本地与 `origin/main` 同为 `2e6ccd28`） | 最后 push 2026-11-04；本地候选已到 2026-11-08 |
| `main` 跟踪树 | 4,853 个文件 / 80.3 MiB | 其中 `outputs/` 3,016 个文件 / 59.9 MiB（按字节 74.6%） |
| 公开候选树 | 8,594 个文件 / 310.4 MiB | 比 `main` 多 3,741 个文件，主要是 `outputs/` 与开发线 |
| `outputs/` | 5,425 个文件 / 228.4 MiB | 占候选树字节 73.6%；含 706 张 PNG、1,634 份 `.jsonl`/`.log` |
| `PROGRESS.md` | 4.2 MiB | 单文件；内部台账，页号是引用单位 |
| 测试 | 核心 670 个测试文件 / 7,977 条；桌面 336 个文件 / 2,298 条 | 2026-11-08 集成 tip `f6bece63` 认证读数 |
| 门禁 | `GATES` 40 道；CI 认证面 25 道 | `.github/workflows/verify.yml` |
| CI | `macos-latest`，30 分钟超时，`fetch-depth: 0` | 全量历史约 128 MB，只为喂内部台账/锚点检查 |
| 发布 | 仅 `v0.1.0`（2026-10-25） | `package.json` 已是 0.2.0；没有 0.2.0 的公开 Release |
| 依赖告警 | 本次 API 复核 0 条 open（ROADMAP 曾记录 24 条：6 high / 14 medium / 4 low） | 以 GitHub Security 页为准，本文不把历史告警数当现读 |
| 密钥/代码扫描 | 0 条 open secret-scanning、0 条 open code-scanning | 仍建议把扫描结果按提交核对 |
| 分支 | 远端 9 个（6 个 Dependabot + `main` + dev + 1 个 rescue） | 本轮删除了 `doc-layer-migration`（其 tip `da60f0dd` 已由 `rescue/doc-layer-migration-da60f0dd` 标签保留） |
| 许可证 | 专有「All rights reserved」，仅限内测授权，禁止再分发/公开部署 | 与「公开仓库」矛盾，是发布前必须先裁的 P0 |

## 2. 「判卷」到底该不该在仓库里？

### 2.1 该留的

- **产品行为判卷**：`typecheck`、核心 `test`、`desktop-test`、`e2e`、`sandbox:check`、`gate-check`、`security-check`、`replay-determinism-check`、`session-*`、`event-semantics-check` 等。它们是「可重放、可审计、fail-closed」这三个卖点的证据；删掉这些，公开仓库就只剩一份无法自证的产品源码。
- **最小必要的 fixtures**：跑上述判卷要用的固定任务、假 provider、沙箱靶子。它们是测试输入，不是内部证据。

### 2.2 不必留的

- **判卷证据**：`outputs/` 是「某次跑的日志/截图/证书」，不是产品；5,425 个文件、228.4 MiB，克隆成本高、浏览噪音大，而且其中 134 份 `.jsonl` 带真实 `user_message`/thinking，129 份会话/评测事件日志里有 31 份含用户主目录路径（ROADMAP 自己的记录）。**公开仓库不应默认携带内部运行痕迹。**
- **台账与内部文档**：`PROGRESS.md`（4.2 MiB）、`STATE.md`、`BLOCKED.md`、`archive/`、`docs/superpowers/`（约 50 份计划/设计稿）、`docs/REPOSITORY-STATUS.md`、`docs/b2-checklist.md`。这些是维护者自己的工作记忆，不是用户文档。
- **「判卷的判卷」**：`docs-check`、`repo-hygiene-check`、`evidence-typecheck-check`、`head-import-check`、`head-cert-check`、`mutate-verify` 一类。它们保护的是内部流程，属于 L2/L3，不应阻塞公开贡献者的 PR。

### 2.3 建议的公开/私有分层

```
公开仓库（产品面）                    私有审计仓 / 仓外归档（证据面）
├─ src/ apps/ tests/ scripts/          ├─ outputs/（全量历史证据）
├─ fixtures/（最小必要）                ├─ PROGRESS.md / STATE.md / BLOCKED.md
├─ docs/（用户文档 + ADR + 架构）        ├─ archive/
├─ .github/（Issue/PR/CI）              ├─ docs/superpowers/（计划与设计稿）
└─ README / CHANGELOG / LICENSE         ├─ docs/REPOSITORY-STATUS.md / b2-checklist
                                        └─ 变异锚点、head-cert 证据
```

一句话：**公开仓放「怎么用、怎么改、怎么证明它没坏」；私有仓放「我们怎么把每一笔做出来的」。**

### 2.4 按此分层清理后的量级（仅计算树内容，不含历史）

| 去处 | 文件数 | 字节 |
|---|---|---|
| 留在公开树（src / apps / tests / fixtures / scripts / 用户文档 / .github） | 3,092 | 73.3 MiB |
| 迁出（`outputs/`、`PROGRESS.md`、`archive/`、`docs/superpowers/`、内部 docs、`.impeccable`、根元数据） | 5,502 | 237.1 MiB |
| 合计 | 8,594 | 310.4 MiB |

即：**文件数减 64%，体积减 76%**，且产品代码、桌面、测试、fixtures 都在。真正的克隆体积还要另看 Git 历史（`outputs/` 已进入历史，需单独决定是否重写）。

## 3. 面向大众的可用性评估

### 3.0 先对照仓库自己接受的 ADR

[`docs/adr/0004-desktop-first-nontechnical-audience.md`](adr/0004-desktop-first-nontechnical-audience.md) 在 2026-10-15 已被业主接受，明确写的是：

- **受众：非专业开发者**；「Provider、endpoint、端口、依赖」等术语必须给普通模式替代表达或默认值，高级参数进「详情」。
- **交付面：桌面应用是主交付面**，CLI 只保留为技术底座与高级入口。
- **首批任务：做展示网页 / 做轻量工具 / 改已有项目**。
- **首屏不出现插件 / 技能 / 记忆 / 多代理等高级概念。**

按这份 ADR 的验收口径看现状，结论很直接：**产品还没有达到自己定义的大众面**。设置页仍有「模型与 Provider」「联网搜索」「进化」「工作树」；输入区仍有「方案」「引导」「思考」；首屏建议仍是「解释这个项目的结构 / 帮我把当前项目跑起来 / 列一个今天可以推进的小计划」——这是开发者任务，不是 ADR 0004 写的那三类普通用户任务。ADR 0004 是「已接受」，不是「已实现」。与此同时，README、SUPPORT、CONTRIBUTING、LICENSE 仍写着「B1 内测 / 仅限授权对象」——受众口径在仓库内部就没有统一：ADR 说非专业大众，交付文档说授权内测。

### 3.1 评分卡

| 维度 | 判定 | 证据 |
|---|---|---|
| 获取与安装 | ❌ 不合格 | 没有公开下载页；CLI 要 `git clone` + Node `>=20.11 <25` + pnpm 11.21（实际要求 Node `>=22.13`）+ API key；桌面包要源码构建 |
| 首次启动 | ❌ 不合格 | 桌面没有 onboarding wizard；`WorkbenchView.tsx` 原先把 `firstRunSub` 固定传 `null`（本分支已改为显示一句说明），但首屏仍没有完整引导；示例项目 `demo-ws` 未标记为演示 |
| 日常使用 | ⚠️ 勉强 | 对话主界面完整，但「方案 / 引导 / 思考 / 技能 / 引用文件」都是开发者语汇；左栏图标无文字标签 |
| 错误恢复 | ⚠️ 勉强 | `--doctor`、诊断包、fail-closed 都在；但文案面向工程排障，不是普通用户 |
| 平台覆盖 | ❌ 不合格 | 仅 macOS（`LSMinimumSystemVersion 13.0`）；无 Windows / Linux |
| 语言 | ❌ 不合格 | 界面与文档以中文为主；没有英文 UI，`CHANGELOG` 明确写「不在本版：英文界面」 |
| 分发与信任 | ❌ 不合格 | 仅 ad-hoc 签名、未公证；从网络下载会被 macOS 拦截；没有自动更新（README 明确「暂不做 Developer ID 签名或 Apple 公证」） |
| 许可证 | ❌ 不合格 | 专有、All rights reserved、禁止再分发/公开部署；与公开仓库受众不匹配 |
| 文档 | ⚠️ 勉强 | README 443 行、信息密度高；候选 README 的 `#30-秒上手` 锚点在「## 快速开始」结构下已失效；缺用户级 FAQ / 故障排查 |
| 质量 | ✅ 合格 | 核心 7,977/7,977、桌面 2,298 条全绿；25/25 认证门（`f6bece63`） |
| 安全 | ⚠️ 有保留 | 沙箱与 fail-closed 是强项；但公开树内含内部会话日志/本机路径，属于「仓库卫生」风险，不是产品漏洞 |
| 支持 | ⚠️ 勉强 | `SUPPORT.md` / `SECURITY.md` / `CONTRIBUTING.md` 齐全；但 SUPPORT 写着「未被授权不要提 Issue」，把公众挡在门外 |

### 3.2 用户视角

- **会终端、有 API key 的开发者**：CLI 路径可用。`./bin/cairn.mjs --version` → `--doctor` → `--provider demo` 能走通；`--help` 选项很多，但 README 足够。
- **普通开发者（不熟 agent 术语）**：可用但会卡在「先选项目还是先输入」「模型/Provider 在哪配」「方案/引导有什么区别」。桌面首屏没有一句话说明，`demo-ws` 会被误认为真实数据。
- **非技术用户 / 大众**：不建议现在开放。没有签名安装包、没有引导、没有英文、没有客服/更新通道；装上后第一屏的分区与术语会直接劝退。

### 3.3 实测：零凭据 demo 对普通用户是「误导级」体验

用 ADR 0004 的首批任务类型实测 `--provider demo`：

```sh
./bin/cairn.mjs --provider demo --mode auto --workspace /tmp/cairn-demo-audit "做一个介绍页"
```

实际输出是固定剧本：读 `src/todo.ts` → 写 `src/todo.ts` → 跑 `pnpm test`；两个工具失败（文件不存在、没有 package.json），最后仍打印「3 条测试全部通过，bug 已修复，任务完成」。README 用三段话说明了这是剧本、不要看台词看退出码——但**目标用户不会先读 443 行 README**。这正是「不容易上手」的具体形状：演示模式把「任务无关」和「假完成」直接展示给第一次打开产品的人。

另外，README 首图里的项目名是 `demo-ws`、任务标题是「接 routing 开关并跑全量验证」——这不是 ADR 0004 的首批任务类型，也会让第一次访问的人误以为这是给后端工程师的工具。发布前应换成干净的演示项目与「做展示页 / 做小工具 / 改已有项目」示例。

**结论：当前是「开发者内测版」（B1），不是「大众版」。** 如果现在把它当大众产品发布，最可能的反馈不是「功能少」，而是「装不上 / 打不开 / 不知道下一步点哪」。

## 4. 清理建议（按优先级）

### P0 · 先处理合规与隐私（不做完不建议继续公开）

1. **许可证与受众裁决**：二选一——(a) 改成真正的开源许可证（MIT / Apache-2.0 等），按开源产品运营；(b) 保持专有，但把仓库转为私有，只给授权对象。现在「公开仓库 + 禁止再分发」是自相矛盾的。
2. **隐私审阅**：对 `outputs/` 的 134 份含 `user_message` 的 `.jsonl`、129 份会话/评测日志、825 个含 `/Users/ze` 的文件逐条审阅。删除前先确认 `/Users/ze/Downloads/Cairn-archives/2026-11-08-5d3de6b8-dmehpqut/` 的归档可恢复（已有 5,593 文件 SHA-256 核对记录）。
3. **历史决定**：如果确认公开历史里不该有这些日志，必须单独评估 `git filter-repo` / 重建仓库；**只删 HEAD 不会缩小克隆体积，也不会消除已公开的历史**。这是业主决定，不是清理脚本能替代的。
4. **构建产物核对**：确认对外分发的 `Cairn.app` 用当前 `package.mjs` 重新打包（0.2.0）；旧的 `release/Cairn.app` 的 `Info.plist` 里 `CFBundleShortVersionString` 仍是 `44.9.1`（Electron 版本），不能拿去分发。

### P1 · 仓库结构（把公开面和证据面拆开）

1. 按 §2.3 建私有审计仓/归档，迁出 `outputs/`、`PROGRESS.md`、`STATE.md`、`BLOCKED.md`、`archive/`、`docs/superpowers/`、`docs/REPOSITORY-STATUS.md`、`docs/b2-checklist.md`。
2. 把约 20 个「判卷的判卷」测试随 L3 一起迁出（清单见 [judging-retention.md](judging-retention.md) §4）。
3. CI 切成 L1 / L2：PR 跑 L1（约 30 道），`workflow_dispatch`/`schedule` 跑 L2（head-cert、mutate-verify、bench）；L3 不进公开 CI。
4. 公开仓的 `docs/` 只留：README、快速开始、桌面预览安装说明、ADR、CODE-WIKI（架构）、CHANGELOG、SECURITY/SUPPORT/CONTRIBUTING。
5. `README.md` 首屏改成「一句话 + 3 步 + 一张图 + 平台/许可/限制」，把 443 行的技术细节下沉到 `docs/`。

### P1 · 产品可用性（决定「大众」是否成立）

1. **首次启动向导**：选 provider → 粘贴 key → 选项目 → 跑第一个示例任务；`firstRunSub` 打开，用一句人话说明 Cairn 是什么。
2. **演示数据显式标记**：`demo-ws`、示例任务加「演示」角标，避免被当成真实用户数据。
3. **DMG 分发**：至少给未公证的 Preview 包 + 明确的首次打开说明 + SHA-256；条件允许时补 Developer ID 签名与公证。
4. **平台/语言**：如果目标是「大众」，Windows 与英文 UI 至少补一个；如果只服务 macOS 中文开发者，就在 README 首屏明确写「macOS / 中文 / 开发者内测」，不要用大众语气。
5. **支持口径**：把 `SUPPORT.md` 的「未被授权不要提 Issue」改成公开受众可用的渠道说明（至少给 Discussions / Issue 模板 / 安全私密报告）。

## 5. 本次已做 / 未做

**已做（本地分支 `chore/public-repo-audit-20261108`，基于公开候选；见提交）：**
- 新增本文与 [判卷保留与退役清单](judging-retention.md)。
- 修正候选 README 的失效锚点：`#30-秒上手` → `#快速开始`。
- 在 `docs/superpowers/plans/2026-11-08-productization.md` 的清单「一」勾选前三项（决策表、D-9/D-11 输入消费者、分类提交），并指向本文。
- 修正 `docs/ROADMAP.md` 里过期的「24 条开放 Dependabot 告警」：2026-11-08 复核为 0 条 open。
- 更新 GitHub 仓库 About 描述（补上 macOS 桌面与「开发者内测」定位）；未改仓库可见性。
- 桌面空屏补回 `firstRunSub` 说明（`WorkbenchView.tsx` 由 `null` 改为 `STR.empty.firstRunSub`）；相关 34 条 UI/文案判卷通过。
- 删除远端冗余分支 `doc-layer-migration`（tip `da60f0dd` 与 `rescue/doc-layer-migration-da60f0dd` 标签相同，删除不丢提交）。

**未做（需业主裁决）：**
- 没有删除 `outputs/` / `PROGRESS.md` / `archive/`：仓库自己的规则与 `docs/history-evidence-migration.md` 都要求逐文件隐私审阅与业主确认；且删除 HEAD 不等于清理历史。
- 没有改 `LICENSE`、没有改仓库可见性、没有重写 Git 历史。
- 没有改 CI 或删除测试：L1/L2/L3 的切分需要连同测试迁移一起做，不能只改 workflow 让门「看起来绿」。
- 没有发布任何产物。

## 6. 一句话给业主

**判卷值得留，但留「能证明产品没坏的判卷」，不是留「我们内部怎么审自己」的判卷记录；产品值得给人试，但现在只适合给会终端、能配 key 的开发者试，离「大众、简单、容易上手」还差一个安装包、一个首次启动向导和一次许可证裁决。**
