# Cairn 产品化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 Cairn 收成给不太懂代码的人用的 Mac 创作台：不选文件夹也能做出网页、看见进度和成品、点选修改、再次打开、导出 DMG 与源码压缩包；随后补 agent 质量、Bot 界面/群聊/自建定时任务、记忆与可撤回的本地自进化。

**Architecture:** 复用现有临时工作区、预览/点选/对比、项目诊断、文件夹导出、Bot/Team 注册与 `@` 派发、自动化工具、记忆注入、Evolve 回滚。缺的是产品主路径把它们收成普通人能走完的流程。新能力以纯函数服务（`src/main/`，Electron-free）+ 桌面 IPC + 中文渲染层落地；不新增事件种类。

**Tech Stack:** TypeScript、Electron 桌面壳、React 渲染层、vitest、macOS `ditto`/`hdiutil`（作品 DMG）。

**Spec:** `docs/superpowers/specs/2026-12-23-cairn-productization-design.md`

## Global Constraints

- 主用户：不太懂代码的人；平台：Mac Apple Silicon。
- 安装允许按说明多点几步；首次使用填 API Key 后即可用。
- 用户不必先选项目文件夹；作品默认保存在这台 Mac 上，之后能打开继续改。
- 关键问题先问清；已经能判断清楚的，直接做。
- 工作中看进度、agent 做了什么、以及成品；代码默认不摊开。
- 网页作为作品展示；点选后可用「大一点」「换成蓝色」改那一块。
- 做完/做对：用户看过成品并觉得没问题。用户指出问题后 agent 接着改。
- 导出：源码压缩包给会写代码的人；DMG 给普通人，对方不必装 Cairn 或 Node/pnpm。做不成可用 DMG 时只给压缩包并说明原因。
- 源码压缩包排除 `node_modules`、构建缓存、`.agent` 会话与密钥（沿用 `EXPORT_EXCLUDED`）。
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
3. Vite/React 作品导出 DMG：必须拒绝 DMG、只给源码压缩包，并写明对方需要开发环境。→ Task 3
4. 作品 DMG 在未装 Cairn、未装 Node 的 Mac 上：静态页必须能靠「打开作品」启动器打开。→ Task 3
5. 用户在一轮 `done` 之后指出问题：不得把「模型说完成」当成用户已验收；输入框仍可继续改。→ Task 6

## File Structure

| Path | Responsibility |
|---|---|
| `src/main/work-export.ts` | 判定能否做 DMG、打 zip、组装静态作品启动器与 DMG |
| `src/main/product-prompt.ts` | 产品主路径附加系统提示（问清、先看成品、中文、点选修改） |
| `apps/desktop/src/renderer/derived/work-surface.ts` | 纯投影：进度条、成品面、无画面说明、验收条是否出现 |
| `apps/desktop/src/renderer/components/WorkProductBar.tsx` | 成品条：预览/试运行/导出/「我看过了」 |
| `apps/desktop/src/renderer/components/ExportMenu.tsx` | 导出 DMG / 源码压缩包 |
| `apps/desktop/src/renderer/components/bots/BotCreateForm.tsx` | 创建能力与工具不同的 Bot / 团队 |
| `apps/desktop/src/renderer/components/bots/BotGroupChat.tsx` | 群聊观看与拍板 |
| Modify `src/main/temp-workspace.ts` | 默认作品落到 `~/CairnWorks/<id>`，仍写 temporary marker |
| Modify `src/main/ipc-protocol.ts` + desktop channels/main | v61：`projectExportZip` `projectExportDmg` `upsertBot` `upsertTeam` |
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
- Produces: `defaultWorksRoot(home?: string): string` → `join(home, "CairnWorks")`；`workspaceLabel` 对 `.../CairnWorks/<id>` 与旧 `temp-workspaces` 显示「我的作品」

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
  expect(workspaceLabel("/Users/demo/CairnWorks/ws-abc")).toBe("我的作品");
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
  - `WorkProductBar` props: `{ kind, running, summary, onPreview, onPick, onExport, onAccept, onRevise }`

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

成品条文案：网页「查看作品」「点选修改」；无画面「试运行」「导出」；不支持显示诊断 summary + hint。

- [ ] **Step 4: Run test to verify it passes**

- [ ] **Step 5: Commit** — 跳过。

### Task 3: 导出源码压缩包与作品 DMG

**Files:**
- Create: `src/main/work-export.ts`
- Modify: `src/main/ipc-protocol.ts`（v61 + 两通道）
- Modify: `apps/desktop/src/main/channels.ts` `index.ts`
- Modify: `apps/desktop/src/renderer/state/chrome.ts` + `WorkProductBar` / `ExportMenu`
- Test: `tests/work-export.test.ts`
- Test: `tests/ipc-protocol-version.test.ts` `apps/desktop/tests/channels.test.ts` `apps/desktop/tests/protocol-version.test.ts`

**Interfaces:**
- Produces:
  - `classifyWorkExport(projectDir: string): { zip: true; dmg: boolean; reason: string | null }`
  - `exportWorkZip(projectDir: string, destZipPath: string): { ok: true; dest: string } | { ok: false; message: string }`
  - `exportWorkDmg(projectDir: string, destDmgPath: string): { ok: true; dest: string } | { ok: false; message: string; zipOnly: true }`
  - IPC: `projectExportZip(projectPath)` `projectExportDmg(projectPath)` 取消 `{ cancelled: true }`

DMG 仅当 `diagnoseProjectDirectory` 为 `supported` + `static` 且存在 `index.html`。包装：`打开作品.app`（shell 启动器 `open` 同目录 `作品/index.html`）+ `打开说明.txt`（多点几步说明）。用 `hdiutil create`。失败则返回 zipOnly 原因。

- [ ] **Step 1: Write the failing test**

```ts
it("静态页可 DMG", () => { /* 写 index.html fixture，classify.dmg === true */ });
it("vite 项目只能 zip", () => { /* package.json 含 vite，classify.dmg === false 且 reason 含开发环境 */ });
it("zip 不含 node_modules 与 .agent", () => { /* exportWorkZip 后 unzip -l 断言 */ });
```

- [ ] **Step 2: Run to verify fail**

Run: `pnpm exec vitest run --config tests/vitest.config.ts tests/work-export.test.ts --maxWorkers=2`

- [ ] **Step 3: Implement work-export + IPC bump 60→61 + 通道数 175→177 + UI 导出菜单**

保留现有 `projectExport` 文件夹拷贝，产品主路径改走 zip/dmg。

- [ ] **Step 4: Run core + desktop 相关测试**

- [ ] **Step 5: Commit** — 跳过。

### Task 4: 再次打开作品 + 已有项目诊断

**Files:**
- Modify: `apps/desktop/src/renderer/state/chrome.ts`（打开已有文件夹后把诊断留在会话面，不只空屏）
- Modify: `WorkbenchView.tsx` 在非空会话也渲染 `ImportDiagnosisCard`
- Modify: `workspaceLabel` / 侧栏：默认作品会话可点开继续
- Test: `apps/desktop/tests/work-surface.test.ts` 增补 reopen/unsupported 投影
- Test: 现有 `preview-compare.test.ts` 诊断接线不削弱

**Interfaces:**
- Consumes: `projectDiagnose` `listSessions` `openSession`
- Produces: 打开文件夹后 `importDiagnosis` 在会话进行中仍可见，直到用户关掉

- [ ] **Step 1–4:** 测试「unsupported 诊断在 activeId 非空时仍投影」；实现；跑 desktop 测试。

- [ ] **Step 5: Commit** — 跳过。

### Task 5: 界面收敛（阶段 1 可走完主路径）

**Files:**
- Modify: `apps/desktop/src/renderer/components/AppRail.tsx`
- Modify: `apps/desktop/tests/onboarding.test.tsx`（Bots 改为「一级入口」，插件进更多——这是产品规格变更，不是削弱）
- Test: `apps/desktop/tests/app-rail-product.test.tsx`

**Interfaces:**
- Produces: `primaryDestinations(): ["bots"]`；`moreDestinations(_mode): ["plugins","memory","automation"]`

阶段 1 结束时主路径不要求 Bot 能创建，但入口必须露出，避免阶段 3 再改导航。

- [ ] 测试 rail 含「智能体」、更多含「插件」；实现；`pnpm --filter cairn-desktop test` + `pnpm renderer-layer-check`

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
- Modify: IPC v61 已在 Task 3；本任务再加 `upsertBot` `upsertTeam`（若 Task 3 只加了导出，则本任务 bump 到 v62，通道 +2）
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

- 默认作品根：`~/CairnWorks/<id>`（Finder 找得到）；兼容读取旧 `userData/temp-workspaces`
- 已有项目：系统文件夹选择器（已有）
- 网页 DMG：静态启动器 `.app` + 说明；Vite 只 zip
- 阶段 1 即露出 Bot 入口；创建/群聊在阶段 3
- 不提交 git
