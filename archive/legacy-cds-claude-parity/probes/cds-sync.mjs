// cds:sync —— 手动从本机 Claude.app 重新抽取 CDS 令牌薄与渲染层 CSS（C 案的同步面）。
//
// 2026-12-07 业主裁定 C：vendored 参照快照就是仓内那份；要跟上游走是**主动行为**。
// 这条命令是那唯一入口：只在主动执行时才从本机应用重新抽取，输出 diff 摘要，
// 并打印「请审 diff 后提交新 records」。不进 pnpm verify（verify 只判仓内一致性）。
//
// 用法：pnpm --dir apps/desktop cds:sync
// 前提：本机装了 Claude.app（/Applications/Claude.app）。缺席 ⇒ 明说原因、非 0 退出。
//
// 落盘什么：
//   · tokens.css（逐字节原件）→ src/renderer/vendor/cds-official/tokens.css
//   · 渲染层 CSS（证据原件）→ 同目录 MainWindowPage-*.css（不入库，只是 components 抽取的输入）
//   · components.css / components.json → 由 extract-cds-components.mjs 从渲染层 CSS 生成
// 不动：component-map.json（Cairn 自维护的映射账；上游变了它可能失配，cds-components 判卷会响）
// 不动：UPSTREAM.json 的 files[] 记录本体之外的字段（记录更新见下）
//
// 记录更新：跑完后*人*审一遍 git diff，然后把 tokens.css / components.css /
// components.json 三条记录的 sha256/bytes、extractedFrom 与 componentExtraction 更新进
// UPSTREAM.json 再提交。本脚本只落盘 + 打印新摘要，不替人改记录（记录是账，
// 让它和文件在同一个审过的 commit 里一起变——见 cds-upstream-drift 判卷）。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const VENDOR = resolve(HERE, "../src/renderer/vendor/cds-official");
const ASAR = "/Applications/Claude.app/Contents/Resources/app.asar";

if (!existsSync(ASAR)) {
  console.error(`[cds:sync] 本机没有 ${ASAR} —— 无法同步。先装 Claude.app，或跳过（仓内参照快照不变）。`);
  process.exit(1);
}

const shaOf = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

/** 落盘前的记录（比对基准）。 */
const before = JSON.parse(readFileSync(join(VENDOR, "UPSTREAM.json"), "utf8"));
const beforeFiles = Object.fromEntries(before.files.map((f) => [f.file, f]));

console.log("[cds:sync] 1/3 从本机 app.asar 重新抽取 tokens.css + 渲染层 CSS …");
// extractor 的退出码是「与记录是否一致」（同步时它必然不一致 ⇒ 1），落盘已在它
// 印 JSON 之前完成。所以用 spawnSync 读 stdout 它自己的 verdict，不让退出码短路。
import { spawnSync } from "node:child_process";
const r = spawnSync("python3", [join(HERE, "extract-cds-tokens.py"), "--write", VENDOR], {
  cwd: resolve(HERE, "../.."),
  encoding: "utf8",
});
if (r.status === null || r.error !== undefined) {
  console.error("[cds:sync] 抽取脚本没跑起来：" + String(r.error ?? r.stderr ?? ""));
  process.exit(1);
}
const out = r.stdout ?? "";
const report = JSON.parse(out.slice(out.indexOf("{")));
if (report.error) { console.error("[cds:sync] 抽取失败：" + report.error); process.exit(1); }
const cssPath = report.written.rendererCss;
console.log(`[cds:sync]   令牌薄 ${report.tokens.bytes}B sha=${report.tokens.sha256.slice(0, 12)}… 成员=${report.tokens.member}`);
console.log(`[cds:sync]   渲染层 CSS ${report.rendererCss.bytes}B sha=${report.rendererCss.sha256.slice(0, 12)}…`);

console.log("[cds:sync] 2/3 从渲染层 CSS 重新生成 components.css / components.json …");
execFileSync("node", [join(HERE, "extract-cds-components.mjs"), cssPath, VENDOR], { encoding: "utf8", stdio: "inherit" });

console.log("[cds:sync] 3/3 摘要（与落盘前记录比对）：");
for (const f of ["tokens.css", "components.css"]) {
  const p = join(VENDOR, f);
  const nowSha = shaOf(p);
  const rec = beforeFiles[f];
  const changed = rec === undefined || rec.sha256 !== nowSha;
  console.log(`  ${f}: ${changed ? "变了" : "未变"}  sha=${nowSha.slice(0, 12)}…`);
}
console.log("[cds:sync] 完成。下一步（人做，脚本不代劳）：");
console.log("  1. git diff 审 vendored 三个文件的变化（tokens.css / components.css / components.json）");
console.log("  2. 把新 sha256/bytes 与 extractedFrom 更新进 UPSTREAM.json");
console.log("  3. 跑 pnpm --dir apps/desktop verify 确认参照一致性判卷绿后提交");
