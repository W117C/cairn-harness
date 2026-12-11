import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { glob } from "../src/tools/glob";
import { grep } from "../src/tools/grep";

vi.mock("node:child_process", async (original) => {
  const module = await original<typeof import("node:child_process")>();
  return { ...module, spawn: vi.fn(module.spawn) };
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.mocked(spawn).mockReset();
});

function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
  });
  vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  return child;
}

it.each([grep, glob])("$name 输出超限时立即清掉看门定时器", async (tool) => {
  vi.useFakeTimers();
  const child = fakeChild();
  const run = tool.run({ pattern: "notes" }, { workspace: process.cwd() });
  const failure = expect(run).rejects.toThrow(/输出超过 32MB 上限/);
  child.stdout.emit("data", "a".repeat(32 * 1024 * 1024 + 1));
  child.emit("close", null);
  await failure;
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(vi.getTimerCount()).toBe(0);
});

it.each([grep, glob])("$name 会取消仍在搜索的子进程", async (tool) => {
  vi.useFakeTimers();
  const child = fakeChild();
  const controller = new AbortController();
  const run = tool.run({ pattern: "notes" }, { workspace: process.cwd(), signal: controller.signal });
  const finished = run.catch((error: unknown) => error);
  controller.abort();
  child.emit("close", 0);
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(await finished).toMatchObject({ name: "AbortError" });
  expect(vi.getTimerCount()).toBe(0);
});
