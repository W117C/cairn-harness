# B2 团队与 IM 关键接线 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让成员档案配置真正进入执行、群波次真实写回最终回复，并让 IM 使用正确会话根、按连接串行、只回本轮新回复且失败可见。

**Architecture:** 成员执行先经一个 fail-closed 的准备函数，再由桌面运行时服务接入 roster、已注册 workspace 与现有密钥串行闸；群波次通过同一成员起跑服务执行，并在每位成员收束后写回一条带 `agent_id` 的既有 `assistant_message`。IM 核心宿主拥有按连接尾链与 pending 计数，桌面路由拥有会话根、workspace 归属和 run-start 回复边界。

**Tech Stack:** TypeScript、Node.js、Vitest、Electron 主进程、JSONL 事件日志；不新增事件类型、存储面或依赖。

**Spec:** `docs/superpowers/specs/2026-11-24-next-batch-closure-design.md`（§2.1–2.3、§3 B2、§5、§7）。

## Global Constraints

- 在既有隔离工作树 `/Users/ze/Downloads/Cairn/cairn/.worktrees/b1-red-tests-20261124`、分支 `b1/red-tests-20261124` 实施；BASE/HEAD 为 `d42514e366d94a3c41616647bf223915c5c3e7f5`，B1 的未提交测试改动必须保留。
- 用户尚未授权 git commit、merge、push 或 PR；本计划所有任务不得提交。
- 不修改冻结判卷或 fixtures，不弱化断言，不降低验证要求；B1 已有测试只能补强或迁移到真实生产契约，不能删除缺陷断言。
- `src/` 保持 Electron-free；桌面装配仍只住 `apps/desktop/src/main/`。
- 不新增事件类型；群写回只使用既有 `assistant_message` 的可选 `agent_id = "member:<id>"`。
- 密钥值只经现有 safeStorage/授权注入通道；连接记录与测试报告不得记录密钥值。
- 成员 `tier/model/thinking/workdir` 是执行事实源，全局 `settings.mode` 只作权限上限；非法配置或越界工作目录必须在建会话前拒绝。
- `KernelHost.run` 的显式 `workspace` 必须在已注册 workspace 集合内；成员 `workdir` 成为执行 workspace 时也必须满足这一既有不变量，不能靠绕过登记闸来“支持”。
- IM 同一连接按入站顺序串行；不同连接不新增全局串行。pending 是尚未开始路由的条数，不是正在运行的条数。
- IM 回信只取 run 开始边界之后的新 assistant；没有新回复时返回空回复，不重发历史。
- 测试数据只使用临时目录；不得触碰真实用户数据或真实 workspace。
- `outputs/` 不放 TypeScript 源码副本。
- 全量 core 使用 `pnpm test:capped`（`maxWorkers=2`）；任何 core 数量都必须同时注明并发级别。
- 每个新生产函数先有失败测试；每个任务运行定向测试并记录真实退出码。

## File Structure

- `apps/desktop/src/main/team-dispatch.ts`：成员起跑请求类型、权限收紧、模型/思考校验、workdir 真实路径包含校验。
- `apps/desktop/src/main/team-member-run.ts`（新增）：roster 成员 → 已注册执行 workspace → 对应会话根 → 密钥串行起跑的生产服务。
- `apps/desktop/src/main/team-wave.ts`：波次状态机；成功起跑后写回最终回复，写回失败立即停。
- `apps/desktop/src/main/team-wave-runtime.ts`（新增）：群共享流、成员起跑服务、最终 assistant 读取与群写回的生产装配。
- `apps/desktop/src/main/index.ts`：`teamMemberStart` 与 `teamGroupNext` 改接上述生产服务；IM 注入真实默认根与 workspace 登记校验。
- `apps/desktop/src/main/im-host.ts`：默认会话根、可单测的生产路由、run-start 回复边界、连接 workspace 归属。
- `src/im/host.ts`：按连接入站尾链、`pendingInbound`、路由失败状态。
- `src/main/ipc-protocol.ts`：`imList` 暴露 pending 总数，IPC 协议 81→82。
- `apps/desktop/src/renderer/components/settings/ChannelsSection.tsx` 与 `strings-settings.ts`：设置面显示待处理入站条数，不做视觉改版。
- `src/events/types.ts`：`AssistantMessageEvent` 增加可选 `agent_id`，不改变既有事件字节。
- `apps/desktop/tests/team-dispatch.test.ts`：保留并补强 B1 成员红测。
- `apps/desktop/tests/team-member-run.test.ts`（新增）：roster-to-run 生产服务见证。
- `apps/desktop/tests/team-wave.test.ts`：迁移旧夹具并保留 B1 写回红测。
- `apps/desktop/tests/team-wave-runtime.test.ts`（新增）：真实 JSONL 群写回与密钥串行闸见证。
- `apps/desktop/tests/im-host.test.ts`：保留 B1 回复边界红测，补生产路由与默认根行为见证。
- `apps/desktop/tests/im-session-root-wiring.test.ts`：保留 B1 接线红测。
- `tests/im/host.test.ts`：保留 B1 同连接串行、pending 与失败可见红测。
- `apps/desktop/tests/channels-settings.test.tsx`：pending 设置面可读见证。
- `apps/desktop/tests/protocol-version.test.ts`、`marketplace-install-wiring.test.ts`、`notification-open-wiring.test.ts`、`plugin-marketplace-wiring.test.ts`、`plan-mode-wiring.test.ts`、`marketplace-wiring.test.ts`、`marketplace-import-wiring.test.ts` 与 `tests/ipc-protocol-version.test.ts`：协议版本钉 81→82。

---

### Task 1: 成员执行契约与 fail-closed 校验

**Files:**
- Modify: `apps/desktop/src/main/team-dispatch.ts:28-43,85-113,127-175`
- Modify: `apps/desktop/tests/team-dispatch.test.ts:110-244`

**Interfaces:**
- Consumes: `isPermissionMode` / `permissionModeRank` from `src/permissions/modes.ts`；`THINKING_EFFORTS` / `ThinkingEffort` from `src/providers/capabilities.ts`；`assertRealContainment` from `src/tools/base.ts`；`workspaceOfSessionsRoot` from `src/main/sessions.ts`。
- Produces:
  - `MemberRunInput`
  - `PreparedMemberRun`
  - `prepareMemberRun(input: MemberRunInput): Promise<PreparedMemberRun>`
  - 扩展后的 `StartRun`，请求含 `model?: string`、`thinking?: ThinkingEffort`。

- [ ] **Step 1: 把 B1 有效 workdir 用例改成真实临时目录，并补软链越界用例**

将 `team-dispatch.test.ts` 的“成员 run 配置透传”用例改为创建真实 `<tmp>/ws/packages/core`，`sessionsRoot` 使用 `<tmp>/ws/.agent/sessions`；不得保留依赖不存在的 `/ws` 的真实路径校验。新增用例：在 `<tmp>/ws` 内创建指向 `<tmp>/outside` 的软链，`workdir` 指向该软链，期望 `ok:false`、错误含 `workspace`，且 `createSession`/`run` 都未调用。

- [ ] **Step 2: 运行成员定向测试，确认当前实现按预期失败**

Run: `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-dispatch.test.ts`

Expected: B1 的配置透传、auto→default、非法 thinking、越界 workdir 失败；read-only→auto 反向控制仍通过；新增软链用例失败。失败原因必须是功能缺失，不能是测试路径不存在或语法错误。

- [ ] **Step 3: 实现成员请求类型与准备函数**

在 `team-dispatch.ts` 加入/node 复用下列契约，并让 `startToMember` 与 `startMemberWithSecrets` 的输入都使用 `MemberRunInput`：

```ts
import { isAbsolute } from "node:path";
import { isPermissionMode, permissionModeRank, type PermissionMode } from "../../../../src/permissions/modes";
import { THINKING_EFFORTS, type ThinkingEffort } from "../../../../src/providers/capabilities";
import { assertRealContainment } from "../../../../src/tools/base";
import { workspaceOfSessionsRoot } from "../../../../src/main/sessions";

export interface MemberRunInput {
  sessionsRoot: string;
  memberId: string;
  task: string;
  mode: PermissionMode;
  maxMode?: PermissionMode;
  model?: string;
  thinking?: string;
  workdir?: string;
  workspace?: string;
}

export type PreparedMemberRun =
  | { ok: true; mode: PermissionMode; workspace?: string; model?: string; thinking?: ThinkingEffort }
  | { ok: false; error: string };

export async function prepareMemberRun(input: MemberRunInput): Promise<PreparedMemberRun> {
  if (!isPermissionMode(input.mode)) return { ok: false, error: "成员权限档位非法" };
  if (input.maxMode !== undefined && !isPermissionMode(input.maxMode)) {
    return { ok: false, error: "全局权限上限非法" };
  }
  if (input.model !== undefined && input.model.trim() === "") {
    return { ok: false, error: "成员 model 不能为空" };
  }
  if (input.thinking !== undefined && !(THINKING_EFFORTS as readonly string[]).includes(input.thinking)) {
    return { ok: false, error: `成员 thinking 非法: ${input.thinking}` };
  }
  const mode = input.maxMode !== undefined && permissionModeRank(input.mode) > permissionModeRank(input.maxMode)
    ? input.maxMode
    : input.mode;
  let workspace = input.workspace;
  if (input.workdir !== undefined) {
    if (!isAbsolute(input.workdir)) return { ok: false, error: "成员工作目录必须是绝对路径" };
    const boundary = input.workspace ?? workspaceOfSessionsRoot(input.sessionsRoot);
    if (boundary === null || boundary === undefined) {
      return { ok: false, error: "成员工作目录缺少可校验的 workspace 边界" };
    }
    try {
      workspace = await assertRealContainment(boundary, input.workdir, "成员工作目录");
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  return {
    ok: true,
    mode,
    ...(workspace === undefined ? {} : { workspace }),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.thinking === undefined ? {} : { thinking: input.thinking as ThinkingEffort }),
  };
}
```

`StartRun` 改为：

```ts
export type StartRun = (req: {
  message: string;
  mode: PermissionMode;
  sessionId: string;
  workspace?: string;
  model?: string;
  thinking?: ThinkingEffort;
}) => Promise<{ ok?: boolean; error?: string }>;
```

- [ ] **Step 4: 在建会话前调用准备函数，并透传执行字段**

`startToMember` 在 task/memberId 基础校验后、`createSession` 前调用 `prepareMemberRun(input)`；`ok:false` 直接返回。`deps.run` 请求使用准备后的 `mode/workspace/model/thinking`，缺省字段不写入请求对象。`startMemberWithSecrets` 的 `run` 类型同步使用 `StartRun`，锁与密钥注入逻辑不变。

- [ ] **Step 5: 运行成员定向测试并核对反向权限控制**

Run: `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-dispatch.test.ts`

Expected: 全部通过，0 skipped；`read-only + maxMode:auto` 仍只调用一次 run 且 mode 为 `read-only`；非法 thinking/软链越界均未建会话、未 run。

---

### Task 2: roster-to-run 生产服务与桌面成员入口接线

**Files:**
- Create: `apps/desktop/src/main/team-member-run.ts`
- Create: `apps/desktop/tests/team-member-run.test.ts`
- Modify: `apps/desktop/src/main/index.ts:18-20,907-924`

**Interfaces:**
- Consumes: Task 1 的 `MemberRunInput` / `prepareMemberRun` / `StartDepsWithSecrets` / `startMemberWithSecrets`；`MemberProfile` from `src/agent/team/members.ts`。
- Produces: `startRosterMember(input, deps): Promise<RosterMemberRunResult>`，其中 `sessionsRootFor(workspace)` 与 `hasWorkspace(workspace)` 由桌面主进程注入；成功结果必须带本次实际使用的 `sessionsRoot`。

- [ ] **Step 1: 先写生产服务失败测试**

新增 `team-member-run.test.ts`，使用真实临时 workspace 与真实 `createSession`/JSONL append，假 run 记录请求。覆盖三条行为：

1. 成员 `tier/model/thinking/workdir` 进入真实 run 请求；全局更宽时按成员档位执行。
2. `workdir` 指向显式 workspace 内一个已登记的子 workspace 时，会话建在该执行 workspace 的 `.agent/sessions`，run 的 workspace 与它一致。
3. `workdir` 未登记时，`createSession` 与 run 均未调用，错误含“未注册”。

测试密钥授权使用空授权 `{ grants: [], rejected: [], requests: [] }`，不碰真实环境。

- [ ] **Step 2: 运行测试确认服务不存在**

Run: `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-member-run.test.ts`

Expected: FAIL，原因是 `team-member-run.ts` 尚不存在。

- [ ] **Step 3: 实现 roster 成员起跑服务**

新增文件：

```ts
import type { MemberProfile } from "../../../../src/agent/team/members";
import type { PermissionMode } from "../../../../src/permissions/modes";
import {
  prepareMemberRun,
  startMemberWithSecrets,
  type StartDepsWithSecrets,
  type StartWithSecretsResult,
} from "./team-dispatch";

export interface RosterMemberRunInput {
  sessionsRootFor: (workspace: string) => Promise<string | undefined>;
  member: MemberProfile;
  task: string;
  maxMode: PermissionMode;
  workspace: string;
}

export type RosterMemberRunDeps = StartDepsWithSecrets & {
  hasWorkspace: (workspace: string) => boolean;
};

export type RosterMemberRunResult = StartWithSecretsResult & { sessionsRoot?: string };

export async function startRosterMember(
  input: RosterMemberRunInput,
  deps: RosterMemberRunDeps,
): Promise<RosterMemberRunResult> {
  const prepared = await prepareMemberRun({
    sessionsRoot: "",
    memberId: input.member.id,
    task: input.task,
    mode: input.member.tier,
    maxMode: input.maxMode,
    workspace: input.workspace,
    ...(input.member.model === undefined ? {} : { model: input.member.model }),
    ...(input.member.thinking === undefined ? {} : { thinking: input.member.thinking }),
    ...(input.member.workdir == null ? {} : { workdir: input.member.workdir }),
  });
  if (!prepared.ok) return prepared;
  const executionWorkspace = prepared.workspace ?? input.workspace;
  if (!deps.hasWorkspace(executionWorkspace)) {
    return { ok: false, error: `成员工作区未注册: ${executionWorkspace}` };
  }
  const sessionsRoot = await input.sessionsRootFor(executionWorkspace);
  if (sessionsRoot === undefined) return { ok: false, error: "没有可用的会话根" };
  const result = await startMemberWithSecrets({
    sessionsRoot,
    memberId: input.member.id,
    task: input.task,
    mode: prepared.mode,
    ...(prepared.workspace === undefined ? {} : { workspace: prepared.workspace }),
    ...(prepared.model === undefined ? {} : { model: prepared.model }),
    ...(prepared.thinking === undefined ? {} : { thinking: prepared.thinking }),
  }, deps);
  return result.ok === true ? { ...result, sessionsRoot } : result;
}
```

注意：`prepareMemberRun` 的 `sessionsRoot: ""` 只在有显式 `workspace` 边界时用于 workdir 校验；本服务的调用方必须提供 `workspace`。

- [ ] **Step 4: 运行生产服务测试**

Run: `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-member-run.test.ts`

Expected: 全部通过，0 skipped。

- [ ] **Step 5: 将 `teamMemberStart` 改接生产服务**

`index.ts` 导入 `startRosterMember`。handler 先取 `baseWorkspace = typeof workspace === "string" && workspace !== "" ? workspace : (getLastWorkspace() ?? process.cwd())`，读取 roster 后用 `find` 取得真实 `member`，再调用：

```ts
return await startRosterMember(
  {
    sessionsRootFor: explicitSessionsRoot,
    member,
    task: typeof task === "string" ? task : "",
    maxMode: settings.mode,
    workspace: baseWorkspace,
  },
  {
    ...defaultStartDeps(async (req) => await (wired.run as (x: unknown) => Promise<{ ok?: boolean; error?: string }>)(req)),
    grants,
    hasWorkspace: host.hasWorkspace,
  },
);
```

不再由 handler 只传 `settings.mode`，也不再提前在可能不是成员执行 workspace 的根上建会话。

- [ ] **Step 6: 补生产接线见证并回归**

在 `team-member-run.test.ts` 增加一条源码接线断言：读取 `index.ts`，截取 `teamMemberStart:` 到 `teamGroupCreate:`，断言含 `startRosterMember(`、`member,`、`maxMode: settings.mode`、`hasWorkspace: host.hasWorkspace`，且不含 `mode: settings.mode`。这条断言与 Task 2 的真实服务行为测试配对，防止 helper 单独变绿而生产入口仍绕开。

Run: `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-dispatch.test.ts tests/team-member-run.test.ts`

Expected: 全部通过，0 skipped。

---

### Task 3: 群波次写回、真实共享流与密钥串行闸

**Files:**
- Modify: `apps/desktop/src/main/team-wave.ts:11-40`
- Create: `apps/desktop/src/main/team-wave-runtime.ts`
- Modify: `apps/desktop/tests/team-wave.test.ts:10-97`
- Create: `apps/desktop/tests/team-wave-runtime.test.ts`
- Modify: `apps/desktop/src/main/index.ts:20-25,931-963`
- Modify: `src/events/types.ts:64`

**Interfaces:**
- Consumes: Task 2 的 `startRosterMember`；`projectGroupStream`、`composeRoundTask`、`createEventLog`、`readSessionEvents`、`createRunLock`。
- Produces:
  - `WaveStartResult = { ok: boolean; sessionId?: string; error?: string; reply?: string }`
  - `WaveInput.writeBack(memberId, reply): Promise<void>`
  - `runTeamGroupWave(input, deps): Promise<WaveResult>`

- [ ] **Step 1: 迁移旧 wave 夹具，使红测只由生产缺陷失败**

修改 `team-wave.test.ts`：

- 第一条用例的 `start` 返回 `reply: "${member} 的结论"`，不再在 `start` 内 push；新增 `writeBack` 将 reply 以 `agent_id: "member:<id>"` push 到 `events`。
- 第二条失败即停用例给成功成员返回 reply，并传 `writeBack: async () => undefined`。
- 第三条空波次补 `writeBack: async () => undefined`。
- 两条 B1 新写回用例去掉 `as unknown as WaveInput`，直接使用正式类型。

- [ ] **Step 2: 运行 wave 红测**

Run: `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-wave.test.ts`

Expected: 旧三条迁移后通过；B1“生产波次写回”和“写回失败即停”失败，原因是 `WaveInput` 尚无 `reply/writeBack` 生产契约。

- [ ] **Step 3: 实现 wave 写回状态机**

将 `team-wave.ts` 的 start 返回类型扩展为 `WaveStartResult`，`WaveInput` 增加必填 `writeBack`。每位成员成功起跑后先记录 `ran`，再检查非空 reply 并 await `writeBack`；任何写回异常或空回复都返回 `{ok:false, ran, failed:{memberId,error}}`，后面的成员不执行。下一位的 `read/composeRoundTask` 自然看到已写回事件。

```ts
export interface WaveStartResult {
  ok: boolean;
  sessionId?: string;
  error?: string;
  reply?: string;
}

// WaveInput.start 返回 WaveStartResult；WaveInput 增加：
// writeBack: (memberId: string, reply: string) => Promise<void>;
```

在 `runWave` 中，`ran.push` 之后加入：

```ts
if (started.reply === undefined || started.reply.trim() === "") {
  return { ok: false, ran, failed: { memberId, error: "成员收束后没有最终回复" } };
}
try {
  await input.writeBack(memberId, started.reply);
} catch (error) {
  return {
    ok: false,
    ran,
    failed: { memberId, error: error instanceof Error ? error.message : String(error) },
  };
}
```

- [ ] **Step 4: 给既有 assistant 事件增加归属字段**

`src/events/types.ts` 改为：

```ts
export interface AssistantMessageEvent { type: "assistant_message"; content: string; agent_id?: string }
```

不新增 `KNOWN_TYPES` 项，不改 replay；旧日志没有该字段时行为不变。

- [ ] **Step 5: 先写群生产运行时失败测试**

新增 `team-wave-runtime.test.ts`，使用真实临时 workspace、真实 `createSession`/JSONL append、真实 `createRunLock` 和假 run。至少覆盖：

1. 两位成员依次跑；假 run 在各自成员会话 append 最终 assistant；群日志恰好出现两条 `member:m1` / `member:m2` assistant；第二位任务书包含第一位结论。
2. 两位波次并发、不同群会话、同一注入锁：第一 run 阻塞时 `lock.pending() === 1`，`maxActive === 1`，授权密钥在 run 内可见、run 结束后从注入目标撤销。
3. 成员 run 成功但无 assistant 时，群不写空回复，波次失败且后一位不跑。

测试授权形状示例：`{ grants: [{ memberId: "m1", secret: "TOKEN", allow: true, at: 1 }], rejected: [], requests: [] }`，`envSource: { TOKEN: "test-only" }`，`envTarget: {}`。

- [ ] **Step 6: 运行测试确认生产运行时缺失**

Run: `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-wave-runtime.test.ts`

Expected: FAIL，原因是 `team-wave-runtime.ts` 尚不存在。

- [ ] **Step 7: 实现群生产运行时**

新增 `team-wave-runtime.ts`，职责仅限“读群流 → 起成员 → 读最终 assistant → 写群流”：

```ts
import type { AgentEvent } from "../../../../src/events";
import { readSessionEvents } from "../../../../src/main/sessions";
import type { MemberProfile } from "../../../../src/agent/team/members";
import type { PermissionMode } from "../../../../src/permissions/modes";
import type { StartDepsWithSecrets } from "./team-dispatch";
import { startRosterMember } from "./team-member-run";
import { runWave, type WaveResult } from "./team-wave";

export interface GroupWaveRuntimeInput {
  sessionsRoot: string;
  sessionId: string;
  workspace: string;
  members: readonly MemberProfile[];
  maxMode: PermissionMode;
  speakers: readonly string[];
  task: string;
}

export type GroupWaveRuntimeDeps = StartDepsWithSecrets & {
  sessionsRootFor: (workspace: string) => Promise<string | undefined>;
  hasWorkspace: (workspace: string) => boolean;
  readMember?: (root: string, id: string) => Promise<AgentEvent[]>;
};

function finalAssistant(events: readonly AgentEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (event.type === "assistant_message" && event.content.trim() !== "") return event.content;
  }
  return null;
}

export async function runTeamGroupWave(
  input: GroupWaveRuntimeInput,
  deps: GroupWaveRuntimeDeps,
): Promise<WaveResult> {
  const readMember = deps.readMember ?? readSessionEvents;
  return await runWave({
    speakers: input.speakers,
    task: input.task,
    read: async () => await readSessionEvents(input.sessionsRoot, input.sessionId),
    start: async (memberId, composed) => {
      const member = input.members.find((m) => m.id === memberId);
      if (member === undefined) return { ok: false, error: `成员不在名单里: ${memberId}` };
      const started = await startRosterMember({
        sessionsRootFor: deps.sessionsRootFor,
        member,
        task: composed,
        maxMode: input.maxMode,
        workspace: input.workspace,
      }, deps);
      if (started.ok !== true || started.sessionId === undefined || started.sessionsRoot === undefined) {
        return { ok: false, ...(started.error === undefined ? {} : { error: started.error ?? "成员会话根缺失" }) };
      }
      const reply = finalAssistant(await readMember(started.sessionsRoot, started.sessionId));
      return {
        ok: true,
        sessionId: started.sessionId,
        ...(reply === null ? {} : { reply }),
      };
    },
    writeBack: async (memberId, reply) => {
      await deps.append(deps.pathOf(input.sessionsRoot, input.sessionId), {
        type: "assistant_message",
        content: reply,
        agent_id: `member:${memberId}`,
      } as AgentEvent);
    },
  });
}
```

生产传入的 `append/pathOf/createSession/run/grants` 与成员单跑同源；测试可注入临时实现，但锁必须使用真实 `createRunLock`。

- [ ] **Step 8: 将 `teamGroupNext` 改接群生产运行时**

`index.ts` 导入 `runTeamGroupWave`，保留现有轮次推进与群任务读取；用 `workspaceOfSessionsRoot(root)` 取得 `groupWorkspace`，为空时明确失败。以 `runTeamGroupWave` 取代 handler 内直接 `startToMember`：

```ts
const wave = await runTeamGroupWave(
  {
    sessionsRoot: root,
    sessionId: id,
    workspace: groupWorkspace,
    members: roster.members,
    maxMode: settings.mode,
    speakers: advanced.speakers ?? [advanced.speaker],
    task,
  },
  {
    ...defaultStartDeps(async (req) => await (wired.run as (x: unknown) => Promise<{ ok?: boolean; error?: string }>)(req)),
    grants: projectSecretGrants(await readTeamRecords(teamLogPath(app.getPath("userData")))),
    sessionsRootFor: explicitSessionsRoot,
    hasWorkspace: host.hasWorkspace,
  },
);
```

不得在群路径保留绕过 `startMemberWithSecrets` 的 `startToMember` 调用。

- [ ] **Step 9: 回归 wave 与生产运行时**

Run: `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-wave.test.ts tests/team-wave-runtime.test.ts tests/team-dispatch.test.ts tests/team-member-run.test.ts`

Expected: 全部通过，0 skipped；群日志每位成员恰一条最终 assistant，第二人真实看见第一人，密钥注入窗口不重叠。

---

### Task 4: IM 默认会话根、连接 workspace 与本轮回复边界

**Files:**
- Modify: `apps/desktop/src/main/im-host.ts:69-88,90-134`
- Modify: `apps/desktop/tests/im-host.test.ts:16-34`
- Modify: `apps/desktop/src/main/index.ts:116-118,451-460,987-1009`

**Interfaces:**
- Consumes: `defaultSessionsRoot(workspace): string`；`lastAssistantText(root, sessionId, afterEventId): Promise<string | null>`；`routeImInbound(conn, msg, deps)`。
- Produces: `DesktopImHostInput.hasWorkspace(workspace): boolean`，生产路由函数 `routeImInbound`。

- [ ] **Step 1: 补默认根行为测试，保留 B1 源码接线断言**

在 `im-host.test.ts` 导入 `defaultSessionsRoot`，新增行为测试：对临时 `<tmp>/workspace`，返回值恰为 `join(workspace, ".agent", "sessions")`；在该根创建会话后，`workspaceOfSessionsRoot(root)` 返回原 workspace。`im-session-root-wiring.test.ts` 原文保留。

- [ ] **Step 2: 运行测试确认默认根与边界缺失**

Run: `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/im-host.test.ts tests/im-session-root-wiring.test.ts`

Expected: B1 两条红测失败；默认根行为测试失败，原因是函数不存在。

- [ ] **Step 3: 实现默认根、生产路由与回复边界**

`im-host.ts` 增加：

```ts
import { join } from "node:path";

export function defaultSessionsRoot(workspace: string): string {
  return join(workspace, ".agent", "sessions");
}
```

将 `lastAssistantText` 改为必填 `afterEventId`，只扫描 `events.slice(afterEventId)`；`afterEventId` 是 run 前 JSONL 的事件条数（1-based 事件号边界）。抽出生产路由：

```ts
export interface DesktopImRouteDeps {
  sessionsRoot: () => Promise<string | undefined>;
  mode: () => Promise<string>;
  run: DesktopImHostInput["run"];
  hasWorkspace: (workspace: string) => boolean;
  save: () => Promise<void>;
}

export async function routeImInbound(
  conn: ImConnection,
  msg: ImInboundMessage,
  deps: DesktopImRouteDeps,
) {
  const root = conn.workspace === undefined
    ? await deps.sessionsRoot()
    : deps.hasWorkspace(conn.workspace) ? defaultSessionsRoot(conn.workspace) : undefined;
  if (root === undefined) return { ok: false, error: "没有可用的会话根" };
  let sessionId = conn.sessionId;
  if (sessionId === "" || !(await sessionExists(root, sessionId))) {
    sessionId = await createSession(root);
    await createEventLog(pathOf(root, sessionId)).append(
      { type: "session_meta_update", patch: { [IM_SESSION_KEY]: conn.id } } as AgentEvent,
    );
    conn.sessionId = sessionId;
    await deps.save();
  }
  const mode = await deps.mode();
  const before = await readSessionEvents(root, sessionId);
  const started = await deps.run({
    message: msg.text,
    mode,
    sessionId,
    ...(conn.workspace === undefined ? {} : { workspace: conn.workspace }),
  });
  if (started.ok === false) return { ok: false, error: started.error ?? "开跑失败" };
  const reply = await lastAssistantText(root, sessionId, before.length);
  return { ok: true, reply: reply ?? "" };
}
```

`createDesktopImHost` 的 `routeInbound` 改为调用 `routeImInbound(conn, msg, { ...input, save: () => host.save() })`。`DesktopImHostInput` 增加 `hasWorkspace`。

- [ ] **Step 4: 补生产路由行为测试**

`im-host.test.ts` 直接调用 `routeImInbound`，使用真实临时 JSONL 与假 run：

1. 会话已有历史 assistant，本次 run 不 append 新 assistant ⇒ `reply === ""`。
2. 本次 run append 新 assistant ⇒ 只返回新文本。
3. `conn.workspace` 指向已登记临时 workspace ⇒ 会话建在该 workspace 的默认根，run 收到同一 workspace。
4. `conn.workspace` 未登记 ⇒ `ok:false`，不建会话、不 run。

- [ ] **Step 5: 改主进程注入并在 IM 写入边界校验 workspace**

`index.ts` 的 `imDeps` 使用 B1 指定的真实默认根，并注入登记闸：

```ts
sessionsRoot: async () => defaultSessionsRoot(workspace),
hasWorkspace: host.hasWorkspace,
```

`imAdd` 在调用 `imHost.add` 前，若 `raw.workspace` 是非空字符串且 `host.hasWorkspace(raw.workspace) === false`，返回 `{ok:false,error:"工作区未注册"}`。不得把任意 renderer 路径直接沉淀为连接 workspace。

- [ ] **Step 6: 回归 IM 桌面路由**

Run: `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/im-host.test.ts tests/im-session-root-wiring.test.ts`

Expected: 全部通过，0 skipped；历史回复不会在本轮无新 assistant 时重发。

---

### Task 5: IM 同连接串行、pending 可见与路由失败状态

**Files:**
- Modify: `src/im/host.ts:52-114,134-164,232-248,449-473,486-497`
- Modify: `tests/im/host.test.ts:334-427`
- Modify: `src/main/ipc-protocol.ts:178,729-731`
- Modify: `apps/desktop/src/renderer/components/settings/ChannelsSection.tsx:54-86,258-273`
- Modify: `apps/desktop/src/renderer/strings-settings.ts:245-280`
- Modify: `apps/desktop/tests/channels-settings.test.tsx:54-114`
- Modify: 本计划 File Structure 列出的八支协议版本测试

**Interfaces:**
- Consumes: 现有 `ImConnectHandlers.onMessage`、`setStatus`、`onMessage`、`window.agent.imList`。
- Produces: `ImHostView.pendingInbound: number`；`AgentApi.imList` 成功响应含 `pendingInbound: number`；`IPC_PROTOCOL_VERSION = 82`；按 `conn.id` 的入站尾链。

- [ ] **Step 1: 补设置面红测并运行 B1 核心 IM 红测**

在 `channels-settings.test.tsx` 给 `ChannelsSection` 增加可选 `initialPendingInbound` 测试缝，新增 SSR 用例：注入 2 时渲染“待处理入站消息：2 条”，注入 0 时不出现该提示。生产 `imList` 读取路径另以整应用面源码断言钉住 `result.pendingInbound`。

Run:

```sh
pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/im/host.test.ts
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/channels-settings.test.tsx
```

Expected: 核心同连接串行/pending、返回失败可见、抛错可见三条失败；设置面 pending 提示失败；其余既有用例通过。

- [ ] **Step 2: 实现按连接入站尾链**

在 `createImHost` 内增加：

```ts
const inboundTails = new Map<string, Promise<void>>();
const inboundPending = new Map<string, number>();

const enqueueInbound = (conn: ImConnection, msg: ImInboundMessage): Promise<void> => {
  const previous = inboundTails.get(conn.id) ?? Promise.resolve();
  inboundPending.set(conn.id, (inboundPending.get(conn.id) ?? 0) + 1);
  const run = previous.catch(() => undefined).then(async () => {
    inboundPending.set(conn.id, Math.max(0, (inboundPending.get(conn.id) ?? 1) - 1));
    await onMessage(conn)(msg);
  });
  const settled = run.catch(() => undefined);
  inboundTails.set(conn.id, settled);
  void settled.then(() => {
    if (inboundTails.get(conn.id) === settled) {
      inboundTails.delete(conn.id);
      inboundPending.delete(conn.id);
    }
  });
  return run;
};
```

`adapter.connect` 的 `onMessage` 回调改为 `(msg) => enqueueInbound(current, msg)`。同连接第二条在第一条开始后才 decrement pending，因此第一条阻塞、第二条已投递时视图显示 1；不同连接使用不同 tail。

- [ ] **Step 3: 将路由失败写入连接状态**

`onMessage` 的 `routeInbound` 段改为：

```ts
try {
  const result = await deps.routeInbound(conn, msg);
  if (result.ok !== true) {
    setStatus(conn.id, { state: "error", error: result.error ?? "路由失败" });
    return;
  }
  if (statuses.get(conn.id)?.state === "error") setStatus(conn.id, { state: "ready" });
  if (typeof result.reply === "string" && result.reply.trim() !== "") {
    sendTo(conn.id, msg.chat.key, result.reply);
  }
} catch (error) {
  setStatus(conn.id, { state: "error", error: error instanceof Error ? error.message : String(error) });
}
```

失败不得静默；捕获后不再向适配器抛出未处理 rejection，尾链仍可继续处理后续入站。

- [ ] **Step 4: 暴露 pending 总数并接入 IPC**

`ImHostView` 增加 `pendingInbound: number`；`view()` 返回值增加：

```ts
pendingInbound: [...inboundPending.values()].reduce((sum, n) => sum + n, 0),
```

`src/main/ipc-protocol.ts` 的 `imList` 成功响应增加 `pendingInbound: number`，注释追记 v82，`IPC_PROTOCOL_VERSION` 从 81 改为 82。同步将 File Structure 列出的八支版本测试的硬编码期望 81→82，并在 `protocol-version.test.ts` 追记 v82 说明、保持其结构断言；这是协议形状变更的版本钉同步，不是弱化判据。历史 `outputs/` 证据不在 B2 手改，留到 B4 重签。

- [ ] **Step 5: 设置面显示 pending，不引入轮询或新子系统**

`ChannelsSection` 的 list 状态增加 `pendingInbound: number`；测试缝初值为 `props.initialPendingInbound ?? 0`，生产 `load` 使用 `result.pendingInbound ?? 0`。在连接清单标题下，仅当计数大于 0 时渲染：

```tsx
{(list?.pendingInbound ?? 0) > 0 && (
  <p className="sp-note" role="status">
    {STR.channels.pendingInbound.replace("{n}", String(list?.pendingInbound ?? 0))}
  </p>
)}
```

`strings-settings.ts` 增加 `pendingInbound: "待处理入站消息：{n} 条"`。面板打开/重载时读取真实计数；不新增定时轮询、不做布局或视觉改版。

- [ ] **Step 6: 回归核心 IM、设置面与协议版本**

Run:

```sh
pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/im/host.test.ts tests/ipc-protocol-version.test.ts
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 \
  tests/channels-settings.test.tsx tests/protocol-version.test.ts \
  tests/marketplace-install-wiring.test.ts tests/notification-open-wiring.test.ts \
  tests/plugin-marketplace-wiring.test.ts tests/plan-mode-wiring.test.ts \
  tests/marketplace-wiring.test.ts tests/marketplace-import-wiring.test.ts
```

Expected: 全部通过，0 skipped；FIFO 完成顺序为“第一条、第二条”，最大并发 1，pending 从 1 回 0；两类失败均在 `statusOf` 可见；补一条恢复用例：同一连接先返回 `ok:false`，下一次返回 `ok:true`，状态从 `error` 回到 `ready`。

---

### Task 6: B2 全量回归、证据汇总与边界检查

**Files:**
- Create: `.superpowers/sdd/2026-11-24-next-batch-b2-team-im-wiring/verification.md`（执行期由 SDD 工作区创建；非 TS、非 `outputs/`）

**Interfaces:**
- Consumes: Tasks 1–5 的全部生产实现与测试。
- Produces: B2 工作树验收记录；不得据此冒充 HEAD 认证。

- [ ] **Step 1: 串行运行全部 B2 定向测试**

```sh
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 \
  tests/team-dispatch.test.ts tests/team-member-run.test.ts \
  tests/team-wave.test.ts tests/team-wave-runtime.test.ts \
  tests/im-host.test.ts tests/im-session-root-wiring.test.ts \
  tests/channels-settings.test.tsx tests/protocol-version.test.ts
pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/im/host.test.ts tests/ipc-protocol-version.test.ts
```

Expected: 全部通过，0 skipped；记录真实测试数、退出码和 `maxWorkers=2`。

- [ ] **Step 2: 运行全量 core（固定 2 workers）**

Run: `pnpm test:capped`

Expected: exit 0，0 failed，0 skipped；记录文件数/测试数与 `maxWorkers=2`。

- [ ] **Step 3: 运行桌面全套与边界检查**

Run: `pnpm --filter cairn-desktop test`

Expected: exit 0；Vitest 与 `desktop-boundary-check` 均通过。若需复现低并发读数，再运行 `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2` 并单独注明。

- [ ] **Step 4: 运行类型、文档与差异卫生检查**

```sh
node --import tsx scripts/typecheck.ts
pnpm docs-check
git diff --check
```

Expected: 全部 exit 0。`docs-check` 在主工作树执行，因为 spec/B2 计划位于主工作树；实现定向检查在隔离工作树执行。

- [ ] **Step 5: 按 B1 红测逐项销账并记录生产见证**

在 `verification.md` 记录下表，每行必须指向真实测试名与退出码，不得只写“已修”：

| B2 缺陷 | 转绿见证 |
|---|---|
| 成员 model/thinking/workdir 透传 | `team-dispatch.test.ts` + `team-member-run.test.ts` |
| 成员权限不高于全局、反向不收宽 | `team-dispatch.test.ts` 两条方向用例 |
| 非法 thinking/越界 workdir fail-closed | `team-dispatch.test.ts` + 软链用例 |
| 群每位成员写回最终 assistant | `team-wave.test.ts` + `team-wave-runtime.test.ts` |
| 群写回失败即停 | `team-wave.test.ts` |
| IM 默认会话根真实归属 | `im-session-root-wiring.test.ts` + 默认根行为测试 |
| IM 只回本轮新 assistant | `im-host.test.ts` + `routeImInbound` 生产路由测试 |
| IM 同连接 FIFO | `tests/im/host.test.ts` |
| IM pending 可见 | `tests/im/host.test.ts` 阻塞窗口读数 |
| IM 返回失败可见 | `tests/im/host.test.ts` |
| IM 抛错可见 | `tests/im/host.test.ts` |

同时记录：roster-to-run 生产服务行为、真实群 JSONL 写回、同一真实锁的并发见证、桌面生产路由的 run-start 边界、旧 wave 夹具迁移。

- [ ] **Step 6: 核对工作树与未授权操作**

Run: `git status --short`

Expected: 只含 B1 测试与 B2 本计划生产/测试改动；无 commit、merge、push、fixture 修改或密钥值。若出现无关脏改，保留并报告，不得 reset/stash/clean。

---

## Verification Notes

- B2 的完成定义是行为接线，不是 B1 红测数字变绿：helper 测试必须与生产入口/生产运行时见证配对。
- 群轮次已推进或成员会话已创建时，写回失败不回滚用户日志；停止波次并保留可审计现场。
- B2 不执行真机 IM 四通道验收，也不执行 B3/B4；若至少一个已配置通道可做人工“入站→会话→run→出站”验证，结果另记，未做则明确写“未验证”，不得伪装为通过。
- `ChannelsSection` 的状态提示属于 renderer 改动；B4 必须按 spec 重新 build 并重签四份 renderer 证据，B2 不得沿用旧 digest 冒充当前证据。
- 本计划不产生代码冻结提交 C，不运行 `head-cert-check` 或 `mutate-verify`；它们属于 B4，且必须针对已授权提交。
