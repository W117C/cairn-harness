import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readPendingDefaultWork, writePendingDefaultWork } from "../src/main/pending-default-work";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("pending default work", () => {
  it("只接 CairnProjects 里还在的目录，坏记录和根外路径都丢掉", () => {
    const home = mkdtempSync(join(tmpdir(), "cairn-pending-"));
    dirs.push(home);
    const file = join(home, "pending-default-work.json");
    const work = join(home, "CairnProjects", "作品 2026-12-23");
    mkdirSync(work, { recursive: true });

    writePendingDefaultWork(file, { path: work, name: "作品 2026-12-23" });
    expect(readPendingDefaultWork(file, home)).toEqual({ path: work, name: "作品 2026-12-23" });

    writeFileSync(file, JSON.stringify({ path: join(home, "elsewhere"), name: "外面" }));
    mkdirSync(join(home, "elsewhere"));
    expect(readPendingDefaultWork(file, home)).toBeNull();

    writePendingDefaultWork(file, null);
    expect(readPendingDefaultWork(file, home)).toBeNull();
  });
});
