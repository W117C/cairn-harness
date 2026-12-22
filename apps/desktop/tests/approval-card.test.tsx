// 批准卡重设计判卷（第十一遍，业主截屏批「批准面板设计的太丑」）。
// 病灶实证：v1 重建样式表时 .btn 族整批漏移植 ⇒ 动作按钮裸文本；remember 卡把
// `JSON.stringify(args)` 直接上屏（`{"trigger":"session_end_distill"}`）；风险 chip 英文且恒出。
// 本文件判：describeAsk 人话单点（纯函数）+ SSR 真 HTML（标题/主体/chip 分级/按钮类/回归钉）。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { ApprovalCard } from "../src/renderer/components/ApprovalCard";
import { describeAsk, patchHeadline } from "../src/renderer/components/cards";
import type { AskPayload } from "../../../src/main/ipc-protocol";

/** 三张决策卡（审批/澄清/方案）的动作次序必须一致：拒绝在前、主按钮钉最右（2026-11-02）。 */
describe("决策卡动作次序统一", () => {
  /** 取 `card-actions` 之后到文件末尾的区域（动作行总在卡片最后，且没有同级 div 干扰）。 */
  const actionsHtml = (file: string): string => {
    const src = readFileSync(new URL(`../src/renderer/components/${file}`, import.meta.url), "utf8");
    const at = src.indexOf('className="card-actions"');
    expect(at, `${file} 的动作行`).toBeGreaterThan(-1);
    return src.slice(at);
  };
  /** 主按钮（btn primary）必须排在 spacer 之后＝钉在最右。 */
  const primaryAfterSpacer = (block: string): boolean =>
    block.indexOf("spacer") > -1 && block.lastIndexOf("btn primary") > block.lastIndexOf("spacer");

  it("审批卡：拒绝 / 总是允许 / 提示 → spacer → 允许·本次（主钮最右）", () => {
    const block = actionsHtml("ApprovalCard.tsx");
    expect(primaryAfterSpacer(block)).toBe(true);
    expect(block.indexOf("拒绝")).toBeLessThan(block.indexOf("btn primary"));
  });

  it("澄清卡：提示 → spacer → 提交回答（主钮最右，与审批卡同序）", () => {
    const block = actionsHtml("ClarifyCard.tsx");
    expect(primaryAfterSpacer(block)).toBe(true);
    expect(block.indexOf("consequence")).toBeLessThan(block.indexOf("spacer"));
  });

  it("方案卡：拒绝 → spacer → 提示 → 批准方案（主钮最右，与审批卡同序）", () => {
    const block = actionsHtml("PlanCard.tsx");
    expect(primaryAfterSpacer(block)).toBe(true);
    expect(block.indexOf("拒绝")).toBeLessThan(block.indexOf("btn primary"));
  });
});

const ask = (over: Partial<AskPayload>): AskPayload =>
  ({ askId: "a1", tool: "run_shell", args: {}, ...over }) as AskPayload;

describe("describeAsk（批准卡人话单点）", () => {
  it("run_shell：标题「运行命令」+ 命令做主体", () => {
    expect(describeAsk({ tool: "run_shell", args: { command: "pnpm test" } })).toEqual({ title: "运行命令", body: "pnpm test" });
  });

  it("write_file/edit_file：标题人话 + 路径做主体（content 大块不进卡面）", () => {
    expect(describeAsk({ tool: "write_file", args: { path: "src/a.ts", content: "x".repeat(500) } }))
      .toEqual({ title: "写入文件", body: "src/a.ts" });
    expect(describeAsk({ tool: "edit_file", args: { path: "src/b.ts" } })).toEqual({ title: "编辑文件", body: "src/b.ts" });
  });

  it("remember：分层给词（项目/全局）+ 类型与主题入 subject", () => {
    expect(describeAsk({ tool: "remember", args: { scope: "project", kind: "decision", topic: "d1" } }))
      .toEqual({ title: "写入项目记忆", subject: "决策「d1」" });
    expect(describeAsk({ tool: "remember", args: { scope: "global", kind: "preference", topic: "lang" } }))
      .toEqual({ title: "写入全局记忆", subject: "偏好「lang」" });
    expect(describeAsk({ tool: "remember", args: { scope: "project", kind: "memory", type: "feedback", topic: "t" } }).subject)
      .toBe("记忆「t」");
  });

  it("distill 合并审批：固定人话并写明影响面（跨项目回注）", () => {
    const d = describeAsk({ tool: "remember", args: { trigger: "session_end_distill", scope: "global" } });
    expect(d.title).toBe("写入全局记忆");
    expect(d.subject).toContain("跨项目记忆");
    expect(d.body).toBeUndefined();
  });

  it("web_fetch 出网地址入 subject；名单外工具保留 JSON 兜底（可诊断性）", () => {
    expect(describeAsk({ tool: "web_fetch", args: { url: "https://x.example" } })).toEqual({ title: "访问网络", subject: "https://x.example" });
    const fb = describeAsk({ tool: "mystery_tool", args: { a: 1 } });
    expect(fb.title).toBe("需要你批准");
    expect(fb.body).toContain('"a"');
    // 第 930 页：名单外的工具要把工具名摆出来——原来只有 aria-label 里有，看得见的是参数 JSON。
    expect(fb.subject).toBe("mystery_tool");
  });
});

describe("apply_patch 的批准卡先给抬头（第 933 页）", () => {
  const patch = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,1 +1,2 @@",
    "-old",
    "+new",
    "+extra",
    "diff --git a/src/b.ts b/src/b.ts",
    "--- a/src/b.ts",
    "+++ b/src/b.ts",
    "@@ -1,1 +1,1 @@",
    "-x",
    "+y",
  ].join("\n");

  it("抬头：文件数、增删行数、前三路径", () => {
    expect(patchHeadline(patch)).toBe("2 个文件 · +3 −2 · src/a.ts、src/b.ts");
  });

  it("解析不了不猜：抬头为空，正文仍是补丁原文（整段不丢）", () => {
    expect(patchHeadline("这不是补丁")).toBeUndefined();
    expect(patchHeadline("")).toBeUndefined();
    const d = describeAsk({ tool: "apply_patch", args: { patch: "这不是补丁" } });
    expect(d).toEqual({ title: "应用补丁", body: "这不是补丁" });
  });

  it("卡上真出现抬头，且补丁原文仍在", () => {
    const html = renderToStaticMarkup(
      <ApprovalCard ask={ask({ tool: "apply_patch", args: { patch }, risk: "low" })} onDecide={() => undefined} />,
    );
    expect(html).toContain("2 个文件 · +3 −2 · src/a.ts、src/b.ts");
    expect(html).toContain("diff --git a/src/a.ts b/src/a.ts");
  });
});

describe("读族/渲染/诊断的批准卡说人话（第 932 页）", () => {
  it("六个工具：标题是动作、主体是那件事本身", () => {
    expect(describeAsk({ tool: "read_file", args: { path: "src/a.ts" } })).toEqual({ title: "读取文件", body: "src/a.ts" });
    expect(describeAsk({ tool: "read_file", args: { paths: ["a.ts", "b.ts"] } })).toEqual({ title: "读取文件", body: "a.ts、b.ts" });
    expect(describeAsk({ tool: "grep", args: { pattern: "TODO" } })).toEqual({ title: "查找内容", body: "TODO" });
    expect(describeAsk({ tool: "glob", args: { pattern: "**/*.ts" } })).toEqual({ title: "找文件", body: "**/*.ts" });
    expect(describeAsk({ tool: "lsp", args: { symbol: "resolveFlag" } })).toEqual({ title: "查符号", subject: "resolveFlag" });
    expect(describeAsk({ tool: "render_image", args: { path: "out/chart.html" } })).toEqual({ title: "渲染图", body: "out/chart.html" });
    expect(describeAsk({ tool: "diagnose", args: {} })).toEqual({ title: "跑诊断", body: "全部检查" });
    expect(describeAsk({ tool: "diagnose", args: { face: "test" } })).toEqual({ title: "跑诊断", body: "只跑 test" });
  });

  it("SSR：读文件的卡上是「读取文件 + 路径」，不是一段 JSON", () => {
    const html = renderToStaticMarkup(
      <ApprovalCard ask={ask({ tool: "read_file", args: { path: "src/a.ts" }, risk: "low" })} onDecide={() => undefined} />,
    );
    expect(html).toContain("<h3>读取文件</h3>");
    expect(html).toContain("src/a.ts");
    expect(html).not.toContain("&quot;path&quot;");
  });
});

describe("名单外工具的批准卡（第 930 页）", () => {
  it("工具名可见：mcp__db__drop_table 不再是「需要你批准 + 一段 JSON」", () => {
    const html = renderToStaticMarkup(
      <ApprovalCard ask={ask({ tool: "mcp__db__drop_table", args: { table: "users" }, risk: "high" })} onDecide={() => undefined} />,
    );
    expect(html).toContain('<h3>需要你批准</h3>');
    expect(html).toContain('class="ask-subject"');
    expect(html).toContain("mcp__db__drop_table");
    expect(html).toContain("&quot;table&quot;"); // 参数仍在（可诊断）
  });
});

describe("ApprovalCard SSR（重设计后）", () => {
  it("头行 = 工具图标 + 人话标题；低风险不出 chip、不摆警示三角", () => {
    const html = renderToStaticMarkup(
      <ApprovalCard ask={ask({ tool: "write_file", args: { path: "src/a.ts" }, risk: "low" })} onDecide={() => undefined} />,
    );
    expect(html).toContain("<h3>写入文件</h3>");
    expect(html).toContain("lucide-file-text");
    expect(html).not.toContain("chip"); // 低风险安静：不出风险 chip
    expect(html).not.toContain("triangle-alert");
    expect(html).toContain("src/a.ts");
  });

  it("中/高风险：chip 中文化 + class 分级；高风险换警示图标", () => {
    const mid = renderToStaticMarkup(<ApprovalCard ask={ask({ risk: "medium" })} onDecide={() => undefined} />);
    expect(mid).toContain("中风险");
    expect(mid).toContain('class="chip risk"');
    const high = renderToStaticMarkup(<ApprovalCard ask={ask({ risk: "high" })} onDecide={() => undefined} />);
    expect(high).toContain("高风险");
    expect(high).toContain('class="chip danger"');
    expect(high).toContain("triangle-alert");
  });

  it("连拦降级提示（§2.2 双向断路器）：有 tierWarning 才出一行 + 一键降档；没有就一个字都不多", () => {
    const warn = renderToStaticMarkup(
      <ApprovalCard
        ask={ask({ risk: "critical", tierWarning: "critical 连续 3 次被拒——建议降档回默认档" })}
        onDecide={() => undefined}
        onDowngrade={() => undefined}
      />,
    );
    expect(warn).toContain('class="note-tier"');
    expect(warn).toContain("连续 3 次被拒");
    expect(warn).toContain(">降档回默认档<"); // 按钮文案（>…< 锚：不误命中提示句里的同名尾字）
    // 不静默、不自动改档：文案是「建议」，按钮是**用户点的**那一枚。
    expect(warn).toContain("建议降档");
    const quiet = renderToStaticMarkup(<ApprovalCard ask={ask({ risk: "critical" })} onDecide={() => undefined} />);
    expect(quiet).not.toContain("note-tier");
    // 没给降档回调就不摆按钮（按不动的按钮比没有按钮更糟）。
    const noHook = renderToStaticMarkup(
      <ApprovalCard ask={ask({ risk: "critical", tierWarning: "建议降档回默认档" })} onDecide={() => undefined} />,
    );
    expect(noHook).toContain("note-tier");
    expect(noHook).not.toContain(">降档回默认档<");
  });

  it("remember 合并审批卡：不裸 JSON（旧形状回归钉）", () => {
    const html = renderToStaticMarkup(
      <ApprovalCard ask={ask({ tool: "remember", args: { trigger: "session_end_distill", scope: "global" }, risk: "low" })} onDecide={() => undefined} />,
    );
    expect(html).not.toContain("session_end_distill");
    expect(html).not.toContain("trigger");
    expect(html).toContain("写入全局记忆");
  });

  it("动作行按钮带 .btn 类，且样式表对四档都有定义（v1 漏移植回归钉）", () => {
    const html = renderToStaticMarkup(<ApprovalCard ask={ask({})} onDecide={() => undefined} />);
    expect(html).toContain('class="btn primary"');
    expect(html).toContain('class="btn secondary"');
    expect(html).toContain('class="btn ghost"');
    const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
    for (const sel of [".btn {", ".btn.primary", ".btn.secondary", ".btn.ghost", ".btn.danger-text", ".chip.risk", ".chip.danger", ".chip.wait", ".note-net", ".opt {", ".card-head h3"]) {
      expect(css).toContain(sel);
    }
    // 建议族类名不得再退回裸 `.ghost` 也不得撞按钮修饰符（与 .btn.ghost 撞名的旧伤；
    // 第二十四遍改锚 .suggest-note —— 灰字芯片下架后，suggest- 前缀纪律由提示行承接）。
    expect(css).not.toContain("\n.ghost {");
    expect(css).not.toContain("\n.suggest-ghost"); // 规则位清零（行首锚；注释里的历史说明不算）
    expect(css).toContain(".suggest-note {");
  });
});

describe("项目外附件审批卡（2026-11-02）", () => {
  it("describeAsk：标题说清是项目外附件，路径逐行上卡（不塞 JSON）", () => {
    expect(describeAsk({ tool: "attachment", args: { paths: ["/Users/ze/Desktop/report.pdf", "/tmp/notes.txt"] } }))
      .toEqual({
        title: "读取项目外附件",
        subject: "2 项",
        body: "\"/Users/ze/Desktop/report.pdf\"\n\"/tmp/notes.txt\"",
      });
  });

  it("describeAsk：混合附件只列需审批的非图片路径，并说明图片已自动放行", () => {
    expect(
      describeAsk({
        tool: "attachment",
        args: { paths: ["/tmp/notes.txt"], count: 1, autoApprovedImages: 2 },
      }),
    ).toEqual({
      title: "读取项目外附件",
      subject: "1 项 · 另有 2 张图片已自动放行",
      body: "\"/tmp/notes.txt\"",
    });
  });

  it("SSR：只给一次性允许——不摆「本会话此类 / 总是允许」的持久 scope", () => {
    const html = renderToStaticMarkup(
      <ApprovalCard
        ask={ask({ tool: "attachment", args: { paths: ["/Users/ze/Desktop/report.pdf"] }, risk: "medium" })}
        onDecide={() => undefined}
      />,
    );
    expect(html).toContain("<h3>读取项目外附件</h3>");
    expect(html).toContain("/Users/ze/Desktop/report.pdf");
    expect(html).toContain("允许 · 本次");
    expect(html).not.toContain("总是允许");
    expect(html).not.toContain("本会话此类");
  });
});

describe("沙箱降级直跑 verify_exec 审批卡", () => {
  it("describeAsk：标题说清是无沙箱直跑，命令上卡面（不塞 JSON）", () => {
    expect(describeAsk({ tool: "verify_exec", args: { command: "pnpm test", cwd: "/w" } }))
      .toEqual({ title: "无沙箱直跑验证命令", body: "pnpm test" });
  });

  it("SSR：只给一次性允许——批准只执行这一条命令，不摆持久 scope 下拉", () => {
    const html = renderToStaticMarkup(
      <ApprovalCard
        ask={ask({ tool: "verify_exec", args: { command: "pnpm test", cwd: "/w" }, risk: "high" })}
        onDecide={() => undefined}
      />,
    );
    expect(html).toContain("<h3>无沙箱直跑验证命令</h3>");
    expect(html).toContain("pnpm test");
    expect(html).toContain("允许 · 本次");
    expect(html).not.toContain("总是允许");
    expect(html).not.toContain("本会话此类");
  });
});

// ── P3-1 Step 3（计划稿「审批卡键盘」）：⏎ = 允许一次（焦点在卡本体时——按钮的原生 ⏎ 不抢、
//    不双发）；**Esc 不做决议保留**：计划前提「按钮集合一致」核证不成立（现行三枚 = 允许·本次/
//    拒绝/总是允许 + 卡面明示「Esc 不做决议」），且 Esc=拒绝 会与全局 Esc（浮层优先/停止）打架
//    ——不落，偏差登记 §9。──
describe("P3-1 审批卡键盘（⏎ 允许一次；Esc 维持既有口径）", () => {
  const src = readFileSync(new URL("../src/renderer/components/ApprovalCard.tsx", import.meta.url), "utf8");
  it("卡容器可聚焦 + Enter 只认卡本体目标（不抢按钮原生 ⏎）→ onDecide(true)", () => {
    expect(src).toContain("tabIndex={0}");
    expect(src).toContain('e.key === "Enter" && e.target === e.currentTarget');
    expect(src).toContain("props.onDecide(true)");
    const html = renderToStaticMarkup(<ApprovalCard ask={ask({})} onDecide={() => undefined} />);
    expect(html).toContain('tabindex="0"');
  });
  it("Esc 不做决议保留：卡面明示文案与安全口径不动（防误触 + 不与全局 Esc 语义打架）", () => {
    expect(src).toContain("Esc 不做决议");
    const html = renderToStaticMarkup(<ApprovalCard ask={ask({})} onDecide={() => undefined} />);
    expect(html).toContain("Esc 不做决议");
  });
});
