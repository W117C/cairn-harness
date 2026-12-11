// CDS 上游漂移判卷（2026-11-12 · 对标 ADR 0010 的待办第 2 条；2026-12-07 改 C 案）。
//
// 动因（实测事故，不是假想）：本仓 vendored 的 CDS 停在 Claude Desktop 3.6556.2，
// 而本机上游早已是 5.1231.2——`cds-parity.test.ts` 一直**绿**，因为它钉的是
// 「vendored 文件自身与 UPSTREAM.json 的记录一致」，不是「vendored 与本机上游一致」。
// ⇒ 上游每更新一次，都是**静默**的漂移：令牌薄落后两代、组件集从 45 变 48、组件账失配，
// 没有一道门会响。
//
// 2026-12-07 业主裁定 C 案（不再读本机）：参照快照就是仓内 vendored 那份。
// 本判卷只判「仓内 vendored 文件与 UPSTREAM.json 记录的哈希/字节数一致」——
// 能发现有人手改了 vendored 文件、或记录与文件不同步；结果只取决于仓库内容，
// 不取决于谁的机器上装了什么版本的 Claude.app。要跟上游走是主动行为：
// 跑 `pnpm cds:sync` 重新抽取、审 diff、提交新记录（那条命令不进 verify）。
//
// 旧口径（读本机 asar 现算对账）已退役：它要求验证者机器上装着特定版本的应用，
// 且上游一更新就假红（vendored 落后 ⇒ 红，但那不是代码坏了，是环境变了）。
// 抽取脚本本身保留（同步命令用它），判卷不再调用它。
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { legacyDesktopFile } from "./helpers/renderer-evidence";

const vendorDir = fileURLToPath(legacyDesktopFile("renderer/vendor/cds-official/"));
const extractor = legacyDesktopFile("probes/extract-cds-tokens.py");
const upstream = JSON.parse(readFileSync(`${vendorDir}UPSTREAM.json`, "utf8")) as {
  extractedFrom: { shortVersion: string; asarSha256: string; member: string };
  files: { file: string; sha256: string; bytes: number }[];
  upstreamDrift: { check: string; judge: string; why: string };
};


describe("上游钉：版本与摘要必须记在仓里（与机器无关，永远判）", () => {
  it("UPSTREAM.json 记了上游短版本、app.asar 摘要与令牌成员名", () => {
    expect(upstream.extractedFrom.shortVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(upstream.extractedFrom.asarSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(upstream.extractedFrom.member).toMatch(/^\.vite\/build\/index\.chunk-[\w-]+\.js$/);
  });

  it("vendored 令牌薄就是记录里那一份（钉住的是「我们 vendored 的东西」）", () => {
    const bytes = readFileSync(`${vendorDir}tokens.css`);
    const record = upstream.files.find((f) => f.file === "tokens.css");
    expect(record).toBeDefined();
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(record?.sha256);
    expect(bytes.byteLength).toBe(record?.bytes);
  });

  it("漂移记录指明了检查命令与判卷（不许是空话）", () => {
    expect(upstream.upstreamDrift.check).toContain("extract-cds-tokens.py");
    expect(upstream.upstreamDrift.judge).toContain("cds-upstream-drift.test.ts");
    expect(upstream.upstreamDrift.why.trim().length).toBeGreaterThan(10);
  });

  it("抽取器止点是 JS 字符串自己的闭合定界符，不是 </style>（第 1175 页）", () => {
    // 钉的是**机制**不是某个字符：2026-11-27 上游 7.37095.0 把样式薄从多行模板串压成
    // 单引号压缩串，旧写法只认反引号就找不到止点（抽不出东西）。现在两种定界符都认，
    // 但两者都必须满足同一件事：止点按**起始定界符**找，不是按 </style> 找。
    const src = readFileSync(extractor, "utf8");
    // 两种定界符都出现在扫描表里（漏一个就有一代上游抽不出来）。
    expect(src).toMatch(/TOKENS_START\b[^\n]*"`"/);
    expect(src).toMatch(/TOKENS_START_MIN[^\n]*"'"/);
    // 止点按记录下来的 quote 比，不是写死的反引号。
    expect(src).toContain("if chunk[i] == quote:");
    expect(src).toContain("js_unescape(chunk[start + 1 : end])");
    // 旧写法 chunk[start:chunk.find(TOKENS_END, start)] 会把压缩 JS 尾巴一起写进 CSS。
    expect(src).not.toContain("end = chunk.find(TOKENS_END, start)");
  });

  it("抽出来的是**整张薄**：起点块在、终点块在、花括号配平（防切多也防切少）", () => {
    // 为什么要有这一格：「薄是纯 CSS」那一格能挡住**尾部**混进压缩 JS，
    // 但**切在半路**（起点锚点命中了更早的一处、或止点提前）它查不出来——
    // 文件仍然是合法 CSS，sha 也自洽，只有「内容不完整」这一种病。
    // ⚠️ 第 1182 页实测更正：起点＋终点＋花括号配平**不足以**证明整张——删掉中间一整块
    // （@media screen，683–827 行）后这三件仍全绿（探针实测），只有字节数/声明数/sha 会响。
    // 所以这一格自己也要钉「与 UPSTREAM.json 记录的字节数相等」，才对得起「防切少」这个标题；
    // 形状三钉保留作**尾部/切在半途失衡**的便宜早报，不再冒充完整性证明。
    const sheet = readFileSync(`${vendorDir}tokens.css`, "utf8");
    // 起点：官方薄的第一块是 :root 的 radius 刻度（抽取器起点锚点所在处）。
    // 不判排版：上游 7.37095.0 起把整张薄压成单行、且把 `:root` 写成
    // `:root,[data-mode=light],[data-mode=dark],[data-mode=system]`（多档选择器合并成一条规则）。
    // 判的仍是同一件事：**第一块是 :root 的 radius 刻度**——起点锚点没被切错。
    expect(sheet).toMatch(/^:root\s*[,{]/);
    expect(sheet).toContain("--radius: calc(0.5rem * var(--cds-rem-scale, 1));");
    // 终点：官方薄的最后是「跟随系统偏好」的暗色媒体块。
    expect(sheet).toMatch(/\[data-mode\s*=\s*"?system"?\]\s*:not\(:root\)/);
    expect(sheet.trimEnd().endsWith("}")).toBe(true);
    // 花括号配平：切在半路必然失衡。
    const open = (sheet.match(/\{/g) ?? []).length;
    const close = (sheet.match(/\}/g) ?? []).length;
    expect(open, `薄的花括号不配平（{=${open} }=${close}）⇒ 抽取切在了半路`).toBe(close);
    // 实测字节数对账：中间少一整块也仍满足上面三条，但字节数必然变 ⇒ 这一格才真能「防切少」。
    const record = upstream.files.find((f) => f.file === "tokens.css");
    expect(record).toBeDefined();
    expect(Buffer.byteLength(sheet)).toBe(record?.bytes);
  });
  it("判据自身的接线：抽取脚本在仓里（缺席 ⇒ 这一格恒真）", () => {
    expect(existsSync(extractor)).toBe(true);
  });
});

describe("参照快照一致性（只取决于仓库内容，与本机装了什么无关）", () => {
  const vendored = upstream.files.map((f) => f.file);
  const onDisk = ["tokens.css", "components.css", "components.json", "component-map.json"];

  it("UPSTREAM.json 记录的文件集与目录里 vendored 文件集一致", () => {
    expect(new Set(vendored)).toEqual(new Set(onDisk));
  });

  it("每个 vendored 文件的实际哈希/字节数与记录一致（手改或记录漂移都会红）", () => {
    for (const rec of upstream.files) {
      const bytes = readFileSync(`${vendorDir}${rec.file}`);
      expect(createHash("sha256").update(bytes).digest("hex"), `${rec.file} 的 sha256 与记录不符`).toBe(rec.sha256);
      expect(bytes.byteLength, `${rec.file} 的字节数与记录不符`).toBe(rec.bytes);
    }
  });

  it("C 案口径：本判卷不调用读本机应用的抽取器（验证不取决于本机装了什么）", () => {
    const src = readFileSync(fileURLToPath(new URL("./cds-upstream-drift.test.ts", import.meta.url)), "utf8");
    // 机制钉：不许再有子进程调用调 extract-cds-tokens.py 的 check 模式（那条路读本机 asar）。
    expect(src).not.toContain("exec" + "FileSync");
    expect(src).not.toContain("\u0022" + "--" + "check" + "\u0022");
    // 上游在不在场不再影响本判卷（旧按缺席跳过的写法已退役）：无机器状态输入。
    expect(src).not.toContain("existsSync(" + "asarPath" + ")");
    expect(src).not.toContain("skip" + "If");
  });
});
