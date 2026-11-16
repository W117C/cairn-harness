// 设计审查：把「不必要的二级标签/说明」按证据分级，输出可复核表。
// 不做字符串删除的自动提交——只生成发现，避免误伤安全/数据口径。
// 用法：node --import tsx scripts/design-copy-audit.ts [--json]
//
// 已知盲区（务必人工补查）：
//  1. 本脚本只扫 prop 赋值（subtitle/hint/desc/...），不扫 JSX 文本节点
//     （如 <span className="k">文件差异</span>）。这类文本也常被测试逐字钉住，
//     删除前必须 grep apps/desktop/tests 确认。本轮「文件差异」即由全套测试抓回。
//  2. 候选清单是「未命中测试钉字且无安全关键词」，不等于可删；同页重复/复述标题
//     仍需人工判断。placeholder 类多是按需文案，通常本就合规。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// 本文件在 <root>/scripts/ 下，向上两级即仓库根（兼容 worktree 路径）。
const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(__dirname, "..");
const RENDERER = join(ROOT, "apps/desktop/src/renderer");
const TESTS = join(ROOT, "apps/desktop/tests");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

// 文案位：只扫 JSX 的 prop 赋值（保守抽样，宁可漏报不可误删；文本节点盲区见文件头）。
const COPY_PROP = /\b(subtitle|hint|desc|description|placeholder|emptyDesc|listDesc)\s*=\s*(?:"([^"]*)"|\{STR\.[^}]*\})/g;

// 安全/数据口径关键词：命中即判 C（必须保留），不给出删除建议。
const SAFETY = /(安全|密钥|凭据|沙箱|权限|审批|批准|拒绝|风险|隔离|归档|只读|截断|缺测|未上报|估算|口径|失败|错误|不可撤销|覆盖|不会|不回写|不记忆|不设限|一次性|外部|网络|出网|无终态|未收到|待批|冻结|信任|对工作区|主会话|不动你的|改变|丢失|不预取)/;

function allTestsText(): string {
  return walk(TESTS)
    .map((p) => readFileSync(p, "utf8"))
    .join("\n");
}

interface Finding {
  file: string;
  line: number;
  kind: string;
  text: string;
  pinned: boolean;
  bucket: "A-候选" | "C-保留";
  why: string;
}

export function audit(): Finding[] {
  const pinned = allTestsText();
  const out: Finding[] = [];
  for (const file of walk(RENDERER)) {
    const src = readFileSync(file, "utf8");
    const lines = src.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // prop 文案
      for (const m of line.matchAll(COPY_PROP)) {
        const text = m[2] ?? m[0];
        if (!text) continue;
        const isPinned = pinned.includes(text.trim());
        const isSafety = SAFETY.test(text);
        out.push({
          file: relative(ROOT, file),
          line: i + 1,
          kind: m[1],
          text: text.slice(0, 80),
          pinned: isPinned,
          bucket: isPinned || isSafety ? "C-保留" : "A-候选",
          why: isPinned ? "测试逐字钉住" : isSafety ? "安全/数据口径" : "未命中钉字或安全词（仍需人工确认语义重复）",
        });
      }
    }
  }
  return out;
}

function main(): void {
  const findings = audit();
  const candidates = findings.filter((f) => f.bucket === "A-候选");
  const kept = findings.length - candidates.length;
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ total: findings.length, kept, candidates }, null, 2));
    return;
  }
  console.log(`文案位合计 ${findings.length} · 保留(测试或安全) ${kept} · 候选 ${candidates.length}\n`);
  console.log("候选清单（file:line | 类别 | 文案）：");
  for (const f of candidates) {
    console.log(`  ${f.file}:${f.line} | ${f.kind} | ${f.text}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
