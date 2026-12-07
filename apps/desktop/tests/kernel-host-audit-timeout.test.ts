import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createKernelHost, settleWithin, type KernelHost } from "../src/main/kernel-host";
import { requireSessionMetadata } from "../../../src/main/session-handlers";

// 2026-12-07 业主追补①：finally 里的审计/落名 await 必须有界。
// 事故形状：markIdle 的 sidecar 写盘卡住（锁/IO）⇒ finally 永不返回 ⇒ controller 永不释放
// ⇒ 这个会话再也发不出消息（第二轮永远「session already running」），界面同时也在转。
// 现在的合同：每个 await 最多等 auditSettleMs（缺省 8s），到点无论如何摘旗；
// markIdle 仍在持有 controller 时开始写（保住 session-audit-lifecycle 的不变量）。

let base = "";
let workspace = "";
let userData = "";
let host: KernelHost;
const runs: Promise<unknown>[] = [];
const releases: (() => void)[] = [];

const logRoot = (): string => join(workspace, ".agent", "sessions");

async function script(events: unknown[]): Promise<void> {
  const file = join(base, "main.jsonl");
  await writeFile(file, events.map((event) => JSON.stringify(event)).join("\n") + "\n");
  vi.stubEnv("M3A_MAIN_SCRIPT", file);
}

function makeHost(auditSettleMs: number): KernelHost {
  return createKernelHost({
    workspaces: [workspace],
    activeWorkspace: workspace,
    userDataDir: userData,
    outbox: () => undefined,
    auditSettleMs,
  });
}

function run(sessionId: string): ReturnType<KernelHost["run"]> {
  const pending = host.run({ sessionId, message: "audit timeout", mode: "default" });
  runs.push(pending);
  return pending;
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "cairn-audit-timeout-"));
  workspace = join(base, "workspace");
  userData = join(base, "userData");
  await mkdir(workspace, { recursive: true });
  workspace = await realpath(workspace);
  await mkdir(userData, { recursive: true });
  await writeFile(join(userData, "settings.json"), JSON.stringify({
    provider: "demo", model: "", autoMemory: false, impactAnalysis: false, autoVerify: false,
    planRequiredByDefault: false,
  }));
  for (const name of ["M0A_PROVIDER", "CAIRN_MODEL", "M0B_WORKSPACE", "M0A_MOCK_DELTA", "M1B_GATE_FLOW", "M1C_AUTONOMY_DEMO"]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("M3A_AGENTS_DEMO", "0");
  await script([{ type: "assistant_message", content: "finished" }]);
  // 300ms 预算（不是 50）：预算测试要量「3 段顺序 vs 一段」的差别，50ms 在满载 CI 上会被
  // 调度抖动吞掉（实测全量跑出现过 130ms 门槛的假红）。300ms × 2 轮仍在可接受时长内。
  host = makeHost(300);
});

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await Promise.allSettled(runs.splice(0));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

describe("settleWithin：有界等待的纯函数", () => {
  it("任务先完成 ⇒ true；undefined ⇒ true", async () => {
    await expect(settleWithin(Promise.resolve(), 50)).resolves.toBe(true);
    await expect(settleWithin(undefined, 50)).resolves.toBe(true);
  });

  it("任务拒绝也算「有结果」⇒ true（不让一次失败把收束卡成超时）", async () => {
    const rejected = Promise.reject(new Error("write failed"));
    rejected.catch(() => undefined);
    await expect(settleWithin(rejected, 50)).resolves.toBe(true);
  });

  it("永不 settle ⇒ 到点 false，且不抛", async () => {
    await expect(settleWithin(new Promise(() => {}), 10)).resolves.toBe(false);
  });

  it("预算已耗尽（ms<=0）⇒ 立即 false，不再等任务（第一版在这里退化成了无界等待）", async () => {
    const startedAt = Date.now();
    await expect(settleWithin(new Promise(() => {}), 0)).resolves.toBe(false);
    await expect(settleWithin(new Promise(() => {}), -5)).resolves.toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(50);
  });
});

describe("审计 promise 永不 settle 时，会话仍能在超时后接受新 run", () => {
  it("markIdle 卡死：finish 返回、controller 摘掉、下一轮起得来", async () => {
    const { id } = await host.createSession();
    const repo = requireSessionMetadata();
    vi.spyOn(repo, "markIdle").mockImplementation(() => new Promise((resolve) => {
      releases.push(() => resolve(undefined as never));
    }));

    // 第一轮：run 正常跑完，finally 卡在 markIdle（会把 settleWithin 逼到超时）。
    const first = run(id);
    await expect(first).resolves.toMatchObject({ ok: true });
    // 超时后无论如何摘旗（auditSettleMs=50）。
    expect(host.runningCount()).toBe(0);

    // 第二轮：markIdle 仍挂在永不 settle 的 promise 上，但它不能再挡住起跑。
    const startedAt = Date.now();
    await expect(run(id)).resolves.toMatchObject({ ok: true });
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(host.runningCount()).toBe(0);
  });

  it("markIdle 正常完成（不超时）时照常写 idleSince——超时不是常态", async () => {
    const { id } = await host.createSession();
    await expect(run(id)).resolves.toMatchObject({ ok: true });
    const record = await requireSessionMetadata().get(id);
    expect(record.idleSince).toEqual(expect.any(String));
    expect(logRoot()).toContain(".agent/sessions");
  });
});

describe("三段审计共用一个总预算（2026-12-07 业主追补）", () => {
  // 旧实现按段各给一份预算：三个都卡死 ⇒ 最坏 3×auditSettleMs。
  // 现在按一个 deadline 往下扣：activeAudit → titlePromise → markIdle 保持顺序（markActive
  // 不能晚于 markIdle），但前一卡死则后续不再等。总耗时不得超一个预算。
  it("markActive / ensureTitle / markIdle 都永不 settle：总耗时 ≤ 1 个预算，下一轮能起", async () => {
    // 用 beforeEach 的 host（auditSettleMs=50）：不重建宿主——kernel-host 是进程级单例装配，
    // 二次 createKernelHost 会覆盖前一次的 hooks（测试里不必冒这个险）。
    const { id } = await host.createSession();
    const repo = requireSessionMetadata();
    const forever = (): Promise<never> => new Promise<never>((resolve) => {
      releases.push(() => resolve(undefined as never));
    });
    vi.spyOn(repo, "markActive").mockImplementation(forever);
    vi.spyOn(repo, "ensureTitle").mockImplementation(forever);
    vi.spyOn(repo, "markIdle").mockImplementation(forever);

    const startedAt = Date.now();
    await expect(run(id)).resolves.toMatchObject({ ok: true });
    const elapsed = Date.now() - startedAt;
    // 旧实现 ≈ 3×300ms + run（≈900ms+）；新实现 ≈ 1×300ms + run。门槛 600ms 两边分得开，
    // 且能容忍满负载下的调度抖动（这正是一次假红教我的：区分度要大于抖动幅度）。
    expect(elapsed).toBeLessThan(600);
    expect(host.runningCount()).toBe(0);

    const againAt = Date.now();
    await expect(run(id)).resolves.toMatchObject({ ok: true });
    expect(Date.now() - againAt).toBeLessThan(600);
    expect(host.runningCount()).toBe(0);
  });
});
