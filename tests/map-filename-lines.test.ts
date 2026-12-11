import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { expect, it } from "vitest";
import { scanSourceFilesAll } from "../src/agent/map/build";

it.skipIf(process.platform === "win32")("包含换行的合法文件名仍作为一个文件进入地图", async () => {
  const root = await mkdtemp(join(tmpdir(), "cairn-map-filename-"));
  const name = "reading\nnotes.ts";
  try {
    await writeFile(join(root, name), "export function summarizeNotes() {}\n");
    expect((await scanSourceFilesAll(root)).map((file) => file.rel)).toEqual([name]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("相对工作区按调用方所在目录解析一次", async () => {
  const root = await mkdtemp(join(tmpdir(), "cairn-map-relative-"));
  try {
    const path = join(root, "notes.ts");
    await writeFile(path, "export function summarizeNotes() {}");
    const files = await scanSourceFilesAll(relative(process.cwd(), root));
    expect(files.map((file) => [file.rel, file.abs])).toEqual([["notes.ts", path]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
