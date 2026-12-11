import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SettingsStore } from "../src/main/settings";

it("保存一项设置时保留另一入口刚写入的设置", async () => {
  const root = await mkdtemp(join(tmpdir(), "cairn-settings-fresh-"));
  const path = join(root, "settings.json");
  try {
    await writeFile(path, JSON.stringify({ theme: "light", mode: "default", futureField: { value: 5 } }));
    const view = new SettingsStore(path);
    const other = new SettingsStore(path);
    expect((await view.get()).theme).toBe("light");

    await other.set({ theme: "dark", mode: "read-only" });
    const saved = await view.set({ locale: "en-US", layout: { width: 42 } });
    expect(saved).toMatchObject({ theme: "dark", locale: "en-US", mode: "read-only", layout: { width: 42 } });
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
      theme: "dark", locale: "en-US", mode: "read-only", layout: { width: 42 }, futureField: { value: 5 },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
