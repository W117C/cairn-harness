// 首页主区域（2026-12-01《Agent 桌面端 UI 规范》§6「首页」）。
//
// 三件事要钉住：
//   ① 首页结构 = logo + 问候语 + 输入框 + 一排快捷按钮，**无卡片式入口**；
//   ② 三个快捷按钮真的能驱动输入框（/ 强制打开技能菜单、@ 打开引用菜单）；
//   ③ 环境下拉：最近环境在最上面，且「选择环境」与模型选择并排在主行。
//
// 断言读**整个 app 面**（readAppSurface / readRendererFile），不只读一个文件——
// 钉在单个文件上，代码一搬家断言就假通过（AGENTS.md 的 renderer 判定面纪律）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const composer = readRendererFile("components/Composer.tsx");
const appSurface = readAppSurface();

describe("首页主区域：快捷按钮真的驱动输入框", () => {
  it("token 注入是**追加**而不是替换（用户写了半句不该被冲掉）", () => {
    expect(composer).toContain('injectedToken?: { token: string; seq: number };');
    expect(composer).toContain('setText((cur) => (cur === "" ? token : cur + token));');
    // 追加后光标落在 token 末尾并聚焦：mention 菜单要光标位置才能开。
    expect(composer).toContain("ta.setSelectionRange(caret, caret);");
    expect(composer).toContain("refreshMention(ta.value, caret);");
  });

  it("「/ 调用技能」强制打开技能菜单（不靠「文本以 / 开头」自动弹）", () => {
    // 为什么需要强制：slash 菜单平时靠前缀解析，用户已经写了半句时按钮就哑了。
    expect(composer).toContain('const isSlash = token.startsWith("/");');
    expect(composer).toContain("setSlashForced(true);");
    // forced 时查询串为空 ⇒ 列出全部技能。
    expect(composer).toContain("const slashQuery = slashForced");
    // forced 只活到用户真的动了输入框（ref 记基准文本，不能用 [text, seq] 当依赖——
    // 注入那一下 setText 也会触发它 ⇒ 刚开的菜单立刻被自己清掉）。
    expect(composer).toContain("const textAtSlashForce = useRef<string | null>(null);");
    expect(composer).toContain("if (text === textAtSlashForce.current) return;");
  });

  it("自动模式的信号仍走 permissionGuard，不碰功能逻辑", () => {
    // 上一版三个按钮（自动模式 / 调用技能 / 引用文件）在 composer 下方一排；
    // 2026-12-01 业主：自动模式进输入框底部行，另两个由输入框内的控件承担。
    // 唯一保留的信号是自动模式，它必须仍走 permissionGuard.cycle —— 不改权限逻辑。
    expect(appSurface).toContain('onToggleAuto={() => { permissionGuard.cycle(mode === "auto" ? "default" : "auto"); }}');
    expect(appSurface).toContain('autoMode={mode === "auto"}');
  });

  it("「开启自动模式」在输入框底部行内（2026-12-01 业主：不再单独占一行）", () => {
    // 上一版是 composer 下方的独立一排（HomeQuickActions）；业主改为「放进输入框内部底部那一行」。
    // 现在它是 ComposerChin 的 auto 槽位，排在附件之前。
    const chin = readRendererFile("components/composer/ComposerChin.tsx");
    expect(chin).toContain('["auto", props.auto]');
    // 2026-12-02 业主：底行左 = +/工具/模型/环境；右 = 自动模式/用量环/发送。
    // 所以 auto 排在 environment 之后、usage 之前（不再排最左）。
    expect(chin.indexOf('["auto"')).toBeGreaterThan(chin.indexOf('["environment"'));
    expect(chin.indexOf('["auto"')).toBeLessThan(chin.indexOf('["usage"'));
    // 独立那一排已下架：组件删了，不许复活。
    expect(appSurface).not.toContain("<HomeQuickActions");
  });

  it("注入通道从 state 层贯通到 Composer（不是只在组件里自说自话）", () => {
    // drafts.ts（state 层）→ workbench.ts（模型层）→ WorkbenchView → Composer
    expect(readRendererFile("state/drafts.ts")).toContain("const injectToken = useCallback((token: string) => {");
    expect(readRendererFile("state/workbench.ts")).toContain("injectedToken, injectToken,");
    expect(appSurface).toContain("injectedToken={injectedToken}");
  });
});

describe("首页主区域：环境下拉", () => {
  it("最近环境在最上面，全部项目去重后在下", () => {
    expect(composer).toContain("const recentEnvs = props.recentEnvironmentProjects ?? [];");
    expect(composer).toContain("const recentEnvPaths = new Set(recentEnvs.map((project) => project.path));");
    // 下面的项目组要排掉最近组里的（否则同一个环境在下拉里出现两次）。
    expect(composer).toContain("const otherProjects = (props.environmentProjects ?? []).filter(");
    expect(composer).toContain("!recentEnvPaths.has(project.path),");
    // 渲染顺序：最近组在项目组之前。
    const recentAt = composer.indexOf("recentEnvs.map((project) => (");
    const otherAt = composer.indexOf("otherProjects.map((project) => (");
    expect(recentAt).toBeGreaterThan(-1);
    expect(otherAt).toBeGreaterThan(recentAt);
  });

  it("「选择环境」与模型选择并排在主行（不再是开发工具弹层里的东西）", () => {
    const chin = readRendererFile("components/composer/ComposerChin.tsx");
    expect(chin).toContain('["model", props.model],');
    expect(chin).toContain('["environment", props.environment],');
    // controls 数组里 environment 紧跟 model ⇒ DOM 上也相邻。
    expect(chin.indexOf('["environment", props.environment],')).toBeGreaterThan(chin.indexOf('["model", props.model],'));
    // 弹层里不再有 environment（避免两处入口）。断言读**整个应用面**：
    // 判据用 chin 的 controls 数组形式 —— `["environment", props.environment]`
    // 在 app 面里只应出现一次（环境控件进 chin 主行那一次）。
    // 不用裸 `props.environment`：`props.environmentProjects` 是另一个东西，会被误算。
    const envControlUses = appSurface.match(/\["environment", props\.environment\]/g) ?? [];
    expect(envControlUses.length, "环境控件只应作为 chin 主行控件传一次（弹层里不再有第二个入口）").toBe(1);
  });

  it("「添加项目」能力没丢：环境下拉底部进「全部项目」弹层", () => {
    // 弹层本身带搜索 + AddProjectMenu（打开文件夹 / 新建项目 / 克隆 / 最近打开）。
    expect(appSurface).toContain("<AddProjectMenu");
    expect(appSurface).toContain('className="chip-search"');
    // 入口：环境下拉底部的「全部项目…」。
    expect(composer).toContain("props.onOpenProjectBrowser?.(event.currentTarget);");
    expect(appSurface).toContain("onOpenProjectBrowser={(trigger) => { chipTriggerRef.current = trigger; openChipPopover(); }}");
  });
});

describe("首页主区域：规范数值", () => {
  it("logo 44px、问候语 Noto Serif SC/500/34px/字距 1px、按钮 14px", () => {
    const css = read("../src/renderer/components/home-stage.css");
    expect(css).toMatch(/\.home-stage-mark\s*{[^}]*width:\s*44px/s);
    expect(css).toMatch(/\.home-stage-mark\s*{[^}]*height:\s*44px/s);
    // 2026-12-05 契约变更（阶段 2 第 9 项字体统一）：字体栈收敛到 tokens.css 的 --font-serif，
    // 消费点只写 var()。家族断言随事实搬到唯一定义处，强度不变（仍是精确前缀匹配）：
    // 中文衬线首选 Songti SC —— 仓库自带 Noto Serif 只含拉丁子集，混排会导致中英文笔画不一致。
    expect(css).toMatch(/\.home-stage-greeting\s*{[^}]*font-family:\s*var\(--font-serif\)/s);
    expect(read("../src/renderer/tokens.css")).toMatch(/--font-serif:\s*"Songti SC"/);
    expect(css).toMatch(/\.home-stage-greeting\s*{[^}]*font-weight:\s*500/s);
    expect(css).toMatch(/\.home-stage-greeting\s*{[^}]*font-size:\s*34px/s);
    expect(css).toMatch(/\.home-stage-greeting\s*{[^}]*letter-spacing:\s*1px/s);
    // 2026-12-01：快捷按钮那一排已下架（自动模式进了输入框底行），
    // 所以不再有独立的 .home-stage-quick-btn 字号规则；外观跟底行控件（.attach-btn）一致。
    expect(css).toContain('.composer-chin [data-quick="auto"] > svg');
  });

  it("首页样式零字面色值（颜色一律走 token）", () => {
    const css = read("../src/renderer/components/home-stage.css");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/rgba?\(/);
  });

  it("外壳保留 data-surface-mode（parity 探针据此判模式切换生效）", () => {
    // 这条是 2026-12-01 实测踩出来的：重写首页时把该属性删了，
    // parity 探针的「切到 claude 模式」直接超时。
    expect(readRendererFile("components/NewSessionHome.tsx")).toContain("data-surface-mode={surfaceMode}");
    expect(appSurface).toContain("surfaceMode={activeId === null ? pendingSurfaceMode : surfaceMode}");
  });
});
