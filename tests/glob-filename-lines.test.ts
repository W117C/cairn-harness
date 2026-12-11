import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { glob } from "../src/tools/glob";

it.skipIf(process.platform === "win32")("keeps a filename containing a line break as one path", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "cairn-glob-path-"));
  const paths = ["normal.md", "release\nnotes.md"];
  try {
    await Promise.all(paths.map((path) => writeFile(join(workspace, path), "")));
    const result = await glob.run({ pattern: "**/*.md" }, { workspace });
    expect(result.ok).toBe(true);
    expect(result.output).toEqual(JSON.stringify(paths));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
