# B1 最小裁决红测 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为下一批核心收口建立会红的测试证据，证明成员配置、群波次写回和 IM 会话边界确实未被当前实现满足。

**Architecture:** B1 只新增或修改测试，不改生产实现。每个任务在当前树上编译运行，并因真实行为缺口而失败；B2 再按这些测试定义接口与修复实现。

**Tech Stack:** TypeScript、Vitest、Node.js、Electron 桌面测试配置。

**Spec:** `docs/superpowers/specs/2026-11-24-next-batch-closure-design.md`

## Global Constraints

- B1 只改测试文件；不改 `src/` 或 `apps/desktop/src/` 生产代码。
- 不修改冻结判卷，不弱化断言，不降低验证要求。
- 不新增事件类型；群写回契约只使用既有 `assistant_message.agent_id`。
- 测试数据只落 OS 临时目录，不写用户家目录或真实工作区。
- 定向测试使用 `--maxWorkers=2`。
- 不把 `outputs/` 当源码副本目录；B1 只允许日志/JSON 证据。
- 当前工作树已有未跟踪 spec；提交测试时不得把 spec 顺手带入。
- 只有执行者获得明确 git 提交授权时才执行本计划中的 commit 步骤；否则停在测试红证并报告。

---

## File Structure

- `apps/desktop/tests/team-dispatch.test.ts`：追加成员 run 配置透传红测。
- `apps/desktop/tests/team-wave.test.ts`：追加生产波次写回红测。
- `apps/desktop/tests/im-host.test.ts`：新建桌面 IM 回复边界红测。
- `tests/im/host.test.ts`：追加同连接串行与路由失败可见红测。
- `apps/desktop/tests/im-session-root-wiring.test.ts`：新建主进程会话根接线红测。

本批不创建生产 helper；测试中引用的新接口只是 B2 必须实现的契约。

---

### Task 1: 成员 run 配置透传红测

**Files:**
- Modify: `apps/desktop/tests/team-dispatch.test.ts`
- Test: `apps/desktop/tests/team-dispatch.test.ts`

**Interfaces:**
- Consumes: `startToMember(input, deps)` 当前真实入口。
- Produces for B2: `startToMember` 输入增加 `model?: string`、`thinking?: "off" | "low" | "medium" | "high"`、`workdir?: string`、`maxMode?: PermissionMode`；run 请求透传 `model/thinking`，`workdir` 映射为 `workspace`，生效 mode 不宽于 `maxMode`。

- [ ] **Step 1: 追加失败测试**

在 `describe("派活并开跑（v63）")` 内追加：

```ts
it("成员 run 配置透传给 run：model/thinking 不丢，workdir 成为执行 workspace", async () => {
  const runs: Array<Record<string, unknown>> = [];
  const deps = {
    createSession: async () => "s-member-config",
    append: async () => undefined,
    pathOf: () => "/dev/null",
    run: async (req: Record<string, unknown>) => {
      runs.push(req);
      return { ok: true };
    },
  };
  const input = {
    sessionsRoot: "/ws/.agent/sessions",
    memberId: "m1",
    task: "按成员配置跑",
    mode: "default",
    model: "glm-strong",
    thinking: "high",
    workdir: "/ws/packages/core",
  } as unknown as Parameters<typeof startToMember>[0];

  await startToMember(input, deps as unknown as Parameters<typeof startToMember>[1]);

  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({
    message: "按成员配置跑",
    sessionId: "s-member-config",
    mode: "default",
    model: "glm-strong",
    thinking: "high",
    workspace: "/ws/packages/core",
  });
});

it("成员档位不宽于全局上限：auto 成员在 default 宿主下按 default 起跑", async () => {
  const runs: Array<Record<string, unknown>> = [];
  const deps = {
    createSession: async () => "s-member-mode",
    append: async () => undefined,
    pathOf: () => "/dev/null",
    run: async (req: Record<string, unknown>) => {
      runs.push(req);
      return { ok: true };
    },
  };
  const input = {
    sessionsRoot: "/ws/.agent/sessions",
    memberId: "m1",
    task: "收紧权限跑",
    mode: "auto",
    maxMode: "default",
  } as unknown as Parameters<typeof startToMember>[0];

  await startToMember(input, deps as unknown as Parameters<typeof startToMember>[1]);

  expect(runs[0]?.mode).toBe("default");
});
```

- [ ] **Step 2: 运行测试并确认红**

Run:

```sh
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-dispatch.test.ts
```

Expected: FAIL；当前 `startToMember` 忽略 `model/thinking/workdir`，`toMatchObject` 报缺字段。

- [ ] **Step 3: 记录红证**

Run:

```sh
set -o pipefail
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-dispatch.test.ts 2>&1 | tee /tmp/cairn-b1-member-config-red.log
```

Expected: 命令退出 1，日志包含 `成员 run 配置透传给 run`。

- [ ] **Step 4: 提交（仅在明确授权时）**

```sh
git add apps/desktop/tests/team-dispatch.test.ts
git commit -m "test(team): pin member run configuration passthrough"
```

---

### Task 2: 群波次生产写回红测

**Files:**
- Modify: `apps/desktop/tests/team-wave.test.ts`
- Test: `apps/desktop/tests/team-wave.test.ts`

**Interfaces:**
- Consumes: `runWave(input)` 当前真实入口。
- Produces for B2:
  - `WaveStartResult = { ok: boolean; sessionId?: string; error?: string; reply?: string }`
  - `WaveInput.writeBack: (memberId: string, reply: string) => Promise<void>`
  - `runWave` 在每位成员成功收束后调用 `writeBack`，再让下一位重读群流。

- [ ] **Step 1: 追加失败测试**

把导入改为：

```ts
import { runWave, type WaveInput } from "../src/main/team-wave";
```

在 `describe("一轮的波次")` 内追加：

```ts
it("生产波次在每位成员收束后写回最终回复，下一位真实看见前一位", async () => {
  const events: AgentEvent[] = [userMsg("一起看下")];
  const writeBack = vi.fn(async (memberId: string, reply: string) => {
    events.push(agentMsg(reply, `member:${memberId}`));
  });

  const out = await runWave({
    speakers: ["m1", "m2"],
    task: "一起看下",
    read: async () => [...events],
    start: async (memberId: string) => ({
      ok: true,
      sessionId: `s-${memberId}`,
      reply: `${memberId} 的结论`,
    }),
    writeBack,
  } as unknown as WaveInput);

  expect(writeBack.mock.calls).toEqual([
    ["m1", "m1 的结论"],
    ["m2", "m2 的结论"],
  ]);
  expect(out.ran.map((r) => r.memberId)).toEqual(["m1", "m2"]);
  expect(out.ran[1]?.sawPrior).toBe(true);
});

it("群流写回失败立即停波次，后面的人不跑", async () => {
  const started: string[] = [];
  const out = await runWave({
    speakers: ["m1", "m2"],
    task: "一起看下",
    read: async () => [userMsg("一起看下")],
    start: async (memberId: string) => {
      started.push(memberId);
      return { ok: true, sessionId: `s-${memberId}`, reply: `${memberId} 的结论` };
    },
    writeBack: async () => {
      throw new Error("群流写不回");
    },
  } as unknown as WaveInput);

  expect(out.ok).toBe(false);
  expect(out.failed?.error).toContain("群流写不回");
  expect(started).toEqual(["m1"]);
});
```

在文件顶部补充 `vi` 导入：

```ts
import { describe, expect, it, vi } from "vitest";
```

- [ ] **Step 2: 运行测试并确认红**

Run:

```sh
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-wave.test.ts
```

Expected: FAIL；当前 `runWave` 不读取 `reply`，不调用 `writeBack`，第二位 `sawPrior` 为 false。

- [ ] **Step 3: 记录红证**

Run:

```sh
set -o pipefail
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/team-wave.test.ts 2>&1 | tee /tmp/cairn-b1-wave-writeback-red.log
```

Expected: 命令退出 1，日志包含 `生产波次在每位成员收束后写回最终回复`。

- [ ] **Step 4: 提交（仅在明确授权时）**

```sh
git add apps/desktop/tests/team-wave.test.ts
git commit -m "test(team): pin group wave reply writeback"
```

---

### Task 3: IM 本轮回复边界红测

**Files:**
- Create: `apps/desktop/tests/im-host.test.ts`
- Test: `apps/desktop/tests/im-host.test.ts`

**Interfaces:**
- Consumes: `lastAssistantText(root, sessionId)` 当前真实入口。
- Produces for B2: `lastAssistantText(root, sessionId, afterEventId)`，只返回事件行号大于 `afterEventId` 的最后一条非空 assistant。

- [ ] **Step 1: 新建失败测试**

创建 `apps/desktop/tests/im-host.test.ts`：

```ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEventLog, type AgentEvent } from "../../../src/events";
import { createSession, pathOf } from "../../../src/main/sessions";
import { lastAssistantText } from "../src/main/im-host";

let root: string | null = null;

afterEach(async () => {
  if (root !== null) await rm(root, { recursive: true, force: true });
  root = null;
});

describe("IM 本轮回复边界", () => {
  it("没有本轮新 assistant 时返回 null，不重发历史最后一句", async () => {
    root = await mkdtemp(join(tmpdir(), "cairn-im-reply-"));
    const sessionId = await createSession(root);
    const log = createEventLog(pathOf(root, sessionId));
    await log.append({ type: "assistant_message", content: "历史回复" } as AgentEvent);

    const readAfter = lastAssistantText as unknown as (
      root: string,
      sessionId: string,
      afterEventId: number,
    ) => Promise<string | null>;

    expect(await readAfter(root, sessionId, 1)).toBeNull();

    await log.append({ type: "assistant_message", content: "本轮回复" } as AgentEvent);
    expect(await readAfter(root, sessionId, 1)).toBe("本轮回复");
  });
});
```

- [ ] **Step 2: 运行测试并确认红**

Run:

```sh
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/im-host.test.ts
```

Expected: FAIL；当前函数忽略第三个参数并返回 `历史回复`。

- [ ] **Step 3: 记录红证**

Run:

```sh
set -o pipefail
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/im-host.test.ts 2>&1 | tee /tmp/cairn-b1-im-reply-red.log
```

Expected: 命令退出 1，日志包含 `没有本轮新 assistant 时返回 null`。

- [ ] **Step 4: 提交（仅在明确授权时）**

```sh
git add apps/desktop/tests/im-host.test.ts
git commit -m "test(im): pin reply boundary to current run"
```

---

### Task 4: IM 同连接串行与失败可见红测

**Files:**
- Modify: `tests/im/host.test.ts`
- Test: `tests/im/host.test.ts`

**Interfaces:**
- Consumes: `createImHost(deps)`、`handlers.onMessage(msg)`、`host.statusOf(id)`。
- Produces for B2: 同一连接的入站路由串行；`routeInbound` 返回 `ok:false` 或抛错时，连接状态变为 `error` 并保留原因。

- [ ] **Step 1: 追加两条失败测试**

在 `describe("IM 宿主")` 内追加：

```ts
it("同一连接的两条入站串行路由，不并发写同一会话", async () => {
  const { captured, adapter } = captureAdapter();
  const { store } = fakeStore([conn()]);
  let active = 0;
  let maxActive = 0;
  const order: string[] = [];
  const host = createImHost({
    store,
    platforms: { test: SPEC },
    adapters: { test: adapter },
    env: ENV,
    secretValue: async () => "sv",
    routeInbound: async (_c, msg) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push(msg.text);
      await new Promise((resolve) => setTimeout(resolve, msg.text === "第一条" ? 20 : 0));
      active -= 1;
      return { ok: true };
    },
  });
  await host.boot();
  const handlers = captured.handlers;
  if (handlers === null) throw new Error("适配器没有交出 handlers");

  await Promise.all([
    handlers.onMessage(msgOf("第一条")),
    handlers.onMessage(msgOf("第二条")),
  ]);

  expect(maxActive).toBe(1);
  expect(order).toEqual(["第一条", "第二条"]);
});

it("路由失败在连接状态可见，不静默吞掉", async () => {
  const { captured, adapter } = captureAdapter();
  const { store } = fakeStore([conn()]);
  const host = createImHost({
    store,
    platforms: { test: SPEC },
    adapters: { test: adapter },
    env: ENV,
    secretValue: async () => "sv",
    routeInbound: async () => ({ ok: false, error: "会话根不可用" }),
  });
  await host.boot();
  const handlers = captured.handlers;
  if (handlers === null) throw new Error("适配器没有交出 handlers");

  await handlers.onMessage(msgOf("你好"));

  expect(host.statusOf("im_t1")).toMatchObject({
    state: "error",
    error: "会话根不可用",
  });
});
```

- [ ] **Step 2: 运行测试并确认红**

Run:

```sh
pnpm test:capped tests/im/host.test.ts
```

Expected: FAIL；当前两条消息可同时进入 `routeInbound`，路由失败也不会把连接置为 `error`。

- [ ] **Step 3: 记录红证**

Run:

```sh
set -o pipefail
pnpm test:capped tests/im/host.test.ts 2>&1 | tee /tmp/cairn-b1-im-host-red.log
```

Expected: 命令退出 1，日志同时包含 `同一连接的两条入站串行路由` 与 `路由失败在连接状态可见`。

- [ ] **Step 4: 提交（仅在明确授权时）**

```sh
git add tests/im/host.test.ts
git commit -m "test(im): pin serial routing and visible failures"
```

---

### Task 5: IM 缺省会话根接线红测

**Files:**
- Create: `apps/desktop/tests/im-session-root-wiring.test.ts`
- Test: `apps/desktop/tests/im-session-root-wiring.test.ts`

**Interfaces:**
- Consumes: 主进程 `imDeps.sessionsRoot` 注入源码。
- Produces for B2: `apps/desktop/src/main/im-host.ts` 导出 `defaultSessionsRoot(workspace: string): string`，返回 `join(workspace, ".agent", "sessions")`；`index.ts` 注入 `sessionsRoot: async () => defaultSessionsRoot(workspace)`。

- [ ] **Step 1: 新建失败测试**

创建 `apps/desktop/tests/im-session-root-wiring.test.ts`：

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string): string =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("IM 缺省会话根接线", () => {
  it("不再把 explicitSessionsRoot(undefined) 注入 IM，缺省根由当前 workspace 显式导出", () => {
    const main = read("../src/main/index.ts");
    const imHost = read("../src/main/im-host.ts");
    const start = main.indexOf("const imDeps: DesktopImHostInput =");
    const end = main.indexOf("let imHost: ImHost | null", start);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const imDepsBlock = main.slice(start, end);
    expect(imDepsBlock).not.toContain("explicitSessionsRoot(undefined)");
    expect(imDepsBlock).toContain("sessionsRoot: async () => defaultSessionsRoot(workspace)");
    expect(imHost).toContain("export function defaultSessionsRoot(workspace: string): string");
    expect(imHost).toContain('join(workspace, ".agent", "sessions")');
  });
});
```

- [ ] **Step 2: 运行测试并确认红**

Run:

```sh
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/im-session-root-wiring.test.ts
```

Expected: FAIL；当前 main 含 `explicitSessionsRoot(undefined)`，且 `defaultSessionsRoot` 尚不存在。

- [ ] **Step 3: 记录红证**

Run:

```sh
set -o pipefail
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 tests/im-session-root-wiring.test.ts 2>&1 | tee /tmp/cairn-b1-im-root-red.log
```

Expected: 命令退出 1，日志包含 `不再把 explicitSessionsRoot(undefined) 注入 IM`。

- [ ] **Step 4: 提交（仅在明确授权时）**

```sh
git add apps/desktop/tests/im-session-root-wiring.test.ts
git commit -m "test(im): pin default session root wiring"
```

---

### Task 6: 汇总 B1 红证

**Files:**
- Modify: 无生产文件。
- Evidence: `/tmp/cairn-b1-*.log`。

**Interfaces:**
- Consumes: Task 1–5 新增测试。
- Produces: 一份退出码为 1 的定向红测汇总，证明五组缺口都有证人。

- [ ] **Step 1: 串行运行桌面红测**

Run:

```sh
set -o pipefail
pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 \
  tests/team-dispatch.test.ts \
  tests/team-wave.test.ts \
  tests/im-host.test.ts \
  tests/im-session-root-wiring.test.ts 2>&1 | tee /tmp/cairn-b1-desktop-red.log
```

Expected: 退出 1；四个文件中的新用例全部失败，既有用例保持原行为。

- [ ] **Step 2: 串行运行核心红测**

Run:

```sh
set -o pipefail
pnpm test:capped tests/im/host.test.ts 2>&1 | tee /tmp/cairn-b1-core-red.log
```

Expected: 退出 1；新增串行与失败可见用例失败，既有用例保持原行为。

- [ ] **Step 3: 核对红证不是假红**

逐项确认：

- 失败来自新增断言，不是语法错误、导入错误或测试超时。
- 每个失败日志都能点名对应缺陷。
- 既有用例没有因测试夹具污染而新增失败。
- 没有修改生产代码或冻结判卷。

- [ ] **Step 4: 报告 B1 完成**

报告必须包含：

- 新增测试文件与用例数。
- 五组红证的实际失败断言。
- 桌面与核心两条命令的真实退出码。
- 使用的并发级别 `maxWorkers=2`。
- 明确声明 B1 没有修复生产行为，B2 才负责转绿。

---

## Final review additions

最终整体审查后，B1 补强了以下直接契约：

- Task 1 增加反向权限上限控制：`read-only` 成员在 `auto` 宿主下仍保持 `read-only`，且只跑一次。
- Task 1 增加成员配置 fail-closed：非法 `thinking` 与越出显式 workspace 的 `workdir` 必须在建会话和 run 前失败。
- Task 4 的串行测试增加阻塞窗口观测：`host.view().pendingInbound` 在第二条排队时为 1，FIFO 收束后为 0。
- Task 4 增加 `routeInbound` 抛错后的连接 `error` 状态与原因保留。

最终聚合红证：桌面 8 failed / 13 passed，核心 3 failed / 9 passed，合计 11 条预期红测 / 22 条既有通过 / 0 跳过；两条命令均使用 `maxWorkers=2` 与 `pipefail`，真实退出码均为 1。

生产集成见证保留为 B2 强制验收项：roster-to-run 配置、真实群写回/密钥串行闸、桌面 IM run-start 回复边界、`defaultSessionsRoot` 行为级归属、既有 wave fixture 迁移。

## Self-Review

### Spec coverage

- 成员 `tier/model/thinking/workdir` 与全局 mode 上限：Task 1。
- 群波次最终 assistant 写回及写回失败即停：Task 2。
- IM 会话根：Task 5。
- IM 同连接串行：Task 4。
- IM 只取本轮新 assistant：Task 3。
- IM 路由失败可见：Task 4。
- 红证汇总与真实退出码：Task 6。

### Type consistency

- `WaveStartResult`、`WaveInput.writeBack` 只在 Task 2 定义，B2 按同一名字实现。
- `lastAssistantText(root, sessionId, afterEventId)` 只在 Task 3 定义，B2 按同一签名实现。
- `defaultSessionsRoot(workspace: string): string` 只在 Task 5 定义，B2 按同一名字实现。
- 成员配置字段统一为 `model/thinking/workdir`；run 请求统一为 `model/thinking/workspace`。

### Scope check

本计划只建立红测，不实现 B2–B4，不改生产代码，不创建新事件类型，不触碰安装包、四通道真机或新编排能力。
