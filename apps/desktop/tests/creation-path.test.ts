import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { moreDestinations } from "../src/renderer/components/AppRail";
import { STR } from "../src/renderer/strings";
import { readAppSurface } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("桌面创作路径", () => {
  it("首页 chip 改成可选的打开已有项目", () => {
    expect(STR.empty.pickProject).toBe("打开已有项目");
  });

  it("未写入偏好时默认普通模式，已写入的选择保持不变", () => {
    const surface = readAppSurface();
    expect(surface).toContain('if (saved === "code" || saved === "cairn") return saved');
    expect(surface).toContain('return "cairn"');
  });

  it("普通模式把插件放进更多，Code 模式仍把插件留在主栏", () => {
    expect(moreDestinations("cairn")).toEqual(["plugins", "memory", "automation"]);
    expect(moreDestinations("code")).toEqual(["memory", "automation"]);
    expect(readAppSurface()).toContain('if (mode === "code") primary.push("plugins")');
  });

  it("成功结束后按诊断决定是否自动预览，并给出拿走入口", () => {
    const surface = readAppSurface();
    expect(surface).toContain("useFinishedWork");
    expect(surface).toContain("WorkResultCard");
    expect(surface).toContain("projectDiagnose");
    expect(surface).toContain("STR.workResult.takeaway");
    expect(surface).toContain("runningKey.current !== key");
    expect(surface).toContain('outcome !== "ok"');
    expect(surface).toContain("activeWorkspaceRef.current !== viewing");
    expect(surface).toContain("fileCountRef.current");
    expect(readAppSurface()).toContain('key={props.workspace ?? "no-workspace"}');
  });

  it("未选目录时作品落到 CairnProjects，并把首条需求当作名字提示", () => {
    const main = read("../src/main/index.ts");
    expect(main).toContain("createDefaultWorkFolder");
    expect(main).toContain("workNameHint");
    expect(main).toContain("registeredDefaultWorks");
    expect(main).toContain("workspaceContext() ?? windowWorkspaces.peekTemp() ?? workspace");
    expect(main).toContain("workspaceContext() ?? resolveWorkspaceOrTemp()");
    expect(readAppSurface()).toContain("createSession(activeWorkspace ?? undefined, text)");
    const list = main.slice(main.indexOf("listSkills:"), main.indexOf("listSkills:") + 500);
    expect(list).toContain("resolveWorkspace()");
    expect(list).not.toContain("resolveWorkspaceOrTemp");
    expect(main).toContain("saveSearchSettings(resolveWorkTree(),");
    expect(main).toContain("getSearchSettings(resolveWorkTree())");
    expect(main).toContain("prepareCustomProvider(resolveWorkTree(),");
    expect(main).toContain("loadCustomProviders(resolveWorkTree())");
    expect(main).toContain("handleIdleTaskList(resolveWorkTree())");
    expect(main).toContain("handleIdleTaskEnqueue(raw, resolveWorkTree())");
    expect(main).toContain("handleIdleTaskUpdate(id, action, resolveWorkTree())");
    expect(main).toContain("renameEmptyDefaultWork");
    expect(main).toContain("createdDefaultPath(target)");
    expect(main).toContain("item.path === canonical || item.path === path");
    expect(main).toContain("windowWorkspaces.live()");
    expect(main).toContain("stillOnRenamedWork");
    expect(main).toContain("readPendingDefaultWork(pendingDefaultWorkFile)");
    expect(main).toContain("writePendingDefaultWork(pendingDefaultWorkFile, null)");
    expect(main).toContain("releaseDefaultWork(wc);");
    expect(main).toContain("claimDefaultWork(win.webContents, inheritedDefault);");
    expect(main).toContain("previousWorkspace: beforeRename");
  });

  it("导出先过已知工作区门，再保存 zip 或 DMG", () => {
    const main = read("../src/main/index.ts");
    const i = main.indexOf("projectExport:");
    const fn = main.slice(i, i + 1100);
    expect(fn).toContain("exportWorkArchive");
    expect(fn).toContain("decideWorkExport");
    expect(fn).toContain("showSaveDialog");
    expect(fn.indexOf("decideWorkExport")).toBeLessThan(fn.indexOf("showSaveDialog"));
  });

  it("普通模式隐藏 token 环、终端和 CLI 续跑", () => {
    const surface = readAppSurface();
    expect(surface).toContain('props.desktopMode !== "cairn" && <UsageMeter');
    expect(surface).toContain('kind !== "terminal"');
    expect(surface).toContain("hideDevMenu");
  });
});
