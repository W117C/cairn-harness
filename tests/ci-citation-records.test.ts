import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

const pack = readFileSync(new URL("../archive/git-citation-records-2026-11-01.pack", import.meta.url));
const manifest = JSON.parse(readFileSync(new URL("../archive/git-citation-records-2026-11-01.json", import.meta.url), "utf8")) as {
  packSha256: string; commits: string[];
};
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function repository(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-citation-records-"));
  dirs.push(dir);
  expect(spawnSync("git", ["init", "--quiet", dir]).status).toBe(0);
  return dir;
}

it("CI can recover the original citation identities in an empty object database", () => {
  expect(createHash("sha256").update(pack).digest("hex")).toBe(manifest.packSha256);
  expect(new Set(manifest.commits).size).toBe(27);
  const cwd = repository();
  const restored = spawnSync("git", ["unpack-objects"], { cwd, input: pack });
  expect(restored.status, restored.stderr.toString()).toBe(0);
  const objects = spawnSync("git", ["cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype)"], { cwd, encoding: "utf8" });
  expect(objects.status).toBe(0);
  expect(objects.stdout.trim().split("\n").sort()).toEqual(manifest.commits.map((sha) => sha + " commit").sort());
  for (const sha of manifest.commits) {
    const raw = spawnSync("git", ["cat-file", "commit", sha], { cwd });
    expect(raw.status).toBe(0);
    const identity = createHash("sha1").update(Buffer.from("commit " + String(raw.stdout.length) + "\0")).update(raw.stdout).digest("hex");
    expect(identity).toBe(sha);
  }
});

it("a damaged archive fails recovery instead of certifying missing records", () => {
  const broken = Buffer.from(pack);
  broken[broken.length - 1] = broken[broken.length - 1]! ^ 1;
  const result = spawnSync("git", ["unpack-objects"], { cwd: repository(), input: broken });
  expect(result.status).not.toBe(0);
});

/* 2026-12-01：第二份恢复件（`tool` 台账引的旧簇 25 笔）。
 *  它守的是**另一件事**：D-5 只问 `sha^{commit}` 解不解得开，所以这一份刻意只装 commit
 *  对象、不含 tree/blob（30KB）。判据因此不能照抄上一份的「对象库全集等于名单」——
 *  那份比的是全等，这里要比「名单逐条解得开、且对象库里没有名单外的 commit」。 */
const pack2 = readFileSync(new URL("../archive/git-citation-records-2026-12-01.pack", import.meta.url));
const manifest2 = JSON.parse(readFileSync(new URL("../archive/git-citation-records-2026-12-01.json", import.meta.url), "utf8")) as {
  packSha256: string; commits: string[];
};

it("第二份恢复件：25 笔旧簇 commit 在空对象库里逐条解得开，且不多装 tree/blob", () => {
  expect(createHash("sha256").update(pack2).digest("hex")).toBe(manifest2.packSha256);
  expect(manifest2.commits.length).toBe(25);
  expect(new Set(manifest2.commits).size).toBe(25);
  const cwd = repository();
  const restored = spawnSync("git", ["unpack-objects"], { cwd, input: pack2 });
  expect(restored.status, restored.stderr.toString()).toBe(0);
  // 只装 commit：混进 tree/blob 会让「恢复引用身份」变成「顺手恢复代码快照」，那是另一件事。
  const objects = spawnSync("git", ["cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype)"], { cwd, encoding: "utf8" });
  expect(objects.status).toBe(0);
  expect(objects.stdout.trim().split("\n").sort()).toEqual(manifest2.commits.map((sha) => sha + " commit").sort());
  // D-5 的真实问法：逐条 `^{commit}`。
  const probe = spawnSync("git", ["cat-file", "--batch-check=%(objecttype)"], {
    cwd, input: manifest2.commits.map((sha) => sha + "^{commit}").join("\n") + "\n", encoding: "utf8",
  });
  expect(probe.status).toBe(0);
  expect(probe.stdout.trim().split("\n")).toEqual(manifest2.commits.map(() => "commit"));
});
