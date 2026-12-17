// 配置热加载（动态配置的「生效可见」那一半）的 vitest 判卷。
//
// 判的是三件事，而不是「有没有一个 watch 调用」：
//   ① 一次真正改变了值的写 ⇒ 订阅者收到 `{changed: [...]}`，且读到的新值已经生效；
//   ② 一次没改变值的写（layout 每帧重写同一份）⇒ 不通知（订阅者不该被迫重做全量工作）；
//   ③ 订阅者抛错 ⇒ 不影响已落盘的写（写成功了就是成功了，不能因为通知失败回滚语义）。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { diffSettings, SettingsStore, type SettingsChange } from "../src/main/settings";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function freshStore(): Promise<{ store: SettingsStore; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), "cairn-settings-hot-"));
  roots.push(dir);
  const path = join(dir, "settings.json");
  return { store: new SettingsStore(path), path };
}

describe("配置热加载：变更可见", () => {
  it("真正改变值的写通知订阅者，且订阅者读到新值", async () => {
    const { store } = await freshStore();
    await store.get();
    const seen: SettingsChange[] = [];
    const off = store.subscribe((c) => {
      seen.push(c);
      // 订阅者读 store 必须已经看到新值（缓存更新排在通知之前）。
      expect(c.after.model).toBe("openai-standard");
    });
    await store.set({ model: "openai-standard" });
    off();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.changed).toContain("model");
    expect(seen[0]!.before.model).not.toBe("openai-standard");
    expect(seen[0]!.after.model).toBe("openai-standard");
  });

  it("没改变值的写不通知（layout 每帧重写同一份不该触发全量工作）", async () => {
    const { store } = await freshStore();
    await store.get();
    let calls = 0;
    const off = store.subscribe(() => { calls += 1; });
    await store.set({ layout: { width: 32 } });
    await store.set({ layout: { width: 32 } });
    off();
    expect(calls).toBe(0);
  });

  it("订阅者抛错不把已落盘的写变成失败", async () => {
    const { store, path } = await freshStore();
    await store.get();
    const off = store.subscribe(() => { throw new Error("订阅者自己的错"); });
    await expect(store.set({ model: "openai-standard" })).resolves.toMatchObject({ model: "openai-standard" });
    off();
    // 落盘仍然成功：重新读盘能拿到新值。
    const reread = new SettingsStore(path);
    expect((await reread.get()).model).toBe("openai-standard");
  });

  it("退订后不再收到通知", async () => {
    const { store } = await freshStore();
    await store.get();
    let calls = 0;
    const off = store.subscribe(() => { calls += 1; });
    off();
    await store.set({ model: "openai-standard" });
    expect(calls).toBe(0);
  });
});

describe("diffSettings：只报顶层键，按值比较", () => {
  it("对象字段按值比，引用变化但值相同不算变", async () => {
    const { store } = await freshStore();
    const before = await store.get();
    const after = { ...before, layout: { ...before.layout, open: { ...before.layout.open } } };
    expect(diffSettings(before, after)).toEqual([]);
  });

  it("改了嵌套值 ⇒ 报顶层键（不猜调用方关心多细）", async () => {
    const { store } = await freshStore();
    const before = await store.get();
    const after = { ...before, networkPermissions: { ...before.networkPermissions, publicReadAutoApprove: true } };
    expect(diffSettings(before, after)).toEqual(["networkPermissions"]);
  });

  it("多键变更按字母序返回（可复现）", async () => {
    const { store } = await freshStore();
    const before = await store.get();
    const after = { ...before, theme: "dark" as const, model: "openai-standard" };
    expect(diffSettings(before, after)).toEqual(["model", "theme"]);
  });
});
