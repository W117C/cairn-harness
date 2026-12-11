import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { closeAllEventLogs, createEventLog, replay } from "../src/events";

type Hold = { path: string; reached: () => void; resume: Promise<void> };
type Pause = Hold & { point: "open" | "close" };
type ShortWrite = Hold & { point: "record" | "delimiter" };
const pending = vi.hoisted(() => ({
  pause: undefined as Pause | undefined,
  short: undefined as ShortWrite | undefined,
}));

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args);
      const short = pending.short;
      if (short?.path === args[0]) {
        pending.short = undefined;
        const write = handle.write.bind(handle);
        let armed = true;
        handle.write = (async (data: string | Uint8Array, ...options: unknown[]) => {
          if (!armed) return Reflect.apply(write, handle, [data, ...options]);
          armed = false;
          const bytes = Buffer.from(data);
          const { bytesWritten } = await write(bytes.subarray(0, short.point === "record" ? 12 : -1));
          short.reached();
          await short.resume;
          return { bytesWritten, buffer: data };
        }) as typeof handle.write;
      }
      const pause = pending.pause;
      if (pause === undefined || args[0] !== pause.path) return handle;
      pending.pause = undefined;
      if (pause.point === "open") {
        pause.reached();
        await pause.resume;
      } else {
        const close = handle.close.bind(handle);
        handle.close = async () => {
          pause.reached();
          await pause.resume;
          await close();
        };
      }
      return handle;
    },
  };
});

let dir: string;
afterEach(async () => {
  pending.pause = undefined;
  pending.short = undefined;
  await closeAllEventLogs();
  if (dir) await rm(dir, { recursive: true, force: true });
});

it.each(["open", "close"] as const)("一个写入方在另一个验证句柄（%s）时关闭，追加仍只落一次", async (point) => {
  dir = await mkdtemp(join(tmpdir(), "cairn-event-handle-race-"));
  const path = join(dir, "session.jsonl");
  const firstLog = createEventLog(path);
  const first = { type: "user_message" as const, content: "first" };
  const second = { type: "user_message" as const, content: "second" };
  await firstLog.append(first);

  let notify!: () => void;
  let resume!: () => void;
  const reached = new Promise<void>((resolve) => { notify = resolve; });
  const allowed = new Promise<void>((resolve) => { resume = resolve; });
  pending.pause = { path, point, reached: notify, resume: allowed };
  const write = createEventLog(path).append(second).then(() => undefined, (error: unknown) => error);
  try {
    await Promise.race([reached, write.then(() => { throw new Error("handle probe did not pause"); })]);
    await firstLog.close?.();
    resume();
    expect(await write).toBeUndefined();
    expect(await replay(path)).toEqual([first, second]);
  } finally {
    resume();
    await write;
  }
});

it.each(["record", "delimiter"] as const)("短写发生在 %s 时拒绝回执，后续追加仍可按行重放", async (point) => {
  dir = await mkdtemp(join(tmpdir(), "cairn-event-short-write-"));
  const path = join(dir, "session.jsonl");
  const before = { type: "user_message" as const, content: "已保存" };
  const partial = { type: "user_message" as const, content: "一次未完整写入的消息" };
  const after = { type: "user_message" as const, content: "继续保存" };
  await writeFile(path, JSON.stringify(before) + "\n");

  let notify!: () => void;
  let resume!: () => void;
  const reached = new Promise<void>((resolve) => { notify = resolve; });
  const allowed = new Promise<void>((resolve) => { resume = resolve; });
  pending.short = { path, point, reached: notify, resume: allowed };
  const first = createEventLog(path).append(partial).then(() => null, (error: unknown) => error);
  let next: Promise<void> | undefined;
  try {
    await Promise.race([reached, first.then(() => { throw new Error("short write did not reach the disk"); })]);
    next = createEventLog(path).append(after);
    resume();
    expect(await first).toEqual(expect.objectContaining({ message: expect.stringContaining("未完整写入") }));
    await next;
    expect(await replay(path)).toEqual(point === "record" ? [before, after] : [before, partial, after]);
  } finally {
    resume();
    await Promise.allSettled([first, next]);
  }
});
