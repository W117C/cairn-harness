// 工作树入口置灰 + 非 git 失败人话化（2026-12-06 验收小修 4）。
//
// 业主原话：项目下拉里「工作树」要改为「在隔离工作树中运行」并加说明；
// 不是 git 仓库时置灰并写「此项目不是 git 仓库」，不要点了才报错（git 英文 fatal 直出）。
import { describe, expect, it } from "vitest";
import { isGitRepository } from "../../../src/agent/worktree";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function tmpGitDir(withGit: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-wt-"));
  if (withGit) execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

describe("isGitRepository", () => {
  it("普通文件夹返回 false", async () => {
    const dir = tmpGitDir(false);
    try { expect(await isGitRepository(dir)).toBe(false); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("git 仓库返回 true", async () => {
    const dir = tmpGitDir(true);
    try { expect(await isGitRepository(dir)).toBe(true); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("入口源码契约（置灰 + 人话 banner）", () => {
  it("工作树控件在非 git 时置灰并带说明", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/renderer/components/composer/ComposerWorkspaceControls.tsx", import.meta.url), "utf8");
    expect(src).toContain("gitRepo === false");
    expect(src).toContain("disabled={props.disabled || props.gitRepo === false}");
    expect(src).toContain("STR.composer.worktreeNotGitHint");
  });
  it("文案：入口名是「在隔离工作树中运行」，非 git 时明说原因", async () => {
    const { readFileSync } = await import("node:fs");
    const zh = readFileSync(new URL("../src/renderer/strings-composer.ts", import.meta.url), "utf8");
    expect(zh).toContain('worktree: "在隔离工作树中运行"');
    expect(zh).toContain('worktreeNotGit: "此项目不是 git 仓库"');
    expect(zh).toContain('worktreeCreateFailedTitle: "无法创建隔离工作树"');
  });
  it("非 git 失败走结构化横幅：原文进 detail，不直出", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/renderer/state/sessions.ts", import.meta.url), "utf8");
    expect(src).toContain("looksNotGit");
    expect(src).toContain("detail: rawError");
    expect(src).toContain("worktreeCreateFailedTitle");
  });
});
