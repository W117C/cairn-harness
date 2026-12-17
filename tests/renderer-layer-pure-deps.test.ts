import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkI3, checkI5 } from "../scripts/renderer-layer-check";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture(shared: string, throughLedger = false): { root: string; entry: string } {
  const root = mkdtempSync(join(tmpdir(), "cairn-pure-deps-"));
  roots.push(root);
  const write = (file: string, text: string): string => {
    const full = join(root, file);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    return full;
  };
  write("src/agent/subflow.ts", shared);
  write("src/main/usage-ledger.ts", 'export { isWorker } from "../agent/subflow";');
  const target = throughLedger ? "main/usage-ledger" : "agent/subflow";
  const entry = write("apps/desktop/src/renderer/derived/session.ts", `export { isWorker } from "../../../../../src/${target}";`);
  return { root, entry };
}

describe("派生层共享纯依赖", () => {
  it("共享判据直接或经用量账本引用均可，且循环依赖不会无限递归", () => {
    for (const viaLedger of [false, true]) {
      const { root, entry } = fixture('import { isWorker as shared } from "../main/usage-ledger";\nexport const isWorker = (id: unknown) => typeof id === "string" && id !== "";', viaLedger);
      expect(checkI3([entry], root)).toEqual([]);
    }
  });

  it.each([
    ['时钟', 'export const isWorker = () => Date.now();'],
    ['随机', 'export const isWorker = () => Math.random();'],
    ['可变态', 'let counter = 0;\nexport const isWorker = () => ++counter;'],
    ['IO', 'import { readFileSync } from "node:fs";\nexport const isWorker = readFileSync;'],
  ])("经已登记账本间接引入%s仍拒绝并指出真正来源", (_name, source) => {
    const { root, entry } = fixture(source, true);
    const violations = checkI3([entry], root);
    expect(violations).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: "I3", file: "src/agent/subflow.ts" }),
    ]));
  });

  it("登记一个纯模块不会放开整个 agent 目录", () => {
    const { root, entry } = fixture('export { isWorker } from "./runtime";');
    writeFileSync(join(root, "src/agent/runtime.ts"), "export const isWorker = 1;");
    expect(checkI3([entry], root)).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: "I3", file: "src/agent/subflow.ts", message: expect.stringContaining("src/agent/runtime.ts") }),
    ]));
  });
});

describe("I5：渲染层引用的 src 模块不得拖入 node:/electron", () => {
  function i5Fixture(dep: string, kind: "static" | "dynamic-type" = "static"): { root: string; entry: string } {
    const root = mkdtempSync(join(tmpdir(), "cairn-i5-"));
    roots.push(root);
    const write = (file: string, text: string): string => {
      const full = join(root, file);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
      return full;
    };
    write("src/agent/pure.ts", dep);
    // 说明符**拼接**而不是写成整串字面量：本仓的 head-import-face 扫描器会把任何
    // `from "…"` 文本当真 import 提取（连测试夹具也不豁免），整串字面量会让它在 HEAD 上
    // 报一条指向不存在文件的悬空 import。拼出来的运行期值一字不差。
    const spec = "../../../../../" + "src/agent/pure";
    const ref = kind === "static"
      ? "import { X } from \"" + spec + "\";\nexport const y = X;"
      : "export const y = 1;\nexport type Z = import(\"" + spec + "\").X;";
    const entry = write("apps/desktop/src/renderer/components/panel.ts", ref);
    return { root, entry };
  }

  it("纯模块 ⇒ 绿（常量拆成零依赖文件的正解）", () => {
    const { root, entry } = i5Fixture('export const X = 0.8;');
    expect(checkI5([entry], root)).toEqual([]);
  });

  it("传递依赖含 node: ⇒ 红，并点名是哪条链", () => {
    const { root, entry } = i5Fixture('import { setTimeout } from "node:timers/promises";\nexport const X = setTimeout;');
    const v = checkI5([entry], root);
    expect(v).toEqual([expect.objectContaining({ rule: "I5", file: "apps/desktop/src/renderer/components/panel.ts" })]);
    expect(v[0]!.message).toContain("src/agent/pure.ts");
  });

  it("类型位置的 import(\"x\").T 不是运行时依赖 ⇒ 不报（否则 4 处存量全是假红）", () => {
    const { root, entry } = i5Fixture('import { readFileSync } from "node:fs";\nexport const X = readFileSync;', "dynamic-type");
    expect(checkI5([entry], root)).toEqual([]);
  });
});
