// 工具行/思考行/回底钮判卷（阶段 2 · 全局 UI 重构 brief §二.4/.5/.6）：
// ① toolVerb 纯函数——「工具名 + 一句话摘要」的人话动词（brief 例：抓取 api-docs.deepseek.com/news）；
// ② styles.css 钉：步骤胶囊（底色 + 圆角 + 紧凑）、字形三色（成功灰勾 / 失败琥珀叹号 / 运行中性旋转，
//    不要大红叉）、思考完成弱化 tertiary、回底 = 右下小圆钮 + 淡入；
// ③ App 源码哨兵：回底钮换形态（图标圆钮 + aria-label），旧「回到底部」文字形态清零。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { toolVerb } from "../src/renderer/components/Stream";
import { isNearBottom } from "../src/renderer/useStickyScroll";
import { readAppSurface } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const surface = readAppSurface();

describe("toolVerb（一句话摘要的动词层）", () => {
  it("已知工具给动词；未知工具 null（不编词）", () => {
    expect(toolVerb("read_file")).toBe("读取");
    expect(toolVerb("write_file")).toBe("写入");
    expect(toolVerb("run_shell")).toBe("运行");
    expect(toolVerb("web_fetch")).toBe("抓取");
    expect(toolVerb("web_search")).toBe("搜索");
    expect(toolVerb("mystery_tool")).toBeNull();
  });
});

describe("消息间距 24px（brief §二.1：消息之间间距 24px）", () => {
  const css = read("../src/renderer/styles.css");
  it("user / assistant / error 行顶距 24px（行间不叠也成节奏）", () => {
    // 顶距 24px 这一档不许动；第 862 页把 assistant / error 两行的**右**档改成 fluid stop
    // （一轮一条列），所以右档允许 0 或那条变量——顶/底/左三档仍逐字钉住（底 0、左 0）。
    const top = (sel: string) => new RegExp(`${sel}\\s*{[^}]*margin:\\s*24px (?:0 0|0 0 0|var\\(--cds-assistant-message-text-stop\\) 0 0);`, "s");
    expect(css).toMatch(top(".row\\.user"));
    expect(css).toMatch(top(".row\\.assistant"));
    expect(css).toMatch(top(".row\\.error-row"));
    // 反向自证：顶距写成别的值必须红（把 24px 换掉后三条正则都不成立）。
    expect(css).not.toMatch(/\.row\.assistant\s*{[^}]*margin:\s*23px/s);
  });
});

describe("工具行样式钉（2026-10-20 批 130：一行一步，不再是通栏胶囊）", () => {
  const css = read("../src/renderer/styles.css");
  // 业主 2026-10-20 判「太丑」：旧形态 = 通栏有底胶囊 + 耗时刻意推到最右
  // ⇒ 读起来像状态栏/表格行。新形态 = 贴着内容的一行：静息无底、悬停才起淡底、
  // 耗时紧跟摘要、摘要走正文字体。判据随之改钉——**钉新形状，不钉旧形状**。
  it("贴着内容一行：inline-flex + max-width（不通栏，长摘要仍收窄省略）", () => {
    expect(css).toMatch(/\.tool-head\s*{[^}]*display:\s*inline-flex/s);
    expect(css).toMatch(/\.tool-head\s*{[^}]*max-width:\s*100%/s);
    // 「不通栏」：规则体里不得再有独立的 width:100%（max-width 不算，用负向后顾防误伤）
    expect(css).not.toMatch(/\.tool-head\s*{[^}]*(?<!-)\bwidth:\s*100%/s);
  });
  it("静息无底、悬停才起淡底（不再是常驻胶囊）", () => {
    expect(css).not.toMatch(/\.tool-head\s*{[^}]*background:/s);
    expect(css).toMatch(/\.tool-head:hover\s*{\s*background:\s*hsl\(from hsl\(var\(--text-000\)\) h s l \/ var\(--alpha-hover\)\)/);
  });
  it("摘要走正文字体（整段 mono 才是「终端转储」观感的来源）", () => {
    expect(css).not.toMatch(/\.tsum\s*{[^}]*font-family/s);
    expect(css).toMatch(/\.tsum\s*{[^}]*color:\s*hsl\(var\(--text-200\)\)/s);
  });
  it("耗时紧跟摘要，不被推到最右（摘要不再 flex:1 吃掉剩余空间）", () => {
    expect(css).toMatch(/\.tsum\s*{[^}]*flex:\s*0 1 auto/s);
    expect(css).not.toMatch(/\.tsum\s*{[^}]*flex:\s*1;/s);
  });
  it("成功灰勾 / 失败琥珀 / 运行中性（大红叉与彩对勾下架）", () => {
    expect(css).toMatch(/\.glyph\.ok\s*{\s*color:\s*hsl\(var\(--text-400\)\)/);
    expect(css).toMatch(/\.glyph\.failed\s*{\s*color:\s*hsl\(var\(--color-risk\)\)/);
    expect(css).toMatch(/\.glyph\.pending\s*{\s*color:\s*hsl\(var\(--text-400\)\)/);
    expect(css).not.toMatch(/\.glyph\.ok\s*{[^}]*diff-add-ink/s);
    expect(css).not.toMatch(/\.glyph\.failed\s*{[^}]*danger/s);
  });
  it("失败图标/状态点清晰标出失败，不渲染大叉", () => {
    const src = read("../src/renderer/components/ProcessBand.tsx");
    expect(src).toContain('<StatusDot status={state} />');
    expect(src).not.toMatch(/glyph failed[^>]*><X /s);
  });
  it("展开区 = 原始参数 JSON（默认折叠的按钮 aria-expanded 仍在）", () => {
    const src = read("../src/renderer/components/ProcessBand.tsx");
    expect(src).toContain("原始参数（JSON）");
    expect(src).toMatch(/r\.args !== undefined/);
  });
});

describe("思考行弱化（brief §二.5）", () => {
  const css = read("../src/renderer/styles.css");
  it("思考完成字形 = tertiary（绿勾下架）", () => {
    expect(css).toMatch(/\.think-done\s*{\s*color:\s*hsl\(var\(--text-400\)\)/);
    expect(css).not.toMatch(/\.think-done\s*{[^}]*diff-add-ink/s);
  });
});

describe("回底钮挂载竞态（阶段 2 真机复检抓到并修复）", () => {
  // 根因：空态启动时 .stream 未挂载 ⇒ 旧 hook 以 ref.current=null 跑完 effect，依赖 [ref] 不变
  // 便永不再跑 ⇒ 滚动监听恒未接上、回底钮永不出现（真机实证：scrollTop=120 后 DOM 无 .jump-latest）。
  // 修复 = hook 改收元素本身（App 用 callback ref 放入 state）：元素出现 ⇒ effect 重跑 ⇒ 监听接上。
  it("纯函数 isNearBottom：40px 贴底阈值（2026-10-31 对齐 open-claude-ui）", () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 919, clientHeight: 611 })).toBe(false);
    expect(isNearBottom({ scrollTop: 270, scrollHeight: 919, clientHeight: 611 })).toBe(true); // 间隙 38 ≤ 40
    expect(isNearBottom({ scrollTop: 268, scrollHeight: 919, clientHeight: 611 })).toBe(true); // 间隙 40 = 边界
    expect(isNearBottom({ scrollTop: 267, scrollHeight: 919, clientHeight: 611 })).toBe(false); // 间隙 41 > 40
    expect(isNearBottom({ scrollTop: 308, scrollHeight: 919, clientHeight: 611 })).toBe(true); // 贴底
  });
  it("接线哨兵：hook 收元素（非 RefObject）；App 走 callback-ref state", () => {
    const hook = read("../src/renderer/useStickyScroll.ts");
    expect(hook).toContain("el: HTMLDivElement | null");
    // 代码行锚（注释里的历史说明不算——第 24 遍 suggest-ghost 同款误伤先例）
    expect(hook).not.toMatch(/=\s*ref\.current/);
    expect(hook).not.toMatch(/RefObject</);
    const app = readAppSurface();
    expect(app).toContain("useStickyScroll(streamEl)");
    expect(app).toContain("ref={setStreamEl}");
    expect(surface, "streamRef 旧 ref 全应用已删").not.toContain("streamRef");
  });
});

describe("回到底部 = 右缘气沟浮钮（2026-11-01 真机订正：居中锚压在助手正文那一行上）", () => {
  const css = read("../src/renderer/styles.css");
  const app = readAppSurface();
  it("圆形图标钮：锚在阅读列右缘的气沟 + 淡入动画", () => {
    expect(css).toMatch(/\.jump-latest\s*{[^}]*border-radius:\s*var\(--radius-pill\)/s);
    // 锚点 = 50% − 阅读列半宽 + 间隙（阅读列窄于视口时退化为贴右缘）；仍贴着对话区，但不压字。
    // 2026-11-07 第 1041 页：锚点同读 --col-max（按 --reading 会算成 52rem，比正文右缘外飘 40px）。
    expect(css).toMatch(/\.jump-latest\s*{[^}]*right:\s*calc\(50% - var\(--col-max\) \/ 2 \+ var\(--space-sm\)\)/s);
    expect(css).not.toMatch(/\.jump-latest\s*{[^}]*min\(var\(--reading\)/s);
    expect(css).toMatch(/\.jump-latest\s*{[^}]*bottom:\s*var\(--space-md\)/s);
    expect(css).toMatch(/\.jump-latest\s*{[^}]*z-index:\s*4/s);
    // 旧居中锚（left:50% + translateX(-50%)）已废：它与阅读列同一条中轴，正文必然被盖。
    expect(css).not.toMatch(/\.jump-latest\s*{[^}]*left:\s*50%/s);
    expect(css).not.toMatch(/\.jump-latest\s*{[^}]*transform:/s);
    expect(css).toMatch(/@keyframes fade-in/);
    expect(css).toMatch(/\.jump-latest\s*{[^}]*animation:\s*fade-in/s);
  });
  it("App：文字形态清零、aria-label 在位（图标钮的可读名）", () => {
    expect(app).toContain('aria-label="回到底部"');
    expect(surface, "旧文案「回到底部」全应用已删").not.toContain("<span>回到底部</span>");
  });
});

describe("回底钮显隐 = 视口下面还有内容（2026-11-01 真机缺陷 2）", () => {
  const app = readAppSurface();
  const hook = read("../src/renderer/useStickyScroll.ts");
  it("贴底判定：内容装得下 ⇒ 仍在底部（浮钮不亮）；下面有内容 ⇒ 不贴底（浮钮亮）", () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 400, clientHeight: 500 })).toBe(true);   // 内容不足一屏
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 900, clientHeight: 500 })).toBe(false);  // 下面还有 400px
    expect(isNearBottom({ scrollTop: 400, scrollHeight: 900, clientHeight: 500 })).toBe(true);  // 贴底
  });
  it("接线：浮钮挂在 !stick.stuck 上；用户输入按真实位置重判，不许再「碰一下就置 false」", () => {
    expect(app).toContain("{!stick.stuck && (");
    expect(app).not.toMatch(/setStuck\(false\)/);
    expect(hook).toContain("pinned.current = isNearBottom(el);");
  });
});

describe("工具行折叠态信息量（2026-10-17：去掉重复的绝对时间戳）", () => {
  const processBand = read("../src/renderer/components/ProcessBand.tsx");
  it("折叠行 = 图标 + 摘要 + 耗时；不再并列「5.9s / 15 分钟前」两份时间", () => {
    const start = processBand.indexOf('<button type="button" className="tool-head"');
    expect(start).toBeGreaterThan(-1);
    const end = processBand.indexOf("{open && (", start);
    expect(end).toBeGreaterThan(start);
    const head = processBand.slice(start, end);
    expect(head).toContain("formatDuration");
    expect(head).not.toContain("<RowTime");
  });
});

describe("失败摘要可读（2026-10-21 设计重做；2026-11-01 收起卡改说人话）", () => {
  const css = read("../src/renderer/styles.css");
  const processBand = read("../src/renderer/components/ProcessBand.tsx");
  it("失败摘要独占一行并换行，不截成 80 字单行省略", () => {
    expect(css).toMatch(/\.tool-group-failure\s*{[^}]*flex:\s*1 1 100%/s);
    expect(css).toMatch(/\.tool-group-failure\s*{[^}]*white-space:\s*normal/s);
    // 2026-11-01：收起卡那一行换成人话摘要（机器面原文是写给模型读的解释面，用户读不懂）。
    // 2026-12-05：3A-1 起失败摘要传中文动作词（toolLabel），不再印内部工具名。
    expect(processBand).toContain("toolFailureSummary({ ...failure, toolLabel: toolVerb(failure.tool)");
    expect(surface, "旧截断 240 全应用已删").not.toContain("truncateSummary(failure.output, 240)");
    expect(surface, "旧截断 80 全应用已删").not.toContain("truncateSummary(failure.output, 80)");
    // 原文不丢：悬停提示（title）里给截断版；展开体里另有全文。
    expect(processBand).toContain("STR.toolGroup.failureDetailTip");
    expect(processBand).toContain("truncateSummary(failure.output, 400)");
  });
});
