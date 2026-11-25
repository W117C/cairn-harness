import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/events";

const control = vi.hoisted(() => {
  let release!: () => void;
  let entered!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const firstEntered = new Promise<void>((resolve) => { entered = resolve; });
  return { wait, release, entered, firstEntered, blocked: false, appended: [] as string[] };
});

vi.mock("../src/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/events")>();
  return {
    ...actual,
    createEventLog(path: string) {
      const log = actual.createEventLog(path);
      return {
        ...log,
        async append(event: AgentEvent) {
          if (event.type === "goal_set" && !control.blocked) {
            control.blocked = true;
            control.entered();
            await control.wait;
          }
          await log.append(event);
          if (event.type === "goal_set") control.appended.push(event.objective);
        },
      };
    },
  };
});

import { handleGoalSet, setGoalHandlerDeps } from "../src/main/goal-handlers";
import { replay } from "../src/events";
import { pathOf } from "../src/main/sessions";

let root = "";
afterEach(async () => {
  if (root !== "") await rm(root, { recursive: true, force: true });
});

it("同一会话的 goal_set 读校验写在锁内串行，不能被并发替换插队", async () => {
  root = await mkdtemp(join(tmpdir(), "goal-control-lock-"));
  const sessions = join(root, "sessions");
  await mkdir(sessions, { recursive: true });
  setGoalHandlerDeps({ onEvent: () => undefined, budgetPriceKeyOf: () => "" });
  const req = { sessionId: "s-race", sessionsRoot: sessions };
  const first = handleGoalSet({ ...req, objective: "first", maxTurns: 4 });
  await control.firstEntered;
  const second = handleGoalSet({ ...req, objective: "second", maxTurns: 4 });
  try {
    // 第一个已停在 append 入口；给第二个足够的异步 I/O 机会。若锁缺席，它此刻会插到前面。
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(control.appended).toEqual([]);
  } finally {
    control.release();
  }
  expect((await first).ok).toBe(true);
  expect((await second).ok).toBe(true);
  expect(control.appended).toEqual(["first", "second"]);
  const goals = (await replay(pathOf(sessions, "s-race"))).filter((e) => e.type === "goal_set");
  expect(goals.map((e) => e.objective)).toEqual(["first", "second"]);
});
