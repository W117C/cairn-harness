// 沙箱不可用（降级）时 verifyExec 不再裸跑：逐条命令过审批门（卡名 verify_exec），批准才直跑；
// 无门 / 拒绝 / 超时 / 无人值守一律返回 cause:"skipped"（不扣修复额度、不冒充代码红，
// 与信任闸拒绝同一格）。sandbox === null（未接线）维持旧行为，由 verify-exec-sandbox.test.ts 钉住。
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/events";
import { AskGate } from "../src/main/ask-gate";
import { initSessionsDir, initSettingsStore, runAgent, VERIFY_EXEC_CARD, verifyExec } from "../src/main/agent-runner";
import type { SandboxStatus } from "../src/main/sandbox";

const OFF: SandboxStatus = { available: false, reason: "sandbox_apply: Operation not permitted" };
const WRITE = { type: "tool_call", id: "w1", name: "write_file", args: { path: "target.txt", content: "changed\n" } };
const VERIFY = { type: "tool_call", id: "v1", name: "verify", args: {} };
const TEXT = { type: "assistant_message", content: "改完了。" };

let dir: string;
let appData: string;
let seq = 0;

async function script(lines: unknown[]): Promise<void> {
  const path = join(dir, `script-${String(seq++)}.jsonl`);
  await writeFile(path, lines.map((l) => JSON.stringify(l)).join("\n"), "utf8");
  vi.stubEnv("M3A_MAIN_SCRIPT", path);
}

async function absent(name: string): Promise<void> {
  await expect(readFile(join(dir, name), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
}

const verifyResults = (events: AgentEvent[]) =>
  events.filter((e): e is Extract<AgentEvent, { type: "verify_result" }> => e.type === "verify_result");

/** 记录每个审批请求，并按 `answer(tool)` 当场决议（"ignore" = 不答，等门自己的超时）。 */
function gateFor(answer: (tool: string) => "approved" | "rejected" | "ignore", timeoutMs = 1000) {
  const asked: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const gate = new AskGate({
    timeoutMs,
    notify: (req) => {
      asked.push({ tool: req.tool, args: req.args });
      const a = answer(req.tool);
      if (a !== "ignore") gate.decide(req.askId, a === "approved", "user", "once");
    },
  });
  return { gate, asked };
}

const run = (opts: Record<string, unknown> = {}) =>
  runAgent({
    trustedRepo: true,
    workspace: dir,
    logPath: join(dir, `events-${String(seq++)}.jsonl`),
    message: "改一下 target",
    mode: "auto",
    unattended: true,
    ...opts,
  });

beforeEach(async () => {
  dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "verify-exec-degraded-"));
  await mkdir(join(dir, ".agent"));
  await writeFile(
    join(dir, ".agent/config.json"),
    JSON.stringify({ verify: { lint: ["printf LINT > lint-ran"], test: ["printf TEST > test-ran"] } }),
    "utf8",
  );
  await script([WRITE, TEXT]);
  vi.stubEnv("M0A_PROVIDER", "mock");
  vi.stubEnv("M1E_SAFE_MODE", "off");
  appData = await mkdtemp(join(tmpdir(), "verify-exec-degraded-appdata-"));
  vi.stubEnv("DSH_APPDATA", appData);
  vi.stubEnv("M2E_USER_PLUGINS", join(dir, "plugins"));
  vi.stubEnv("M2E_LOOSE_SKILLS", join(dir, "skills"));
  vi.stubEnv("M2E_PLUGIN_DATA", join(dir, "plugin-data"));
  vi.stubEnv("M2E_TRUST_FILE", join(dir, "trust.json"));
  initSettingsStore(join(dir, "settings.json"));
  initSessionsDir(join(dir, "sessions"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all([dir, appData].map((path) => rm(path, { recursive: true, force: true })));
});

describe("verifyExec 沙箱不可用 ⇒ 走审批（fail-closed）", () => {
  // 必须排在所有 runAgent 用例之前：enterWith 的 RunScope 会留在此文件的异步上下文里。
  it("单元：没有审批门（run 外 / 无 AskGate）⇒ 不执行、cause:skipped、写明沙箱不可用原因", async () => {
    let bareCalls = 0;
    const r = await verifyExec(OFF, undefined, async (command) => {
      bareCalls++;
      return { command, ok: true, output: "ran", exitCode: 0 };
    })("pnpm test", dir);
    expect(bareCalls).toBe(0);
    expect(r).toMatchObject({ command: "pnpm test", ok: false, cause: "skipped", exitCode: null });
    expect(r.output).toContain("sandbox_apply: Operation not permitted");
    expect(r.output).toContain("没有审批门");
  });

  it("批准 ⇒ 逐条命令真直跑；verify_result{auto:true, ok:true} 且落盘证据", async () => {
    const { gate, asked } = gateFor(() => "approved");
    const events = await run({ sandbox: OFF, autoVerify: true, askGate: gate });
    // 沙箱降级时写向工具也要过门（P0-3），随后每条 verify 命令各要一张 verify_exec 卡。
    expect(asked.map((a) => a.tool)).toEqual(["write_file", VERIFY_EXEC_CARD, VERIFY_EXEC_CARD]);
    expect(asked.slice(1).map((a) => a.args)).toEqual([
      { command: "printf LINT > lint-ran", cwd: dir },
      { command: "printf TEST > test-ran", cwd: dir },
    ]);
    expect(await readFile(join(dir, "lint-ran"), "utf8")).toBe("LINT");
    expect(await readFile(join(dir, "test-ran"), "utf8")).toBe("TEST");
    const beats = verifyResults(events);
    expect(beats.length).toBe(1);
    expect(beats[0]).toMatchObject({ auto: true, ok: true });
  });

  it("拒绝 ⇒ 命令不执行；cause:skipped 是环境拍，不驱动返修（autoVerifyRepair 开着也不会再要一轮）", async () => {
    const { gate } = gateFor((tool) => (tool === VERIFY_EXEC_CARD ? "rejected" : "approved"));
    const events = await run({ sandbox: OFF, autoVerify: true, autoVerifyRepair: true, askGate: gate });
    await absent("lint-ran");
    await absent("test-ran");
    const beats = verifyResults(events);
    expect(beats.length).toBe(1);
    expect(beats[0]).toMatchObject({ auto: true, ok: false, cause: "skipped" });
    expect(beats[0]?.results.map((r) => r.cause)).toEqual(["skipped", "skipped"]);
    expect(beats[0]?.results[0]?.output).toContain("未获批准（用户拒绝）");
    expect(beats[0]?.results[0]?.output).toContain("没有执行");
  });

  it("无人值守 AskGate ⇒ 立即拒绝、不执行，原因写明无人值守", async () => {
    await script([VERIFY, TEXT]);
    const events = await run({ sandbox: OFF, askGate: new AskGate({ unattended: true }) });
    await absent("lint-ran");
    await absent("test-ran");
    const beats = verifyResults(events);
    expect(beats[0]).toMatchObject({ ok: false, cause: "skipped" });
    expect(beats[0]?.results[0]?.output).toContain("未获批准（无人值守 / 无人应答）");
  });

  it("审批等待超时 ⇒ 不执行，原因写明超时", async () => {
    await script([VERIFY, TEXT]);
    const { gate } = gateFor(() => "ignore", 1);
    const events = await run({ sandbox: OFF, askGate: gate });
    await absent("lint-ran");
    await absent("test-ran");
    const beats = verifyResults(events);
    expect(beats[0]).toMatchObject({ ok: false, cause: "skipped" });
    expect(beats[0]?.results[0]?.output).toContain("未获批准（审批等待超时）");
  });

  it("真 run 里没有 askGate 的手动 verify ⇒ fail-closed 不执行", async () => {
    await script([VERIFY, TEXT]);
    const events = await run({ sandbox: OFF });
    await absent("lint-ran");
    await absent("test-ran");
    const beats = verifyResults(events);
    expect(beats[0]).toMatchObject({ ok: false, cause: "skipped" });
    expect(beats[0]?.results[0]?.output).toContain("没有审批门");
  });
});
