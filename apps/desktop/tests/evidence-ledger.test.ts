// 真机证据台账的判卷（2026-11-16 · 第 1304 页）：证据缺席时不许静默 skip。
//
// 背景：四支真机判卷在 `outputs/` 的读数缺席时把整组断言 `it.skipIf(!hasMeasured)` 掉。
// 「跳过 ≠ 通过」只写在注释里，而汇总行里一片 skip 的绿与真验过的绿同形——把证据文件删掉，
// 桌面套件仍然全绿，只是悄悄少验了一格。这些读数随仓库入库（tracked），缺席只可能是被删。
//
// 这一格钉四件事（缺一件，台账就会退化成第二份散文）：
//   ① 产物在盘上、探针也在盘上（缺哪个都红，并点名重跑命令）；
//   ② 消费者真的读这份文件（引号里的相对路径出现在判卷源里，不只是提示语）；
//   ③ 消费者复算保质期章（`staleEvidenceReason`）——旧读数不许冒充当前构建；
//   ④ 反向：tests/ 里出现的每一份 `outputs/` 读数都在台账里（第五支探针不许绕开这张表）。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ARCHIVED_EVIDENCE_LEDGER, EVIDENCE_LEDGER, STATIC_REFERENCE_REGISTRY, evidenceFile, legacyDesktopFile } from "./helpers/renderer-evidence";

const TESTS_DIR = fileURLToPath(new URL("./", import.meta.url));

type StaticReferenceRecord = { file: string; consumers: readonly string[] };
const EXPECTED_STATIC_REFERENCES: readonly StaticReferenceRecord[] = [
  {
    file: "outputs/claude-parity-reference-2026-11-24/reference-css.json",
    consumers: ["cds-pinned-baseline.test.ts"],
  },
  // official/home-geometry-en-light.png 注销（2026-11-29 整合）：随 P0 gitignored 抽取缓存
  // 丢失，无法复产；privacy-mask.test 对 raw 的依赖本就 skipIf 守护。重封新参考后按新语料登记。
  {
    file: "outputs/claude-parity-reference-2026-11-29/official-geometry.json",
    consumers: ["p2-evidence.test.ts"],
  },
  {
    file: "outputs/claude-parity-p2-reference-2026-11-27/reference-manifest.json",
    consumers: ["p2-reference-evidence.test.ts"],
  },
  {
    file: "outputs/claude-parity-p2-reference-2026-11-27/gaps.json",
    consumers: ["p2-reference-evidence.test.ts"],
  },
];
const staticReferences = STATIC_REFERENCE_REGISTRY;

describe("旧版归档完整性", () => {
  for (const record of ARCHIVED_EVIDENCE_LEDGER) {
    it(`${record.file} 保留读数、探针和检验入口`, () => {
      expect(existsSync(legacyDesktopFile(record.file)), record.file).toBe(true);
      expect(existsSync(legacyDesktopFile(record.producer)), record.producer).toBe(true);
      for (const consumer of record.consumers) {
        const source = readFileSync(join(TESTS_DIR, consumer), "utf8");
        expect(source).toContain(`legacyDesktopFile("${record.file}")`);
        expect(source).toContain("archivedEvidenceReason");
      }
    });
  }

  it("P1 隐私参考的几何台账仍能按归档路径读取", () => {
    const file = "outputs/claude-parity-p1-2026-11-25/reference-geometry.json";
    expect(existsSync(legacyDesktopFile(file))).toBe(true);
    expect(readFileSync(join(TESTS_DIR, "privacy-mask.test.ts"), "utf8")).toContain(`legacyDesktopFile("${file}")`);
  });
});

describe("静态参考台账：只豁免精确路径，且仍检查产物与真实消费者", () => {
  it("静态参考注册表是封闭精确集，不混入 renderer 测量证据", () => {
    expect(staticReferences?.slice().sort((a, b) => a.file.localeCompare(b.file))).toEqual(
      EXPECTED_STATIC_REFERENCES.slice().sort((a, b) => a.file.localeCompare(b.file)),
    );
    expect(EVIDENCE_LEDGER.map((record) => record.file)).not.toEqual(
      expect.arrayContaining(EXPECTED_STATIC_REFERENCES.map((record) => record.file)),
    );
  });

  for (const record of EXPECTED_STATIC_REFERENCES) {
    it(`${record.file}：静态参考存在且每个消费者真按路径读盘`, () => {
      expect(existsSync(evidenceFile(record.file)), `缺少静态参考 ${record.file} ⇒ 精确注册表失效`).toBe(true);
      expect(record.consumers.length, `${record.file} 没有真实消费者 ⇒ 不许豁免`).toBeGreaterThan(0);
      const rel = record.file.replace(/^outputs\//, "../outputs/");
      for (const consumer of record.consumers) {
        const src = readFileSync(join(TESTS_DIR, consumer), "utf8");
        expect(src, `${consumer} 没引用 ${record.file}`).toContain(record.file);
        expect(src.includes(`"${rel}"`), `${consumer} 没按 ${rel} 读盘`).toBe(true);
      }
    });
  }
});

describe("真机证据台账：产物、探针、消费者、保质期章四件齐", () => {
  it("台账非空（空表会让下面每条恒真）", () => {
    expect(EVIDENCE_LEDGER.length).toBeGreaterThanOrEqual(4);
  });

  for (const record of EVIDENCE_LEDGER) {
    it(`${record.file}：产物与探针都在盘上（入库证据被删即红）`, () => {
      expect(
        existsSync(evidenceFile(record.file)),
        `缺少 ${record.file}：它随仓库入库，缺席说明被删除；改过 renderer 后重跑 ${record.producer}`,
      ).toBe(true);
      expect(existsSync(evidenceFile(record.producer)), `缺少探针 ${record.producer} ⇒ 这份读数再也产不出来`).toBe(true);
    });

    it(`${record.file}：每个消费者都读它、都复算保质期`, () => {
      // 读盘必须带**引号里的相对路径**（整份文件或它所在目录）；只在提示语里提到路径不算读。
      const rel = record.file.replace(/^outputs\//, "../outputs/");
      const dir = rel.slice(0, rel.lastIndexOf("/"));
      for (const consumer of record.consumers) {
        const src = readFileSync(join(TESTS_DIR, consumer), "utf8");
        expect(src, `${consumer} 没引用 ${record.file} ⇒ 台账与判卷接线漂了`).toContain(record.file);
        expect(
          src.includes(`"${rel}"`) || src.includes(`"${dir}"`),
          `${consumer} 只在提示语里写了 ${record.file}，没有按这个路径读盘（"${rel}" / "${dir}"）`,
        ).toBe(true);
        expect(src, `${consumer} 没复算 staleEvidenceReason ⇒ 旧读数可以冒充当前构建`).toContain("staleEvidenceReason");
        expect(src, `${consumer} 缺少证据在场断言（evidenceMissingMessage）⇒ 删掉读数后整组静默 skip`).toContain(
          "evidenceMissingMessage",
        );
      }
    });
  }

  it("反向：tests/ 里出现的每份 outputs 读数都在台账里（第五支探针不许绕开这张表）", () => {
    const registered = EVIDENCE_LEDGER.map((record) => record.file);
    const referenced = new Set<string>();
    const walk = (dir: string): void => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(abs);
          continue;
        }
        if (!/\.test\.tsx?$/.test(ent.name)) continue;
        const src = readFileSync(abs, "utf8");
        for (const match of src.matchAll(/"\.\.\/(outputs\/[^"]+)"/g)) referenced.add(match[1] as string);
      }
    };
    walk(TESTS_DIR);
    // 分母：一处都扫不到 = 正则被新写法打败，不是「没有未登记的」。
    expect(referenced.size, "一份 outputs 引用都没扫到 ⇒ 这条尺没落在取料面上").toBeGreaterThanOrEqual(
      EVIDENCE_LEDGER.length,
    );
    // 证据路径有两种写法：整份文件，或只写目录（`${dir}/checks.json` 在别处拼）。
    // 目录写法用前缀匹配认领，避免为了过判卷把判卷改成另一种写法。
    const unregistered = [...referenced].filter(
      (path) => !registered.includes(path)
        && !STATIC_REFERENCE_REGISTRY.some((record) => record.file === path)
        && !registered.some((file) => file.startsWith(path + "/")),
    );
    expect(unregistered, "这些读数在判卷里被读却没登记台账 ⇒ 缺席时它们会静默 skip").toEqual([]);
  });
});
