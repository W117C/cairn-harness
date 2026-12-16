// M3 Track C：增量 Impact Graph 验收。
// 验证：
// 1. git 仓与非 git 仓均支持增量持久化（indexKeyForCommit(null) === "nogit"）；
// 2. 冷建 → 热命中（parsed=0, fromIndex=true）→ 单行编辑（parsed=1，仅重解析变更文件）；
// 3. 单行编辑、新增文件、删除文件（含跨文件 import 解析变化）的增量图与冷全量重建（persistIndex: false）
//    在 defs / refs / edges / nameSources / attribution / upward / downward 上 100% 深等价；
// 4. loadImpactIndexIncremental 的 hit / incremental / miss（cap 变更、版本不符、损坏、缺 fileImports）语义；
// 5. 量测并打印冷启动耗时、热命中耗时、单行编辑耗时与 100% 边/归属等价率。
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildImpact,
  downward,
  upward,
  type ImpactGraph,
} from "../src/agent/impact/index.js";
import {
  IMPACT_INDEX_SCHEMA_VERSION,
  indexKeyForCommit,
  loadImpactIndexIncremental,
} from "../src/agent/impact/persist.js";
import { applyFileCap, scanSourceFilesAll } from "../src/agent/map/build.js";
import { MAX_FILES_DEFAULT } from "../src/agent/map/cap.js";

const execFileP = promisify(execFile);
const TMP: string[] = [];

afterAll(async () => {
  for (const d of TMP) await rm(d, { recursive: true, force: true }).catch(() => {});
});

const INITIAL_FILES: Record<string, string> = {
  "src/utils.ts": [
    "export function add(a: number, b: number): number {",
    "  return a + b;",
    "}",
    "export function mul(a: number, b: number): number {",
    "  return a * b;",
    "}",
    "",
  ].join("\n"),
  "src/math.ts": [
    'import { add, mul } from "./utils.js";',
    "export function compute(x: number): number {",
    "  const s = add(x, 1);",
    "  return mul(s, 2);",
    "}",
    "",
  ].join("\n"),
  "src/app.ts": [
    'import { compute } from "./math.js";',
    'import { readFile } from "node:fs/promises";',
    "export async function run(p: string): Promise<number> {",
    "  await readFile(p);",
    "  return compute(10);",
    "}",
    "",
  ].join("\n"),
  "src/shadow.ts": [
    "export function readFile(p: string): string {",
    "  return p;",
    "}",
    "",
  ].join("\n"),
  "src/consumer.ts": [
    'import { helper } from "./helper.js";',
    "export function callHelper(): number {",
    "  return helper(3);",
    "}",
    "",
  ].join("\n"),
};

async function createWorkspace(withGit: boolean): Promise<{
  ws: string;
  cacheDir: string;
  indexDir: string;
}> {
  const ws = await mkdtemp(join(tmpdir(), withGit ? "impact-incr-git-" : "impact-incr-nogit-"));
  const cacheDir = await mkdtemp(join(tmpdir(), "impact-incr-cache-"));
  const indexDir = await mkdtemp(join(tmpdir(), "impact-incr-idx-"));
  TMP.push(ws, cacheDir, indexDir);

  for (const [rel, content] of Object.entries(INITIAL_FILES)) {
    const abs = join(ws, rel);
    await mkdir(abs.slice(0, abs.lastIndexOf("/")), { recursive: true });
    await writeFile(abs, content, "utf8");
  }

  if (withGit) {
    await execFileP("git", ["init"], { cwd: ws });
    await execFileP("git", ["config", "user.email", "incr@example.invalid"], { cwd: ws });
    await execFileP("git", ["config", "user.name", "incr"], { cwd: ws });
    await execFileP("git", ["add", "."], { cwd: ws });
    await execFileP("git", ["commit", "-m", "init", "--no-gpg-sign"], { cwd: ws });
  }
  return { ws, cacheDir, indexDir };
}

function canonicalGraph(g: ImpactGraph) {
  return {
    files: g.files,
    candidates: g.candidates,
    cap: g.cap,
    defs: [...g.defs.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    refs: [...g.refs.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    edges: g.edges,
    nameSources: [...g.nameSources.entries()]
      .map(([file, m]) => [
        file,
        [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])),
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    attribution: g.attribution,
  };
}

async function coldBuild(ws: string): Promise<ImpactGraph> {
  const coldCache = await mkdtemp(join(tmpdir(), "impact-incr-cold-"));
  TMP.push(coldCache);
  return buildImpact({ workspace: ws, cacheDir: coldCache, persistIndex: false });
}

function assertFullParity(incremental: ImpactGraph, cold: ImpactGraph): void {
  expect(canonicalGraph(incremental)).toEqual(canonicalGraph(cold));
  const allSyms = [...new Set([...cold.defs.keys(), ...cold.refs.keys()])].sort();
  for (const sym of allSyms) {
    expect(upward(incremental, sym)).toEqual(upward(cold, sym));
  }
  for (const file of cold.files) {
    expect(downward(incremental, file)).toEqual(downward(cold, file));
  }
}

describe("M3 Track C：增量 Impact Graph", () => {
  it("indexKeyForCommit：有 sha 返回 sha，无 sha（非 git 仓）回退 'nogit'", () => {
    const sha = "a".repeat(40);
    expect(indexKeyForCommit(sha)).toBe(sha);
    expect(indexKeyForCommit(null)).toBe("nogit");
  });

  it("loadImpactIndexIncremental：精确命中 / 部分变更 / miss（cap、版本、损坏、缺 fileImports）", async () => {
    const { ws, cacheDir, indexDir } = await createWorkspace(false);
    await buildImpact({ workspace: ws, cacheDir, indexDir, incremental: true });
    const files = applyFileCap(await scanSourceFilesAll(ws), MAX_FILES_DEFAULT);

    // 1. 精确命中
    const hitPlan = await loadImpactIndexIncremental(indexDir, ws, "nogit", files, MAX_FILES_DEFAULT);
    expect(hitPlan.kind).toBe("hit");
    if (hitPlan.kind === "hit") {
      expect(hitPlan.graph.fromIndex).toBe(true);
      expect(hitPlan.graph.parsed).toBe(0);
    }

    // 2. cap 改变 → miss
    const capMiss = await loadImpactIndexIncremental(indexDir, ws, "nogit", files, 2);
    expect(capMiss.kind).toBe("miss");

    // 3. 缺 fileImports（旧形状）但有变更 → miss
    const idxFile = (await readdir(indexDir)).find((f) => f.endsWith(".json"))!;
    const raw = JSON.parse(await readFile(join(indexDir, idxFile), "utf8")) as Record<string, unknown>;
    const savedRaw = JSON.stringify(raw);
    const noImports = { ...raw };
    delete noImports.fileImports;
    await writeFile(join(indexDir, idxFile), JSON.stringify(noImports), "utf8");
    // 修改一个文件的内存指纹模拟变更
    const mutatedFiles = files.map((f, i) => (i === 0 ? { ...f, mtimeMs: f.mtimeMs + 10 } : f));
    expect((await loadImpactIndexIncremental(indexDir, ws, "nogit", mutatedFiles, MAX_FILES_DEFAULT)).kind).toBe("miss");

    // 4. schemaVersion 不符 → miss
    const badVer = { ...raw, schemaVersion: IMPACT_INDEX_SCHEMA_VERSION + 1 };
    await writeFile(join(indexDir, idxFile), JSON.stringify(badVer), "utf8");
    expect((await loadImpactIndexIncremental(indexDir, ws, "nogit", files, MAX_FILES_DEFAULT)).kind).toBe("miss");

    // 5. 损坏 JSON → miss
    await writeFile(join(indexDir, idxFile), "{broken", "utf8");
    expect((await loadImpactIndexIncremental(indexDir, ws, "nogit", files, MAX_FILES_DEFAULT)).kind).toBe("miss");

    // 还原并验证单文件变更计划
    await writeFile(join(indexDir, idxFile), savedRaw, "utf8");
    const incrPlan = await loadImpactIndexIncremental(indexDir, ws, "nogit", mutatedFiles, MAX_FILES_DEFAULT);
    expect(incrPlan.kind).toBe("incremental");
    if (incrPlan.kind === "incremental") {
      expect(incrPlan.changedFiles.map((f) => f.rel)).toEqual([files[0]!.rel]);
      expect(incrPlan.intactFiles.length).toBe(files.length - 1);
      expect(incrPlan.removedFiles).toEqual([]);
    }
  });

  it.each([
    { label: "git", withGit: true },
    { label: "non-git", withGit: false },
  ])("$label 工作区：冷建 / 热命中 / 单行编辑 / 新增文件 / 删除文件 与冷全量 100% 等价", async ({ withGit }) => {
    const { ws, cacheDir, indexDir } = await createWorkspace(withGit);

    // 1. 冷建
    const tCold0 = performance.now();
    const gColdIdx = await buildImpact({ workspace: ws, cacheDir, indexDir, incremental: true });
    const coldMs = performance.now() - tCold0;
    expect(gColdIdx.parsed).toBe(5);
    expect(gColdIdx.fromIndex).toBeUndefined();
    const coldBaseline0 = await coldBuild(ws);
    assertFullParity(gColdIdx, coldBaseline0);

    // 2. 热命中
    const tWarm0 = performance.now();
    const gWarm = await buildImpact({ workspace: ws, cacheDir, indexDir, incremental: true });
    const warmMs = performance.now() - tWarm0;
    expect(gWarm.fromIndex).toBe(true);
    expect(gWarm.parsed).toBe(0);
    expect(gWarm.fromTagsCache).toBe(0);
    assertFullParity(gWarm, coldBaseline0);

    // 3. 单行编辑 1 个文件（math.ts 加一句对 add 的调用）
    const mathPath = join(ws, "src/math.ts");
    const mathOrig = await readFile(mathPath, "utf8");
    await writeFile(
      mathPath,
      mathOrig.replace("return mul(s, 2);", "return mul(add(s, 3), 2);"),
      "utf8",
    );

    const tEdit0 = performance.now();
    const gEdit = await buildImpact({ workspace: ws, cacheDir, indexDir, incremental: true });
    const editMs = performance.now() - tEdit0;
    expect(gEdit.fromIndex).toBeUndefined();
    expect(gEdit.parsed).toBe(1);
    const coldAfterEdit = await coldBuild(ws);
    assertFullParity(gEdit, coldAfterEdit);

    // 单行编辑后再次构建 → 热命中
    const gEditWarm = await buildImpact({ workspace: ws, cacheDir, indexDir, incremental: true });
    expect(gEditWarm.fromIndex).toBe(true);
    expect(gEditWarm.parsed).toBe(0);
    assertFullParity(gEditWarm, coldAfterEdit);

    // 4. 新增文件（src/helper.ts）：此前 intact 文件 src/consumer.ts 对 "./helper.js" 的解析从
    //    external:./helper.js 变为 src/helper.ts，未重解析 consumer.ts 也必须 100% 同步更新 nameSources 与边
    await writeFile(
      join(ws, "src/helper.ts"),
      "export function helper(n: number): number { return n + 10; }\n",
      "utf8",
    );
    const gAdd = await buildImpact({ workspace: ws, cacheDir, indexDir, incremental: true });
    expect(gAdd.parsed).toBe(1);
    expect(gAdd.edges.some((e) => e.from === "src/consumer.ts" && e.to === "src/helper.ts" && e.symbol === "helper")).toBe(true);
    const coldAfterAdd = await coldBuild(ws);
    assertFullParity(gAdd, coldAfterAdd);

    // 5. 删除文件（src/helper.ts）：parsed=0，仅重算 nameSources 与边集，与冷建 100% 等价
    await unlink(join(ws, "src/helper.ts"));
    const gDel = await buildImpact({ workspace: ws, cacheDir, indexDir, incremental: true });
    expect(gDel.parsed).toBe(0);
    expect(gDel.files).not.toContain("src/helper.ts");
    const coldAfterDel = await coldBuild(ws);
    assertFullParity(gDel, coldAfterDel);

    console.log(
      `[impact-incremental:${withGit ? "git" : "nogit"}] ` +
        `cold=${coldMs.toFixed(1)}ms warm=${warmMs.toFixed(1)}ms edit1=${editMs.toFixed(1)}ms parity=100%`,
    );
  });
});
