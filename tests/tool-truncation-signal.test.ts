// 工具底座统一（第三批）：截断结构化 / requestId 可见 / rg 真取消。
//
// 纪律：这三件都**不改既有 output 字节**——结构字段只在工具真的知道事实时落盘，
// 缺席 = 旧日志同形。判卷各钉一层：工具直接跑、真 loop 搬运、进程真被杀。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runLoop } from "../src/agent/loop";
import { TOOL_TRUNCATION_STRATEGIES, type AgentEvent, type ToolResultEvent } from "../src/events";
import { TOOLS } from "../src/tools";
import { submissionRequestId } from "../src/agent/submission-ledger";
import { bindRgAbort } from "../src/tools/ripgrep";

let ws = "";
beforeEach(async () => { ws = await mkdtemp(join(tmpdir(), "cairn-trunc-")); });
afterEach(async () => { await rm(ws, { recursive: true, force: true }); });

const ctx = () => ({ workspace: ws });

/** 真 loop 跑一次，返回落盘的那条 tool_result。 */
async function settle(toolName: string, args: Record<string, unknown>): Promise<ToolResultEvent> {
  const log: AgentEvent[] = [];
  let first = true;
  await runLoop({
    workspace: ws,
    events: { async append(e) { log.push(e); } },
    userMessage: "跑一次",
    tools: { [toolName]: TOOLS[toolName as keyof typeof TOOLS] } as never,
    provider: {
      async *stream() {
        if (first) { first = false; yield { type: "tool_call", id: "c1", name: toolName, args } as never; }
      },
    },
  });
  const hit = log.find((e): e is ToolResultEvent => e.type === "tool_result");
  if (hit === undefined) throw new Error("没有 tool_result ⇒ 判卷没走到被度量者");
  return hit;
}

describe("tool_result.truncation：结构读数与文案同源", () => {
  it("策略表非空且量纲分明（count/bytes/lines/head-tail/whole-file 不许折成一种）", () => {
    expect(TOOL_TRUNCATION_STRATEGIES.length).toBe(5);
    expect(new Set(TOOL_TRUNCATION_STRATEGIES).size).toBe(5);
  });

  it("grep 命中帽：omitted 与文案里「N 条命中 未列出」是同一个数", async () => {
    const lines = Array.from({ length: 120 }, (_, i) => "needle item " + String(i));
    await writeFile(join(ws, "a.ts"), lines.join("\n") + "\n", "utf8");
    const r = await TOOLS.grep.run({ pattern: "needle" }, ctx());
    expect(r.output).toContain("20 条命中 未列出");
    expect(r.truncation).toEqual({ strategy: "count", omitted: 20 });
    const hit = await settle("grep", { pattern: "needle" });
    expect(hit.truncation).toEqual({ strategy: "count", omitted: 20 });
    expect(hit.output).toContain("20 条命中 未列出");
  });

  it("glob 文件帽：omitted = 120 - 100", async () => {
    for (let i = 1; i <= 120; i++) await writeFile(join(ws, "f" + String(i).padStart(3, "0") + ".txt"), "x", "utf8");
    const r = await TOOLS.glob.run({ pattern: "*.txt" }, ctx());
    expect(r.truncation).toEqual({ strategy: "count", omitted: 20 });
    const hit = await settle("glob", { pattern: "*.txt" });
    expect(hit.truncation).toEqual({ strategy: "count", omitted: 20 });
  });

  it("read_file 行帽：strategy=lines 且 omitted 与「仅显示 2000 行」同源", async () => {
    const rows = Array.from({ length: 3000 }, (_, i) => "row-" + String(i));
    await writeFile(join(ws, "many.txt"), rows.join("\n") + "\n", "utf8");
    const r = await TOOLS.read_file.run({ path: "many.txt" }, ctx());
    expect(r.output).toContain("仅显示 2000 行");
    expect(r.truncation).toEqual({ strategy: "lines", omitted: 1000 });
  });

  it("read_file 字节帽：strategy=bytes 且 omitted 与 byteCapNotice 里的数相同", async () => {
    const rows = Array.from({ length: 1000 }, () => "x".repeat(90));
    await writeFile(join(ws, "wide.txt"), rows.join("\n") + "\n", "utf8");
    const r = await TOOLS.read_file.run({ path: "wide.txt" }, ctx());
    expect(r.output).toContain("[truncated: 输出超过 50KB 上限");
    expect(r.truncation?.strategy).toBe("bytes");
    const omitted = r.truncation?.omitted ?? 0;
    expect(omitted).toBeGreaterThan(0);
    expect(r.output).toContain("还有 " + String(omitted) + " 字节未显示");
  });

  it("read_file 目录条目帽：strategy=count", async () => {
    await mkdir(join(ws, "dir"));
    // 目录走的是 2000 行帽：`shown.length >= DEFAULT_MAX_LINES` ⇒ 2100 个短名文件必触发。
    const shortNames = Array.from({ length: 2100 }, (_, i) => "f" + String(i));
    await Promise.all(shortNames.map((n) => writeFile(join(ws, "dir", n), "x", "utf8")));
    const r = await TOOLS.read_file.run({ path: "dir" }, ctx());
    expect(r.output).toContain("[truncated]");
    expect(r.truncation?.strategy).toBe("count");
  });

  it("零回归：没截断时这一列缺席（Object.keys 判定，写 undefined 也算编）", async () => {
    await writeFile(join(ws, "small.txt"), "hello\n", "utf8");
    for (const [name, args] of [
      ["read_file", { path: "small.txt" }],
      ["grep", { pattern: "hello" }],
      ["glob", { pattern: "*.txt" }],
    ] as const) {
      const r = await TOOLS[name].run(args, ctx());
      expect(Object.keys(r), name + " 没截断却编了 truncation").not.toContain("truncation");
      const hit = await settle(name, args);
      expect(Object.keys(hit), name + " loop 落盘多了一列").not.toContain("truncation");
    }
  });
});

describe("ToolContext.requestId：与 SubmissionLedger 同一枚键", () => {
  it("loop 装配把 requestId 递给工具；不落事件流（callId 已是关联键）", async () => {
    const seen: (string | undefined)[] = [];
    const log: AgentEvent[] = [];
    let first = true;
    await runLoop({
      workspace: ws,
      events: { async append(e) { log.push(e); } },
      userMessage: "跑一次",
      tools: { t: { name: "t", async run(_a: Record<string, unknown>, c: { requestId?: string }) { seen.push(c.requestId); return { ok: true, output: "ok" }; } } } as never,
      provider: {
        async *stream() {
          if (first) { first = false; yield { type: "tool_call", id: "c1", name: "t", args: {} } as never; }
        },
      },
    });
    expect(seen[0]).toBe(submissionRequestId("main", "c1"));
    const hit = log.find((e): e is ToolResultEvent => e.type === "tool_result")!;
    expect(Object.keys(hit), "requestId 不许无条件落盘（精确断言与旧日志同形）").not.toContain("requestId");
    expect(hit.callId).toBe("c1");
  });
});

describe("bindRgAbort：会话取消真杀子进程", () => {
  it("signal 缺省 ⇒ 零行为（不注册、不 kill、不拒绝）", () => {
    let killed = 0;
    let rejected = "";
    const cleanup = bindRgAbort(undefined, () => { killed++; }, (e) => { rejected = e.message; }, () => {});
    expect([killed, rejected]).toEqual([0, ""]);
    expect(cleanup()).toBeUndefined();
  });

  it("已 abort 的 signal ⇒ 当场 kill + 拒绝一次", () => {
    const ac = new AbortController();
    ac.abort();
    let killed = 0;
    let rejected = "";
    bindRgAbort(ac.signal, () => { killed++; }, (e) => { rejected = e.message; }, () => {});
    expect(killed).toBe(1);
    expect(rejected).toContain("随会话取消而终止");
  });

  it("在途 abort ⇒ kill + 拒绝；cleanup 后不再重复", () => {
    const ac = new AbortController();
    let killed = 0;
    let rejected = "";
    const cleanup = bindRgAbort(ac.signal, () => { killed++; }, (e) => { rejected = e.message; }, () => {});
    ac.abort();
    expect([killed, rejected.includes("随会话取消而终止")]).toEqual([1, true]);
    cleanup();
    ac.abort(); // 重复 abort 不许再杀一次
    expect(killed).toBe(1);
  });
});

// ---- 第四批：spawnTracked 取消通道 + truncation 覆盖面 ----
import { spawnTracked, sanitizedEnv } from "../src/tools/process";
import { readFileSync } from "node:fs";

describe("spawnTracked signal：会话取消真杀整组，不传时逐字旧行为", () => {
  it("零回归：不给 signal 时超时仍按原语义收束（onTimeout 先 settle）", async () => {
    const why = await new Promise<string>((resolve) => {
      const h = spawnTracked("bash", ["-c", "sleep 30 & sleep 30"], {
        cwd: ws, env: sanitizedEnv(), timeoutMs: 80,
        onTimeout: () => resolve("timeout-forced-settle"),
      });
      h.child.on("close", () => { h.dispose(); resolve("close"); });
    });
    expect(why).toBe("timeout-forced-settle");
  }, 10_000);

  it("abort ⇒ 同步 onAbort + kill 整组（孙进程不留孤儿）", async () => {
    const pidFile = join(ws, "grandchild.pid");
    const ac = new AbortController();
    let aborted = false;
    const h = spawnTracked("bash", ["-c", `sleep 30 & echo $! > ${pidFile}; wait`], {
      cwd: ws, env: sanitizedEnv(), timeoutMs: 30_000,
      onTimeout: () => {}, signal: ac.signal, onAbort: () => { aborted = true; },
    });
    for (let i = 0; i < 60 && !existsSyncFile(pidFile); i++) await new Promise((r) => setTimeout(r, 20));
    expect(existsSyncFile(pidFile)).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    ac.abort();
    expect(aborted, "onAbort 必须同步 settle，不等 'close'").toBe(true);
    let alive = true;
    for (let i = 0; i < 60 && alive; i++) {
      await new Promise((r) => setTimeout(r, 20));
      try { process.kill(pid, 0); } catch { alive = false; }
    }
    expect(alive, "取消后孙进程不许还活着（伪取消）").toBe(false);
    h.dispose();
  }, 10_000);

  it("spawn 前已 abort ⇒ 当场杀，不留监听", async () => {
    const ac = new AbortController();
    ac.abort();
    let aborted = false;
    const h = spawnTracked("bash", ["-c", "sleep 30"], {
      cwd: ws, env: sanitizedEnv(), timeoutMs: 30_000,
      onTimeout: () => {}, signal: ac.signal, onAbort: () => { aborted = true; },
    });
    expect(aborted).toBe(true);
    h.dispose();
  }, 10_000);

  it("接线：git_read / render_image 真把 ctx.signal 递到底层", () => {
    const git = readFileSync(new URL("../src/tools/git_read.ts", import.meta.url), "utf8");
    expect(git).toContain("...(signal ? { signal, onAbort:");
    expect(git).toContain("ctx.workspace, ctx.signal)");
    const render = readFileSync(new URL("../src/tools/render_image.ts", import.meta.url), "utf8");
    expect(render).toContain("...(opts.signal ? { signal: opts.signal } : {})");
    expect(render).toContain("...(ctx.signal ? { signal: ctx.signal } : {})");
  });
});

function existsSyncFile(p: string): boolean {
  try { readFileSync(p); return true; } catch { return false; }
}

describe("truncation 覆盖面（第四批）：git_read / list_dir / read_doc", () => {
  it("list_dir 200 项帽：omitted 与文案同一个数", async () => {
    await mkdir(join(ws, "many"));
    await Promise.all(Array.from({ length: 215 }, (_, i) => writeFile(join(ws, "many", "f" + String(i)), "x", "utf8")));
    const r = await TOOLS.list_dir.run({ path: "many" }, ctx());
    expect(r.output).toContain("15 项未列出");
    expect(r.truncation).toEqual({ strategy: "count", omitted: 15 });
  });

  it("list_dir 未截断 ⇒ 这一列缺席", async () => {
    await mkdir(join(ws, "few"));
    await writeFile(join(ws, "few", "a"), "x", "utf8");
    const r = await TOOLS.list_dir.run({ path: "few" }, ctx());
    expect(Object.keys(r)).not.toContain("truncation");
  });

  it("接线：git_read / read_doc 的截断分支真写了 truncation（输出文案不变）", () => {
    for (const [rel, needle] of [
      ["src/tools/git_read.ts", "omittedChars = out.length - GIT_READ_MAX_CHARS"],
      ["src/tools/read_doc.ts", "omittedChars = out.length - DOC_MAX_CHARS"],
    ] as const) {
      const src = readFileSync(new URL("../" + rel, import.meta.url), "utf8");
      expect(src, rel).toContain(needle);
      expect(src).toContain('strategy: "bytes"');
      expect(src).toContain("truncation");
    }
  });
});
