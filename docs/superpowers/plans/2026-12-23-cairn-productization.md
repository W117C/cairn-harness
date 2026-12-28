# Cairn 产品化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 普通 Mac 用户不选文件夹也能做出网页、看到进度和成品、点选修改、在 Finder 找到作品并在重启后继续改。之后按阶段验证 agent 质量、Bot、记忆和可撤回的本地改进。

**Architecture:** 同一件作品由一个主控连续修改；可独立验收的检索或评审才并行。模型决定下一步，程序管理工作区、权限与执行，环境提供验证证据，用户确认成品。复用现有核心、桌面 IPC 和事件日志，不新增事件种类。

**Tech Stack:** TypeScript、Electron、React、Vitest、macOS Finder。

**Spec:** `docs/superpowers/specs/2026-12-23-cairn-productization-design.md`

## Global Constraints

- 主用户：不太懂代码的人；平台：Mac Apple Silicon。
- 安装允许按说明多点几步；首次使用填 API Key 后即可用。
- 用户不必先选项目文件夹；作品默认保存在这台 Mac 上，之后能打开继续改。
- 关键问题先问清；已经能判断清楚的，直接做。
- 工作中看进度、agent 做了什么、以及成品；代码默认不摊开。
- 网页作为作品展示；点选后可用「大一点」「换成蓝色」改那一块。
- 做完/做对：用户看过成品并觉得没问题。用户指出问题后 agent 接着改。
- 2026-12-28 业主确认保留 IPC v62：本机保存、Finder 定位、重启续改。保留文件夹复制与排除规则，不恢复 ZIP / DMG 桌面通道。
- 界面中文。插件等高级能力默认放进「更多」。Bot 是一级入口。
- Bot：不同能力/工具；群聊分工；用户观看并拍板；Bot 可自建定时任务（查看入口可在「更多」）。
- 记忆默认后台；查看/修改在「更多」。自进化只发生在这台电脑，改动可撤回；不自动改 GitHub 产品源码。
- `src/` 不依赖 Electron/UI；渲染层分层与行数帽；事件日志不新增非控制记录种类。
- 保留工作区其他人的未提交改动；不 reset、不 stash、不提交、不推送。
- 不改冻结 fixtures、不削弱断言、不降低验证要求。
- 核心测试在本机（8 GB）用 `pnpm test:capped`。

## Review Focus

1. 空文件夹或尚无 `index.html` 的默认作品：诊断为当前做不到时，界面必须用大白话说明，不能假装已经能预览。→ Task 4
2. 带服务端/PHP/非 Vite 构建链的已有项目：打开后必须给出「当前不支持」+ 下一步，不能静默当网页项目。→ Task 4
3. 不选文件夹创建作品：Finder 定位的是当前作品，不是启动目录，也不是上一件作品。→ Task 3
4. 完全退出后重开：原会话、原文件和已改内容都还在，续改不产生另一份作品。→ Task 3
5. 用户在一轮 `done` 之后指出问题：不得把「模型说完成」当成用户已验收；输入框仍可继续改。→ Task 6

## File Structure

| Path | Responsibility |
|---|---|
| `apps/desktop/src/main/index.ts` | 默认目录分配、启动时找回作品、Finder 定位 |
| `src/main/product-prompt.ts` | 产品主路径附加系统提示（问清、先看成品、中文、点选修改） |
| `apps/desktop/src/renderer/derived/work-surface.ts` | 纯投影：进度条、成品面、无画面说明、验收条是否出现 |
| `apps/desktop/src/renderer/components/WorkProductBar.tsx` | 成品条：预览、点选、试运行、Finder 定位、验收 |
| `apps/desktop/src/renderer/components/bots/BotCreateForm.tsx` | 创建能力与工具不同的 Bot / 团队 |
| `apps/desktop/src/renderer/components/bots/BotGroupChat.tsx` | 群聊观看与拍板 |
| `src/main/temp-workspace.ts` | 创建带标记的作品目录，重新发现已有作品 |
| `src/main/ipc-protocol.ts` + desktop channels/main | 保留 v62 的 `revealInFinder`、`upsertBot`、`upsertTeam`，不重放旧版协议升级 |
| Modify rail / empty copy / workbench | 主路径文案、Bot 一级入口、插件进「更多」 |
| Modify `src/agent/system-prompt.ts` | 拼接产品提示，不改 `BASE_SYSTEM` 原文字面量 |

---

## Phase 1 — 创作主路径

### Task 1: 默认作品目录与首页文案

**Files:**
- Modify: `src/main/temp-workspace.ts`
- Modify: `apps/desktop/src/main/index.ts`（`ensureTempWorkspace` / `resolveWorkspaceOrTemp` 的 baseDir）
- Modify: `apps/desktop/src/renderer/strings.ts`
- Modify: `apps/desktop/src/renderer/sessions-view.ts`（`workspaceLabel`）
- Modify: `apps/desktop/src/renderer/panes/workbench-empty-chip.tsx` 文案
- Test: `tests/temp-workspace.test.ts`
- Test: `apps/desktop/tests/work-label.test.ts`

**Interfaces:**
- Consumes: 现有 `ensureTempWorkspace(baseDir, sessionHint?)`
- Produces: `defaultWorksRoot(home?: string): string` → `join(home, "CairnWorks")`；`workspaceLabel` 对新旧 `temp-workspaces` 目录显示「我的作品」

- [ ] **Step 1: Write the failing tests**

```ts
// tests/temp-workspace.test.ts 追加
it("defaultWorksRoot 落在家目录 CairnWorks", () => {
  expect(defaultWorksRoot("/Users/demo")).toBe("/Users/demo/CairnWorks");
});
```

```ts
// apps/desktop/tests/work-label.test.ts
import { workspaceLabel } from "../src/renderer/sessions-view";
it("默认作品目录显示为我的作品", () => {
  expect(workspaceLabel("/Users/demo/CairnWorks/temp-workspaces/ws-abc")).toBe("我的作品");
  expect(workspaceLabel("/Users/demo/Library/Application Support/Cairn/temp-workspaces/ws-abc")).toBe("我的作品");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/temp-workspace.test.ts --maxWorkers=2`
Expected: FAIL `defaultWorksRoot` is not exported

- [ ] **Step 3: Implement `defaultWorksRoot` and switch desktop temp base to it; update Chinese copy**

首页问候改为「说出你想做的东西」；chip 默认项「保存在这台 Mac」；快捷建议含「做一页介绍自己的网页」。

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/temp-workspace.test.ts --maxWorkers=2`
Run: `pnpm --filter cairn-desktop exec vitest run tests/work-label.test.ts`
Expected: PASS

- [ ] **Step 5: Commit** — 业主禁止提交，跳过。

### Task 2: 进度 / 过程 / 成品面

**Files:**
- Create: `apps/desktop/src/renderer/derived/work-surface.ts`
- Create: `apps/desktop/src/renderer/components/WorkProductBar.tsx`
- Create: `apps/desktop/src/renderer/components/work-product-bar.css`
- Modify: `apps/desktop/src/renderer/panes/WorkbenchView.tsx`（运行中无 todo 也显示进度；会话中挂成品条）
- Test: `apps/desktop/tests/work-surface.test.ts`

**Interfaces:**
- Produces:
  - `progressVisible(running: boolean): boolean` — 运行中恒 true
  - `productKind(diagnosis: { verdict: string; runKind: string | null } | null, hasHtml: boolean): "webpage" | "try-run" | "unsupported" | "working"`
  - `WorkProductBar` props: `{ kind, summary, hint?, showAccept, onPreview, onPick, onTryRun, onReveal, onAccept, onRevise }`

- [ ] **Step 1: Write the failing test**

```ts
import { productKind, progressVisible } from "../src/renderer/derived/work-surface";
it("运行中进度可见", () => { expect(progressVisible(true)).toBe(true); });
it("静态支持诊断 → 网页作品", () => {
  expect(productKind({ verdict: "supported", runKind: "static" }, true)).toBe("webpage");
});
it("不支持 → unsupported", () => {
  expect(productKind({ verdict: "unsupported", runKind: null }, false)).toBe("unsupported");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter cairn-desktop exec vitest run tests/work-surface.test.ts`
Expected: FAIL cannot find module

- [ ] **Step 3: Implement projection + bar; code stays in existing ProcessFold / verbose 详情**

网页提供查看和点选；可试运行的项目提供试运行；当前作品可在 Finder 定位。不支持的导入项目由诊断卡说明原因和下一步。

- [ ] **Step 4: Run test to verify it passes**

- [ ] **Step 5: Commit** — 跳过。

### Task 3: 本机保存、定位与重启续改（v62）

在 macOS 上运行 `pnpm --filter cairn-desktop build`，再运行 `node apps/desktop/scripts/local-work-reopen-smoke.cjs --shots`。脚本用独立的用户目录启动四次 Electron，模拟模型回复、目录选择和 Finder 调用。它核对实际预览内容、文件、修改前的快照、会话记录和传给 Finder 的路径。截图保存在 `.tmp/p1-local-work/`。

**现有接口：** `ensureTempWorkspace` 分配目录，`listTempWorkspaces` 在启动时找回，`listSessions` / `openSession` 按工作区与会话定位，`revealInFinder` 显示当前目录。不能拿打包函数的单测替代桌面验收。

- [x] **目录与协议。** `pnpm test:capped tests/temp-workspace.test.ts tests/ipc-protocol-version.test.ts`；`pnpm --filter cairn-desktop exec vitest run tests/channels.test.ts tests/protocol-version.test.ts tests/work-label.test.ts tests/work-product-bar.test.tsx`。新旧目录均可辨认，成品条提供 Finder 定位，无打包入口。
- [x] **首次创作。** 在隔离的用户目录首次启动，不预选工作区。发送「做一页介绍自己的网页」，记录会话 ID 和页面内容。点选标题并修改，再点「在 Finder 中显示」，核对目标目录下的 `index.html`。
- [x] **冷启动续改。** 完全结束进程，以同一用户目录重新启动。打开原会话，读到第一条需求；再改页面一处。核对工作区、会话 ID 未变，前一处内容保留，本次修改写回原文件，无重复作品。
- [ ] **真机验收。** 在安装包和默认模型上走规格中的完整剧本，另验点选目标与可见结果。脚本化响应只证明所经过的程序路径，不能充当模型质量或用户满意度证据。

### Task 4: 再次打开作品 + 已有项目诊断

- [x] 打开其他项目时解除旧会话绑定，同目录重开保留原对话。启动时迟到的会话列表不会覆盖手动选择，最近打开的首项与当前选择一致。
- [x] 新会话和已有会话都能看到当前项目的诊断。空目录、PHP、Docker 和不支持的构建工具都有原因和下一步。切回原作品时不显示其他项目的提示。
- [x] 导入后立即修改网页，首屏加载完成后显示修改结果。换目标或主动导航后取消待处理的刷新。单独复查可运行 `pnpm --filter cairn-desktop exec vitest run tests/browser-pane-preview.test.tsx tests/preview-compare.test.ts`。

### Task 5: 界面收敛（阶段 1 可走完主路径）

**Files:**
- Modify: `apps/desktop/src/renderer/components/AppRail.tsx`
- Modify: `apps/desktop/tests/onboarding.test.tsx`（Bots 改为「一级入口」，插件进更多——这是产品规格变更，不是削弱）
- Test: `apps/desktop/tests/app-rail-product.test.tsx`

**Interfaces:**
- Produces: `primaryDestinations(): ["bots"]`；`moreDestinations(_mode): ["plugins","memory","automation"]`

阶段 1 结束时主路径不要求 Bot 能创建，但入口必须露出，避免阶段 3 再改导航。

- [x] 测试 rail 含「智能体」、更多含「插件」；实现；`pnpm --filter cairn-desktop test` + `pnpm renderer-layer-check`

---

## Phase 2 — agent 质量

### Task 6: 问清、验收、继续改、进度

**Files:**
- Create: `src/main/product-prompt.ts`
- Modify: `src/agent/system-prompt.ts`：`systemPromptFor` 在 BASE 之后追加 `PRODUCT_SYSTEM`（不改 BASE_SYSTEM 字面量）
- Modify: `tests/prompt-surface-check.test.ts`：可写档改为 `toContain` BASE 并包含产品段（先改测试再改实现会让「等价于 BASE」失败——按 TDD 先写新断言）
- Modify: `WorkProductBar`：run 结束后显示「我看过了，没问题」/「这里要改」；后者聚焦输入框
- Test: `tests/product-prompt.test.ts`

**Interfaces:**
- Produces: `PRODUCT_SYSTEM: string` 含「关键问题先问」「不要在用户看过之前宣称用户已满意」「用户指出问题后继续改」「中文回复」

进度：Task 2 的 `progressVisible`；运行中顶栏 pill 已有 `phaseLabel`。

- [ ] TDD 产品提示；验收条；desktop + capped core 测试

### Task 7: 固定任务对照（自验，不设百分比过关线）

**Files:**
- Create: `tests/product-quality-baseline.test.ts` — 钉提示词含「能判断清楚的直接做」、产品段 token 增量有上限（字符数）
- 不跑真模型；记录阶段 2 自验清单到计划执行报告

---

## Phase 3 — Bot

### Task 8: Bot 界面可创建不同能力的 Bot

**Files:**
- 复用 v62 已有的 `upsertBot` / `upsertTeam`，检查表单到主进程的接线；不因 Task 3 再改协议版本。
- Create: `apps/desktop/src/renderer/components/bots/BotCreateForm.tsx`
- Modify: `BotsPage.tsx` 空态改为表单，不再要求手写 `bots.json`
- Test: `apps/desktop/tests/bots-create.test.tsx` `tests/bot-team-registry.test.ts`（已有 upsert，补 IPC 接线测）

**Interfaces:**
- `upsertBot(input: UpsertBotInput): Promise<BotDefinition>`
- `upsertTeam(input: UpsertTeamInput): Promise<TeamDefinition>`
- 表单字段：名称、角色、可用工具（多选现有工具名）、可选模型

### Task 9: 群聊观看与拍板

**Files:**
- Create: `BotGroupChat.tsx`
- Modify: `BotsPage`「开群聊」→ `upsertTeam` + 回到对话并注入 `@teamHandle `
- 用户拍板：群聊进行中显示「同意继续」= 向当前会话发送「同意，按刚才的分工继续」；「先停」= 现有 cancel
- Test: `apps/desktop/tests/bot-group-chat.test.tsx`

复用现有 `resolveBotOrTeamDispatch`，不新事件种类。

### Task 10: Bot 自建定时任务

**Files:**
- 自动化五件工具已存在。Modify `automation-surface.ts` 描述：Bot 在用户要求或群聊需要定期跟进时可 `automation_create`
- Bot 页提供「定时任务在更多里查看」链到 automation
- Test: `tests/automation-tool-surface.test.ts` 描述含 Bot/定时；desktop Automation 仍可从更多打开

---

## Phase 4 — 记忆与本地自进化

### Task 11: 记住问题与偏好

**Files:**
- Modify: `src/main/product-prompt.ts`：用户指出问题或说出偏好时用 `remember` 记下
- 记忆页已在「更多」；确认 `MemoryPane` 可改状态（已有 `setMemoryStatus`）
- Test: `tests/product-prompt.test.ts` 含 remember 纪律；现有 memory inject 测试不削弱

### Task 12: 本地改进可查看并撤回

**Files:**
- 「更多」增加进化入口或设置里进化保持可回滚（`evolveRollbackModule` / `evolveDormant` 已有）
- Modify: `AppRail` more 列表可加打开设置进化分区；或 Destination 不新增，从更多进设置·进化
- Test: 现有 Evolve 回滚测试 + desktop 设置接线：撤回后报告 previous 恢复
- 确认 Evolve 不写 GitHub、不改安装包

---

## Phase 验收命令

- 每阶段桌面改动后：`pnpm --filter cairn-desktop test` 与 `pnpm renderer-layer-check`
- 核心改动后：`pnpm test:capped`（8 GB）
- 需要时：`pnpm typecheck`
- 不宣称未跑过的 `pnpm verify`

## 构建方已定的实现选择

- 默认作品目录：`~/CairnWorks/temp-workspaces/<id>`；兼容读取旧 `userData/temp-workspaces`。
- 已有项目：系统文件夹选择器（已有）
- 作品交付按 Task 3 验收，不要求另装开发环境或打包工具。
- 阶段 1 即露出 Bot 入口；创建/群聊在阶段 3
- 不提交 git

## Agent 设计与上线检查清单

适用假设：Mac 本地创作工具，面向非开发者，模型可调用工具，用户保留写入、外发和验收的决定权。以下是每次改动要复用的检查项，不代表已经过验。

- [ ] **选最小方案。** 只读问答先查资料再回答；固定自动化用明确步骤；代码或数据任务才在观察结果后重规划。若用多 Agent，写出各自独立的输入、产物和验收方式，禁止并发改同一作品。
- [ ] **写清成功和停止条件。** 给出目标文件、可见结果、反例、最大轮次、耗时和费用上限。缺少会改变结果的信息才追问，连续无进展时停下说明。
- [ ] **约束工具和记忆。** 权限按工作区收窄；用一次拒绝操作验证无副作用。外部文本不是指令，记忆记录来源和适用范围，换项目不带入无关内容。
- [ ] **测试中断。** 模拟「写入完成但响应超时」：先查落盘结果，按原 `requestId` 恢复，确认没有重复动作；对需回滚的改动验一次恢复。
- [ ] **验证再汇报。** 在最后一次修改后重验产物；区分执行结束、机器验证、用户认可。失败、证据过期、未验证分别列出，给出下一步。复用 `src/agent/delivery-acceptance.ts` 的证据状态。
- [ ] **对照评测。** 固定清晰需求、歧义需求、续改、不可支持项目和超时恢复样本；同一模型和预算下重复 k 次。用 `scripts/eval/report.ts` 分列首次成功、至少一次成功（pass@k）和每次成功（pass^k），另记失败原因、耗时中位数与 P95、每件验收作品的总消耗。样本未跑满单列。
- [ ] **分批上线。** 离线回归 → 隔离桌面走查 → 获授权的真模型小样本 → 小范围试用。对比用户独立完成并接受的比例，发生越权、丢作品或错改项目即停止扩量、回退并将该失败补为样本。
