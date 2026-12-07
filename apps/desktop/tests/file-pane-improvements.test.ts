// 文件窗格可恢复性判卷（2026-10-21）：
// 异步请求归属、目录截断如实提示、目录/预览失败可原地重试、目录展开态与文件选中态可读。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const src = readAppSurface();
const css = readFileSync(join(__dirname, "..", "src", "renderer", "styles.css"), "utf8");

describe("文件窗格可恢复性", () => {
  it("目录与预览都有请求归属，旧响应不能覆盖新请求", () => {
    expect(src).toContain("const dirSeq = useRef(new Map<string, number>());");
    expect(src).toContain("const previewSeq = useRef(0);");
    expect(src.match(/if \(dirSeq\.current\.get\(rel\) !== seq\) return;/g)?.length).toBe(2);
    expect(src.match(/if \(previewSeq\.current !== seq\) return;/g)?.length).toBe(2);
  });

  it("文件大小走共享字节尺（2.1 KB / 880 B），不摆裸字节数", () => {
    // 第 943 页：`{e.size}` 直接摆 2140，与附件行的 2.1 KB（第 924 页统一的那把尺）两种写法。
    expect(src).toContain('{formatBytes(e.size) ?? "—"}');
    expect(src).not.toContain("{e.size}");
  });

  it("目录截断如实提示，不静默丢项", () => {
    expect(src).toContain("node.truncated &&");
    expect(src).toContain("目录过大，已截断：只显示前");
  });

  it("目录/预览失败都有原地重试按钮", () => {
    expect(src.match(/className="mini-btn"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(src).toContain("onClick={() => { loadDir(rel); }}");
    expect(src).toContain("onClick={() => { openFile(preview.path); }}");
  });

  it("目录展开态与文件选中态有 aria 表达，预览显示完整路径", () => {
    expect(src).toContain('role="tree"');
    expect(src).toContain('role="treeitem"');
    expect(src).toContain("aria-expanded={open}");
    expect(src).toContain("aria-selected={preview?.path === p}");
    expect(src).toContain('className="fp-preview-path"');
    expect(css).toContain(".fp-preview-path");
  });

  it("键盘树：上下/首尾/左右/Enter 路径都在", () => {
    expect(src).toContain("const onTreeKeyDown");
    expect(src).toContain('e.key === "ArrowDown"');
    expect(src).toContain('e.key === "ArrowUp"');
    expect(src).toContain('e.key === "Home"');
    expect(src).toContain('e.key === "End"');
    expect(src).toContain('e.key === "ArrowRight"');
    expect(src).toContain('e.key === "ArrowLeft"');
    expect(src).toContain("data-kind=\"dir\"");
    expect(src).toContain("tabIndex={focusPath === p");
  });
});

// 预览列空态（2026-11-01 第 902 页）：全应用 9 个窗格空态都走 .pane-empty（居中、--space-lg 起），
// 只有这里用贴在左上角的 .fp-note 灰字 + 一句命令式 + 括号里的政策复述。
describe("预览列空态走窗格共用语法", () => {
  it("空态用 .pane-empty，旧的左上角灰字句不回潮", () => {
    // 2026-12-07 试用反馈 4：提示按实际布局「在上方树里选一个文件」。
    expect(src).toContain('<div className="pane-empty fp-empty-hint">{strings.filePane.chooseFile}<br />');
    for (const gone of ["点文件预览（只读；写入由 agent 走审批）", 'className="fp-note">点文件预览']) {
      expect(src, `这句该留在历史里，不该回到屏上：${gone}`).not.toContain(gone);
    }
  });

  it("只读事实说一句：空态讲一次，打开后由 .fp-readonly 常驻标承担", () => {
    // 空态里出现「只读」一次；预览头部那枚常驻标也还在（两处不同时在场）。
    // 2026-11-03：锚定到 FilePane 本体——app-surface 里第一个 .pane-empty 已变成 ChangesPane 的
    //（变更窗格抽出批），整面正则会抓错对象。
    const filePane = readFileSync(join(__dirname, "..", "src", "renderer", "components", "FilePane.tsx"), "utf8");
    const emptyNote = filePane.match(/className="pane-empty fp-empty-hint">([\s\S]*?)<\/div>/)?.[1] ?? "";
    expect(emptyNote).toContain("readOnlyHint");
    expect(src).toContain('<span className="fp-readonly">只读</span>');
    // 空态用 readOnlyHint 变量（「预览只读；改文件走 agent 的审批卡。」在词表里），不抄第二份字面量
    expect((filePane.match(/readOnlyHint/g) ?? []).length).toBe(1);
  });

  it("居中规则只在空态命中，且不许把首行顶出可滚范围", () => {
    const rule = css.match(/\.file-preview:has\(\> \.pane-empty\)\s*\{([^}]*)\}/);
    expect(rule, "预览列没有针对空态的居中规则").toBeTruthy();
    expect(rule![1]).toContain("align-content: safe center");
    // 反向自证：钉的是 :has(> .pane-empty) 而不是整列——常态块流不许被动。
    expect(rule![0]).toContain(":has(> .pane-empty)");
  });
});

describe("隐藏条目默认不可见（2026-12-07 试用反馈 4）", () => {
  it("visibleEntries 纯函数：默认过滤以 . 开头，打开开关全显", async () => {
    const { visibleEntries } = await import("../src/renderer/components/FilePane");
    const entries = [
      { name: ".git", kind: "dir" as const, size: null },
      { name: ".agent", kind: "dir" as const, size: null },
      { name: "src", kind: "dir" as const, size: null },
      { name: ".env.local", kind: "file" as const, size: 120 },
      { name: "index.ts", kind: "file" as const, size: 900 },
    ];
    expect(visibleEntries(entries, false).map((e) => e.name)).toEqual(["src", "index.ts"]);
    expect(visibleEntries(entries, true).length).toBe(5);
  });

  it("接线：开关在树头、data-show-hidden 暴露当前态", () => {
    const fp = readFileSync(join(__dirname, "..", "src/renderer/components/FilePane.tsx"), "utf8");
    expect(fp).toContain("showHidden");
    expect(fp).toContain('data-show-hidden={showHidden ? "true" : "false"}');
    expect(fp).toContain('data-has-preview={preview !== null ? "true" : "false"}');
  });

  it("没选文件时树占满（CSS [data-has-preview=false] 的 flex 规则）", () => {
    expect(css).toContain('.file-pane[data-has-preview="false"] .file-tree { flex: 1 1 auto; min-height: 0; }');
    expect(css).toContain('.file-pane[data-has-preview="true"] .file-tree { flex: none; max-height: 45%; }');
  });
});
