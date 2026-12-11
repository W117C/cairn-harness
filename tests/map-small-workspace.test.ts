import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scanSourceFilesAll } from "../src/agent/map/build";

vi.mock("node:child_process", async (original) => {
  const module = await original<typeof import("node:child_process")>();
  return { ...module, spawn: vi.fn(module.spawn) };
});

it("小工作区无源码时不启动文件搜索，新增源码后立即纳入候选", async () => {
  const root = await mkdtemp(join(tmpdir(), "cairn-small-map-"));
  const docs = join(root, "reading");
  try {
    await mkdir(docs);
    await writeFile(join(docs, "notes.md"), "Meeting notes.");
    expect(await scanSourceFilesAll(root)).toEqual([]);
    expect(vi.mocked(spawn)).not.toHaveBeenCalled();

    await writeFile(join(docs, "notes.ts"), "export function summarizeNotes() {}");
    expect((await scanSourceFilesAll(root)).map((file) => file.rel)).toEqual(["reading/notes.ts"]);
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
