import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readWorkspaceConfig, writeWorkspaceConfig } from "../src/workspace-config";

describe("工作区配置的读写", () => {
  let workspace: string;
  let path: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "workspace-config-test-"));
    path = join(workspace, ".agent", "config.json");
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it("首次读取为空，更新已有配置时保留无关字段", async () => {
    expect(await readWorkspaceConfig(workspace)).toEqual({ root: {}, error: null, path });
    const original = { verify: { test: "pnpm test" }, theme: "dark" };
    expect(await writeWorkspaceConfig(workspace, () => original)).toEqual({ ok: true, root: original });

    const next = { ...original, theme: "light" };
    expect(await writeWorkspaceConfig(workspace, (root) => ({ ...root, theme: "light" }))).toEqual({ ok: true, root: next });
    expect(await readWorkspaceConfig(workspace)).toEqual({ root: next, error: null, path });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(next);
  });

  it.each([
    ["{broken", "JSON 损坏"],
    ["[]", "须是 JSON 对象"],
  ])("配置为 %s 时报告错误并保留原始文件", async (raw, message) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, raw, "utf8");
    const read = await readWorkspaceConfig(workspace);
    expect(read).toEqual({ root: {}, path, error: expect.stringContaining(message) });

    const update = vi.fn(() => ({ theme: "light" }));
    expect(await writeWorkspaceConfig(workspace, update)).toEqual({ ok: false, error: read.error });
    expect(update).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe(raw);
  });
});
