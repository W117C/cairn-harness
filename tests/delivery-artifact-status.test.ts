import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runLoop } from "../src/agent/loop";
import type { AgentEvent } from "../src/events";
import type { ModelOutput, Provider, ProviderMessage } from "../src/providers";
import type { ToolResult } from "../src/tools/base";

const fsHooks = vi.hoisted(() => ({
  lstatWait: null as Promise<void> | null,
  entered: false,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const wait = fsHooks.lstatWait;
      if (wait !== null) {
        fsHooks.entered = true;
        await wait;
      }
      return actual.lstat(...args);
    },
  };
});

const HINT = "[harness 步数收尾]";
const SUMMARY = "[harness 步数上限]";

const temporaryRoots: string[] = [];

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "cairn-delivery-artifact-"));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  fsHooks.lstatWait = null;
  fsHooks.entered = false;
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

interface RunOptions {
  workspace: string;
  maxSteps: number;
  userMessage: string;
  output: (round: number) => ModelOutput;
  mode?: "auto" | "read-only";
  allowedTools?: Parameters<typeof runLoop>[0]["allowedTools"];
  readOnlyStatus?: Parameters<typeof runLoop>[0]["readOnlyStatus"];
  skillDenial?: Parameters<typeof runLoop>[0]["skillDenial"];
  steering?: readonly string[];
  tools?: Parameters<typeof runLoop>[0]["tools"];
  signal?: AbortSignal;
}

async function run(options: RunOptions) {
  const events: AgentEvent[] = [];
  const requests: ProviderMessage[][] = [];
  let threw: Error | null = null;
  const steering = [...(options.steering ?? [])];
  const provider: Provider = {
    async *stream(messages) {
      requests.push(messages);
      yield options.output(requests.length);
    },
  };

  try {
    await runLoop({
      provider,
      events: { async append(event) { events.push(event); } },
      workspace: options.workspace,
      userMessage: options.userMessage,
      mode: options.mode ?? "auto",
      interactive: true,
      maxSteps: options.maxSteps,
      ...(options.allowedTools === undefined ? {} : { allowedTools: options.allowedTools }),
      ...(options.readOnlyStatus === undefined ? {} : { readOnlyStatus: options.readOnlyStatus }),
      ...(options.skillDenial === undefined ? {} : { skillDenial: options.skillDenial }),
      ...(steering.length === 0
        ? {}
        : { steering: { take: () => steering.splice(0) } }),
      ...(options.tools === undefined ? {} : { tools: options.tools }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch (error) {
    threw = error as Error;
  }
  return { events, requests, threw };
}

function hintOf(messages: readonly ProviderMessage[]): string {
  return messages
    .map((message) => String(message.content ?? ""))
    .filter((content) => content.includes(HINT))
    .join("\n");
}

function summaries(events: readonly AgentEvent[]): string[] {
  return events
    .filter((event): event is Extract<AgentEvent, { type: "assistant_message" }> =>
      event.type === "assistant_message" && event.content.includes(SUMMARY))
    .map((event) => event.content);
}

function call(id: string, name: string, args: Record<string, unknown> = {}): ModelOutput {
  return { type: "tool_call", id, name, args };
}

function say(content: string): ModelOutput {
  return { type: "assistant_message", content };
}

function tool(
  name: string,
  run: () => Promise<ToolResult>,
): NonNullable<RunOptions["tools"]>[string] {
  return { name, async run() { return await run(); } };
}

function readTool(): Parameters<typeof runLoop>[0]["tools"] {
  return { read_file: tool("read_file", async () => ({ ok: true, output: "read" })) };
}

async function readThenFinish(
  root: string,
  userMessage: string,
  overrides: Partial<RunOptions> = {},
) {
  return await run({
    workspace: root,
    maxSteps: 2,
    userMessage,
    output: (round) => round === 1
      ? call("read-1", "read_file", { path: "source.md" })
      : say("已核对。"),
    tools: readTool(),
    ...overrides,
  });
}

function lastHint(result: Awaited<ReturnType<typeof run>>): string {
  return hintOf(result.requests.at(-1)!);
}

async function cancelAtLstat(
  root: string,
  options: Omit<RunOptions, "workspace" | "userMessage" | "signal">,
) {
  const controller = new AbortController();
  const deferred: { release: () => void } = { release: () => undefined };
  fsHooks.entered = false;
  fsHooks.lstatWait = new Promise<void>((resolve) => {
    deferred.release = resolve;
  });
  const pending = run({
    workspace: root,
    userMessage: "必须交付 `required.xlsx`。",
    signal: controller.signal,
    tools: readTool(),
    ...options,
  });
  await vi.waitFor(() => expect(fsHooks.entered).toBe(true));
  controller.abort();
  deferred.release();
  return await pending;
}

describe("交付文件磁盘状态", () => {
  it("脚本间接生成的非空文件进入最后两步提示和触顶摘要", async () => {
    const root = await workspace();
    let shellRuns = 0;
    const { events, requests, threw } = await run({
      workspace: root,
      maxSteps: 2,
      userMessage: "请生成 `sales_cleaned.xlsx`。",
      output: (round) => round === 1
        ? call("build-1", "run_shell", { command: "python3 build.py" })
        : call("read-2", "read_file", { path: "build.py" }),
      tools: {
        run_shell: tool("run_shell", async () => {
          shellRuns += 1;
          const target = join(root, "sales_cleaned.xlsx");
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, "xlsx-data");
          return { ok: true, output: "created", exitCode: 0, timedOut: false };
        }),
        ...readTool(),
      },
    });

    const finalHint = hintOf(requests[1]!);
    const summary = summaries(events);
    expect(shellRuns).toBe(1);
    expect(finalHint).toContain("候选交付：sales_cleaned.xlsx");
    expect(finalHint).toContain("仅提醒，不覆盖最新要求");
    expect(finalHint).toContain("状态依次：存在且非空");
    expect(finalHint).toContain("仅当交付与验证均满足才答复");
    expect(finalHint).toContain("最后验证");
    expect(finalHint).not.toContain("bytes");
    expect(finalHint.length).toBeLessThan(260);
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatch(/sales_cleaned\.xlsx（存在且非空，\d+ bytes）/u);
    expect(summary[0]).toContain("存在且非空只表示当前磁盘状态，不代表本轮创建或内容验收通过");
    expect(threw?.message).toContain("maxSteps=2");
  });

  it("预存、空文件与缺失文件分开报告，工具输出不能扩成探测清单", async () => {
    const root = await workspace();
    await writeFile(join(root, "existing.xlsx"), "already here");
    await writeFile(join(root, "empty.xlsx"), "");
    const result = await readThenFinish(
      root,
      "必须交付 `existing.xlsx`、`empty.xlsx` 和 `missing.xlsx`。",
      {
        output: (round) => round === 1
          ? call("read-1", "read_file", { path: "claimed.xlsx" })
          : say("已核对。"),
        tools: {
          read_file: tool("read_file", async () => ({ ok: true, output: "claimed.xlsx 已生成" })),
        },
      },
    );

    const hint = lastHint(result);
    expect(hint).toContain("候选交付：existing.xlsx、empty.xlsx、missing.xlsx");
    expect(hint).toContain("状态依次：存在且非空、空文件、未找到");
    expect(hint).toContain("否则补救必需项");
    expect(hint).not.toContain("claimed.xlsx");
    expect(result.threw).toBeNull();
  });

  it("工作区外链接、父目录链接与断链都只报无法确认", async () => {
    const root = await workspace();
    const outside = await workspace();
    const outsideFile = join(outside, "outside.xlsx");
    await writeFile(outsideFile, "outside");
    await symlink(outsideFile, join(root, "escape.xlsx"));
    await mkdir(join(root, "real-dir"));
    await writeFile(join(root, "real-dir", "target.xlsx"), "inside");
    await symlink("real-dir", join(root, "alias"));
    await symlink(join(root, "missing-target.xlsx"), join(root, "broken.xlsx"));

    const result = await readThenFinish(
      root,
      "必须交付 `escape.xlsx`、`alias/target.xlsx` 和 `broken.xlsx`。",
    );
    const hint = lastHint(result);
    expect(hint).toContain("候选交付：escape.xlsx、alias/target.xlsx、broken.xlsx");
    expect(hint).toContain("状态依次：无法确认、无法确认、无法确认");
    expect(hint).not.toContain("未找到");
    expect(hint).not.toContain(outside);
    expect(result.threw).toBeNull();
  });

  it("只读任务与撤回后的旧交付都不触发磁盘探测", async () => {
    const root = await workspace();
    await writeFile(join(root, "required.xlsx"), "read only");
    const readOnly = await readThenFinish(
      root,
      "只读分析，必须交付 `required.xlsx`。",
      { mode: "read-only" },
    );
    const readOnlyHint = lastHint(readOnly);
    expect(readOnlyHint).toContain("当前任务为只读");
    expect(readOnlyHint).not.toContain("交付文件核对");
    expect(readOnlyHint).not.toContain("存在且非空");

    await writeFile(join(root, "old.xlsx"), "old");
    const retracted = await readThenFinish(root, "请生成 `old.xlsx`。", {
      steering: ["撤回旧交付，不要生成 old.xlsx；本次只需说明当前状态。"],
    });
    const retractedHint = lastHint(retracted);
    expect(retractedHint).toContain("以最新插话为准");
    expect(retractedHint).not.toContain("交付文件核对");
    expect(retractedHint).not.toContain("old.xlsx");
  });

  it("auto 执行门在交付边界识别真实只读会话", async () => {
    const root = await workspace();
    await writeFile(join(root, "required.xlsx"), "present");
    let statusReads = 0;
    const result = await run({
      workspace: root,
      maxSteps: 2,
      userMessage: "必须交付 `required.xlsx`。",
      mode: "auto",
      readOnlyStatus: () => {
        statusReads += 1;
        return true;
      },
      output: () => call("read-1", "read_file", { path: "source.md" }),
      tools: readTool(),
    });

    expect(statusReads).toBe(3);
    expect(lastHint(result)).toContain("当前任务为只读");
    expect(lastHint(result)).not.toContain("状态依次");
    expect(summaries(result.events)[0]!).toContain("继续只读分析");
    expect(summaries(result.events)[0]!).not.toContain("交付文件核对");
  });

  it("动态禁止 read_file 时只在交付边界检查且不探测", async () => {
    const root = await workspace();
    let readFileChecks = 0;
    const result = await run({
      workspace: root,
      maxSteps: 4,
      userMessage: "必须交付 `required.xlsx`。",
      output: () => call("grep-1", "grep", { pattern: "x" }),
      tools: {
        grep: tool("grep", async () => ({ ok: true, output: "match" })),
      },
      skillDenial: (name) => {
        if (name === "read_file") readFileChecks += 1;
        return name === "read_file" ? "demo-skill" : null;
      },
    });

    expect(readFileChecks).toBe(3);
    expect(hintOf(result.requests[2]!)).not.toContain("状态依次");
    expect(hintOf(result.requests[3]!)).not.toContain("状态依次");
    expect(summaries(result.events)[0]!).not.toContain("交付文件核对");
  });

  it("工具白名单不含 read_file、无工具或 blockedBy 回执时不自动探测", async () => {
    const root = await workspace();
    await writeFile(join(root, "required.xlsx"), "present");

    const deniedByTable = await readThenFinish(root, "必须交付 `required.xlsx`。", {
      allowedTools: ["write_file"],
    });
    const deniedHint = lastHint(deniedByTable);
    expect(deniedHint).not.toContain("交付文件核对");
    expect(deniedHint).not.toContain("存在且非空");

    const unknownTool = await readThenFinish(root, "必须交付 `required.xlsx`。", {
      tools: {},
    });
    const unknownHint = lastHint(unknownTool);
    expect(unknownHint).not.toContain("交付文件核对");
    expect(unknownHint).not.toContain("存在且非空");
  });

  it("异步状态检查后已取消时不再调用下一轮模型", async () => {
    const root = await workspace();
    await writeFile(join(root, "required.xlsx"), "present");
    const result = await cancelAtLstat(root, {
      maxSteps: 2,
      output: (round) => round === 1
        ? call("read-1", "read_file", { path: "source.md" })
        : say("不应到达第二轮。"),
    });

    expect(result.requests).toHaveLength(1);
    expect(result.threw).toBeNull();
  });

  it("触顶摘要检查期间取消时不落摘要或触顶错误", async () => {
    const root = await workspace();
    await writeFile(join(root, "required.xlsx"), "present");
    const result = await cancelAtLstat(root, {
      maxSteps: 1,
      output: () => call("read-1", "read_file", { path: "source.md" }),
    });
    expect(result.requests).toHaveLength(1);
    expect(summaries(result.events)).toHaveLength(0);
    expect(result.events.some((event) => event.type === "error")).toBe(false);
    expect(result.threw).toBeNull();
  });
});

describe("触顶摘要的最近 shell", () => {
  it("最后一条 shell 无 exitCode 时不被更早的成功或其他工具覆盖", async () => {
    const root = await workspace();
    let shellRuns = 0;
    const { events } = await run({
      workspace: root,
      maxSteps: 4,
      userMessage: "说明当前状态。",
      output: (round) => {
        if (round === 1) {
          return call("shell-1", "run_shell", { command: "echo ok" });
        }
        if (round === 2) {
          return call("shell-2", "run_shell", { command: "blocked" });
        }
        if (round === 3) {
          return call("read-3", "read_file", { path: "a.ts" });
        }
        return call("grep-4", "grep", { pattern: "x" });
      },
      tools: {
        run_shell: tool("run_shell", async () => {
          shellRuns += 1;
          return shellRuns === 1
            ? { ok: true, output: "ok", exitCode: 0, timedOut: false }
            : { ok: false, output: "[adapter] 本地拦截" };
        }),
        read_file: tool("read_file", async () => ({ ok: true, output: "read", exitCode: 0 })),
        grep: tool("grep", async () => ({ ok: true, output: "grep", exitCode: 0 })),
      },
    });

    const summary = summaries(events)[0]!;
    expect(summary).toContain("最近命令：run_shell 未成功，未返回退出码。");
    expect(summary).not.toContain("ok=true");
    expect(summary).not.toContain("ok=false");
    expect(summary).not.toContain("run_shell exitCode=0");
    expect(summary).not.toContain("最近命令：read_file");
    expect(summary).not.toContain("最近命令：grep");
  });

  it("最后一条 shell 超时优先于数值退出码", async () => {
    const root = await workspace();
    let shellRuns = 0;
    const { events } = await run({
      workspace: root,
      maxSteps: 2,
      userMessage: "说明当前状态。",
      output: (round) => call("shell-" + String(round), "run_shell", { command: "sleep" }),
      tools: {
        run_shell: tool("run_shell", async () => {
          shellRuns += 1;
          return shellRuns === 1
            ? { ok: true, output: "ok", exitCode: 0, timedOut: false }
            : { ok: false, output: "timeout", exitCode: 124, timedOut: true };
        }),
      },
    });

    const summary = summaries(events)[0]!;
    expect(summary).toContain("最近命令：run_shell 超时，exitCode=124。");
    expect(summary).not.toContain("run_shell exitCode=0");
  });
});
