import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultWorkFolder, defaultWorkIsEmpty, renameDefaultWorkFolder, workNameFromPrompt } from "../src/main/default-work";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("workNameFromPrompt", () => {
  it("用首行需求做名字，并去掉路径非法字符", () => {
    expect(workNameFromPrompt("做一张介绍页\n第二行不要")).toBe("做一张介绍页");
    expect(workNameFromPrompt("a/b:c")).toBe("a b c");
  });

  it("空需求回落到带日期的作品名", () => {
    expect(workNameFromPrompt("   ", new Date("2026-12-23T10:00:00Z"))).toBe("作品 2026-12-23");
  });
});

describe("createDefaultWorkFolder", () => {
  it("落在 ~/CairnProjects，重名加序号", () => {
    const home = mkdtempSync(join(tmpdir(), "cairn-home-"));
    dirs.push(home);
    const first = createDefaultWorkFolder("介绍页", home);
    const second = createDefaultWorkFolder("介绍页", home);
    expect(first.path).toBe(join(home, "CairnProjects", "介绍页"));
    expect(second.path).toBe(join(home, "CairnProjects", "介绍页 2"));
    expect(existsSync(first.path)).toBe(true);
    expect(existsSync(second.path)).toBe(true);
  });

  it("空作品可改成首条需求名，非空目录保持原名", () => {
    const home = mkdtempSync(join(tmpdir(), "cairn-home-"));
    dirs.push(home);
    const made = createDefaultWorkFolder(undefined, home, new Date("2026-12-23T10:00:00Z"));
    expect(defaultWorkIsEmpty(made.path)).toBe(true);
    const renamed = renameDefaultWorkFolder(made.path, "介绍页", home);
    expect(renamed.path).toBe(join(home, "CairnProjects", "介绍页"));
    expect(existsSync(made.path)).toBe(false);
    expect(defaultWorkIsEmpty(renamed.path)).toBe(true);
  });
});
