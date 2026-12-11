import { describe, expect, it } from "vitest";
import { WindowWorkspaceContext } from "../src/main/window-workspace-context";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe("窗口工作区归属", () => {
  it("新窗口没有上下文；隐式文件操作必须拒绝", () => {
    const context = new WindowWorkspaceContext(async (path) => path);
    context.run({}, () => {
      expect(context.current()).toBeNull();
      expect(() => context.require()).toThrow("工作区未知");
    });
    expect(() => context.require()).toThrow("工作区未知");
  });

  it("弹窗继承调用窗口的快照，主窗切换或清空不影响弹窗", async () => {
    const context = new WindowWorkspaceContext(async (path) => path);
    const main = {}, popup = {};
    await context.run(main, () => context.select("A"));
    context.run(main, () => context.inherit(popup));
    await context.run(main, () => context.select("B"));
    expect(context.run(popup, () => context.require())).toBe("A");
    await context.run(main, () => context.select(""));
    expect(context.run(main, () => context.current())).toBeNull();
    expect(context.run(popup, () => context.require())).toBe("A");
  });

  it("并行 IPC 跨 await 仍属于各自窗口，且使用调用时的工作区", async () => {
    const context = new WindowWorkspaceContext(async (path) => path);
    const a = {}, b = {}, finish = deferred<void>();
    await context.run(a, () => context.select("A"));
    await context.run(b, () => context.select("B"));
    const reads = [a, b].map((owner) => context.run(owner, async () => {
      await finish.promise;
      return context.require();
    }));
    await context.run(a, () => context.select("A2"));
    finish.resolve();
    expect(await Promise.all(reads)).toEqual(["A", "B"]);
    expect(context.run(a, () => context.require())).toBe("A2");
  });

  it("较早的慢校验不能覆盖较新的选择", async () => {
    const slow = deferred<string | null>();
    const context = new WindowWorkspaceContext(async (path) => path === "slow" ? slow.promise : path);
    const owner = {};
    const old = context.run(owner, () => context.select("slow"));
    await context.run(owner, () => context.select("new"));
    slow.resolve("old");
    expect((await old).ok).toBe(false);
    expect(context.run(owner, () => context.require())).toBe("new");
  });

  it("清空也使未完成的校验失效", async () => {
    const slow = deferred<string | null>();
    const context = new WindowWorkspaceContext(() => slow.promise);
    const owner = {};
    const old = context.run(owner, () => context.select("A"));
    await context.run(owner, () => context.select(""));
    slow.resolve("A");
    expect((await old).ok).toBe(false);
    expect(context.run(owner, () => context.current())).toBeNull();
  });

  it("拒绝未登记路径，保留窗口原选择", async () => {
    const context = new WindowWorkspaceContext(async (path) => path === "A" ? path : null);
    const owner = {};
    await context.run(owner, () => context.select("A"));
    expect((await context.run(owner, () => context.select("/"))).ok).toBe(false);
    expect(context.run(owner, () => context.require())).toBe("A");
  });

  // 2026-12-03 验收复现：select 只改 entry.workspace，run() 入栈的 call.workspace 仍是旧值。
  // 同一 invocation 里的 setWorkspaceContext 成功分支因此读到旧快照（首开装空、切 B 装 A）。
  it("同一 run 里首开 select A 后 current()=A", async () => {
    const context = new WindowWorkspaceContext(async (path) => path);
    const owner = {};
    await context.run(owner, async () => {
      expect((await context.select("A")).ok).toBe(true);
      expect(context.current()).toBe("A");
    });
  });

  it("同一 run 里 select A→B 后 current()=B", async () => {
    const context = new WindowWorkspaceContext(async (path) => path);
    const owner = {};
    await context.run(owner, async () => {
      await context.select("A");
      expect((await context.select("B")).ok).toBe(true);
      expect(context.current()).toBe("B");
    });
  });

  it("同一 run 里 select(\"\") 后 current()=null", async () => {
    const context = new WindowWorkspaceContext(async (path) => path);
    const owner = {};
    await context.run(owner, async () => {
      await context.select("A");
      expect((await context.select("")).ok).toBe(true);
      expect(context.current()).toBeNull();
    });
  });

  it("失败 select 不改当前快照", async () => {
    const context = new WindowWorkspaceContext(async (path) => path === "A" ? path : null);
    const owner = {};
    await context.run(owner, async () => {
      await context.select("A");
      expect((await context.select("/bad")).ok).toBe(false);
      expect(context.current()).toBe("A");
    });
  });

  it("跨两次 run：第二次入栈读到 A 后 select(\"\") 立即清空，下一次 run 仍 null", async () => {
    const context = new WindowWorkspaceContext(async (path) => path);
    const owner = {};
    await context.run(owner, () => context.select("A"));
    const second = await context.run(owner, async () => {
      const atEntry = context.current();
      const cleared = await context.select("");
      return { atEntry, cleared, after: context.current() };
    });
    expect(second.atEntry).toBe("A");
    expect(second.cleared.ok).toBe(true);
    expect(second.after).toBeNull();
    expect(context.run(owner, () => context.current())).toBeNull();
  });

  it("跨两次 run：失败 select 保留 A，随后 select(\"\") 清空，下一次 run 仍 null", async () => {
    const context = new WindowWorkspaceContext(async (path) => path === "A" ? path : null);
    const owner = {};
    await context.run(owner, () => context.select("A"));
    const second = await context.run(owner, async () => {
      const bad = await context.select("/bad");
      const afterBad = context.current();
      const cleared = await context.select("");
      return { bad, afterBad, cleared, after: context.current() };
    });
    expect(second.bad.ok).toBe(false);
    expect(second.afterBad).toBe("A");
    expect(second.cleared.ok).toBe(true);
    expect(second.after).toBeNull();
    expect(context.run(owner, () => context.current())).toBeNull();
  });

  it("过期 select 不改当前快照：老调用仍 null，成功的新调用仍 new", async () => {
    const slow = deferred<string | null>();
    const context = new WindowWorkspaceContext(async (path) => path === "slow" ? slow.promise : path);
    const owner = {};

    const old = await context.run(owner, async () => {
      const pending = context.select("slow"); // 本调用入栈时快照为 null
      const fresh = await context.run(owner, async () => {
        const selected = await context.select("new");
        return { selected, current: context.current() };
      });
      slow.resolve("old");
      const stale = await pending;
      return { fresh, stale, current: context.current() };
    });

    expect(old.fresh.selected.ok).toBe(true);
    expect(old.fresh.current).toBe("new");
    expect(old.stale.ok).toBe(false);
    expect(old.current).toBeNull();
    // 失败的老 select 也没污染窗口的当前值。
    expect(context.run(owner, () => context.current())).toBe("new");
  });

  it("关窗使未完成的校验失效，不把旧工作区复活", async () => {
    const slow = deferred<string | null>();
    const context = new WindowWorkspaceContext(() => slow.promise);
    const owner = {};
    const old = context.run(owner, () => context.select("A"));
    context.forget(owner);
    slow.resolve("A");
    expect((await old).ok).toBe(false);
    expect(context.run(owner, () => context.current())).toBeNull();
  });
});
