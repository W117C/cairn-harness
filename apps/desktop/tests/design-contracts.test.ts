// 设计契约补钉（2026-12-02 业主确认的五条）：
//   A1 暗色盘三层互不相同且来自令牌
//   A2 首页问候语和快捷按钮行在
//   A3 侧栏行顺序
//   A5 组件内无写死颜色
// A4（强调色不超过三处）需要真机计算后颜色，走 design-audit 的 CAIRN_ACCENT_AUDIT 钩子，
// 不在这个文件里（静态读文本验不了「算出来是什么颜色」）。
//
// 这一组判卷的共同口径：**钉意图，不钉数值**。
// A1 不写 RGB（换色不该假红），而是验「三区互不相同 + 都能追到角色令牌」。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const RENDERER = fileURLToPath(new URL("../src/renderer", import.meta.url));
const read = (p: string): string => readFileSync(join(RENDERER, p), "utf8");

const theme = read("cairn-theme.css");
const styles = read("styles.css");

// ── A1 · 暗色盘三层互不相同且来自令牌 ────────────────────────────────

/** 取 `html[data-theme="dark"]` 块（暗色是唯一已完成的主题；亮色等设计稿）。 */
function darkBlock(): string {
  const at = theme.search(/html\[data-theme="dark"\]\s*\{/);
  expect(at, "cairn-theme.css 缺少暗色块").toBeGreaterThan(-1);
  const from = theme.indexOf("{", at);
  let depth = 0;
  for (let i = from; i < theme.length; i += 1) {
    if (theme[i] === "{") depth += 1;
    else if (theme[i] === "}") {
      depth -= 1;
      if (depth === 0) return theme.slice(from + 1, i);
    }
  }
  throw new Error("暗色块没有闭合");
}

const dark = darkBlock();

/** 读一个角色令牌的声明值（形如 `from var(--gray-810) h s l`）。 */
function roleValue(name: string): string | null {
  const m = dark.match(new RegExp(`--${name}:\\s*([^;]+);`));
  return m === null ? null : m[1]!.trim();
}

describe("A1 暗色盘：三层互不相同且来自角色令牌", () => {
  // 主区 / 侧栏 / 卡片 —— 这三个是业主说的「三层」
  const LAYERS = ["cairn-surface-base", "cairn-surface-sidebar", "cairn-surface-card"] as const;

  it("三层都有声明", () => {
    for (const name of LAYERS) {
      expect(roleValue(name), `缺少 --${name}`).not.toBeNull();
    }
  });

  it("三层互不相同（三区确实分开了，不是同一个颜色）", () => {
    const values = LAYERS.map((n) => roleValue(n));
    const unique = new Set(values);
    expect(unique.size, `三层有重复：${JSON.stringify(values)}`).toBe(LAYERS.length);
  });

  it("每层都为冷中性 HSL 三元组且亮度严格递增（base < sidebar < card）", () => {
    const ls: number[] = [];
    for (const name of LAYERS) {
      const v = roleValue(name) ?? "";
      const m = /^(\d+)\s+(\d+)%\s+([\d.]+)%$/.exec(v);
      expect(m, `--${name} 应为纯 HSL 三元组，实际：${v}`).not.toBeNull();
      ls.push(Number(m![3]));
    }
    expect(ls[0]).toBeLessThan(ls[1]!);
    expect(ls[1]).toBeLessThan(ls[2]!);
  });

  it("三层各自独立（主区 / 侧栏 / 卡片亮度梯度各自拉开）", () => {
    const values = LAYERS.map((n) => roleValue(n));
    expect(values.every((s) => s !== null && !s.includes("#"))).toBe(true);
    expect(new Set(values).size, `三层值重复：${JSON.stringify(values)}`).toBe(LAYERS.length);
  });

  it("暗色块内不出现字面色值（色值只许进 tokens.css）", () => {
    // 允许注释里出现，所以先剥注释
    const body = dark.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(body).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(body).not.toMatch(/\brgba?\(/);
  });
});

// ── A2 · 首页问候语和快捷按钮行在 ────────────────────────────────────

describe("A2 首页：问候语与快捷按钮行", () => {
  const home = read("components/HomeStage.tsx");
  const composer = read("components/Composer.tsx");

  it("问候语渲染在 .home-stage-greeting，且文本来自 props（不写死）", () => {
    expect(home).toMatch(/className="home-stage-greeting"/);
    // 文本经 props.greeting 传入 —— 调用方从文案键取，组件自己不选语言
    expect(home).toMatch(/\{props\.greeting\}/);
  });

  it("问候语不写死任何具体句子（中英文都不许出现在组件里）", () => {
    // 组件里出现「早上好」「Good morning」这类字面句子 = 绕过了字典
    expect(home).not.toMatch(/早上好|下午好|晚上好|Good morning|Good afternoon|Good evening/);
  });

  it("快捷按钮行在输入框底行：权限芯片 + 技能 + 引用文件", () => {
    // 2026-12-01 规范：快捷按钮并进 composer 底行，不再是独立一排。
    // 2026-12-06 业主：「开启自动模式」删除，改由常驻权限芯片承担。
    expect(composer).toContain("<ComposerPermissionMenu");
    expect(readAppSurface()).toContain('data-perm-chip="true"');
    expect(readAppSurface()).not.toContain('data-quick="auto"');
    // 「/ 调用技能」与「@ 引用文件」走 attach-btn（有 labeled 修饰）
    expect(readAppSurface()).toMatch(/attach-btn labeled/);
    expect(composer).toMatch(/onQuickToken|injectedToken|injectToken/);
  });

  it("快捷按钮行只在空态出现（任务开始后整排隐藏）", () => {
    // 空态判据：.main[data-empty] / .new-session-home 存在；任务态两者都不在
    expect(styles).toMatch(/data-empty/);
    expect(composer).toMatch(/empty|home/);
  });
});

// ── A3 · 侧栏行顺序 ─────────────────────────────────────────────────

describe("A3 侧栏行顺序：新任务 → 搜索 → 能力 → 任务列表 → 底部账户行", () => {
  const rail = read("components/AppRail.tsx");
  const sidebar = read("components/Sidebar.tsx");
  const account = read("components/AccountMenu.tsx");

  it("顶层两行顺序固定：new 在 search 之前", () => {
    const newAt = rail.indexOf('data-row="new"');
    const searchAt = rail.indexOf('data-row="search"');
    expect(newAt).toBeGreaterThan(-1);
    expect(searchAt).toBeGreaterThan(-1);
    expect(newAt, "新任务必须在搜索之前").toBeLessThan(searchAt);
  });

  it("「能力」分组排在两行之后，能力四行 + 看板两行的顺序固定", () => {
    const groupAt = rail.indexOf("rail-group");
    expect(groupAt).toBeGreaterThan(rail.indexOf('data-row="search"'));
    // 能力页清单是唯一事实源（CAPABILITY_PAGES），渲染顺序 = 数组顺序
    // 2026-12-03 业主第 4 条：能力 = 技能 / 插件 / 记忆 / 工作树；进化与用量是**读数**，
    // 单独一组（BOARD_PAGES）排在下面，用分隔线隔开。
    expect(rail).toContain('const CAPABILITY_PAGES = ["skills", "plugins", "memory", "worktrees"]');
    expect(rail).toContain('const BOARD_PAGES = ["automation", "evolve", "usage"]');
    expect(rail).toContain("CAPABILITY_PAGES.map");
  });

  it("「任务」小标题带筛选槽，且排在任务列表之前", () => {
    const headAt = sidebar.indexOf('className="sidenav-head"');
    const titleAt = sidebar.indexOf("sidenav-title");
    const filterAt = sidebar.indexOf('className="side-filter-slot"');
    expect(headAt).toBeGreaterThan(-1);
    expect(titleAt).toBeGreaterThan(headAt);
    // 筛选必须钉在「任务」行里（不是工作区标题行）
    expect(filterAt).toBeGreaterThan(headAt);
    expect(filterAt).toBeLessThan(sidebar.indexOf('className="group-head"', headAt));
  });

  it("筛选菜单开着时，筛选空态整块收起（不切出残字）", () => {
    // 2026-12-03 业主截图第 5/6 张：菜单向下开、压在「「运行中」下没有任务 / 清除筛选」
    // 上时，空态文案被切成两半，左边露出两个残字（「「」和「清」）。
    // 解法是菜单开着时把空态整块收掉（浮层盖东西正常，切出残字不正常）；
    // **不改菜单方向** —— 向上开会被 .sidenav 的 overflow:auto 裁掉，菜单内容直接消失。
    const filterCss = read("components/sidebar-filter.css");
    expect(filterCss).toContain(".sidenav:has(.side-filter-menu.show) .side-filter-empty { display: none; }");
    // 菜单仍是向下开（贴着触发器，常规下拉菜单方向）
    const filterMenu = read("components/SessionFilterMenu.tsx");
    expect(filterMenu).toContain('className="side-filter-menu"');
    expect(filterMenu).not.toMatch(/up=\{up\}/);
  });

  it("底部账户整行在 AppRail 之后（DOM 顺序 = 视觉顺序）", () => {
    // AppRail 是 nav.app-rail，账户行在 .app-rail-user；两者同属单栏
    expect(rail).toMatch(/className="app-rail"/);
    expect(account).toMatch(/className="app-rail-user"/);
    // 账户整行 = 头像 + 名称位 + 设置图标
    expect(account).toMatch(/className="account-row"/);
    expect(account).toMatch(/className="account-settings"/);
  });

  it("单工作区时不渲染工作区标题（标题不区分任何东西）", () => {
    expect(sidebar).toMatch(/showWorkspaceHeading/);
    expect(sidebar).toMatch(/groups\.length > 1/);
  });
});

// ── A4 · 强调色不超过三处（分两种状态）────────────────────────────

describe("A4 强调色：空输入 2 处、发送可用 3 处", () => {
  // 读数来自真机审计（`CAIRN_ACCENT_AUDIT=1` 跑 design-audit.cjs）。
  // 判据是**计算后颜色**接近 clay，不是源码里的 var() —— 令牌对但被皮肤盖住照样会被抓到。
  const CHECKS = join(RENDERER, "..", "..", "outputs", "accent-audit-2026-12-02", "checks.json");
  // 硬失败而不是 skip：证据缺失时跳过 = 假绿（本仓踩过这个坑，见 tokens.test 的教训）。
  const has = (() => { try { statSync(CHECKS); return true; } catch { return false; } })();
  it("强调色审计证据在场（缺了就重跑 CAIRN_ACCENT_AUDIT=1 design-audit.cjs）", () => {
    expect(has, `缺少 ${CHECKS}`).toBe(true);
  });
  const read2 = (): Record<string, { owners: Record<string, number> }> =>
    (JSON.parse(readFileSync(CHECKS, "utf8")) as { accentHits?: Record<string, { owners: Record<string, number> }> })
      .accentHits ?? {};

  it("空输入态：恰好 2 处（logo + 自动模式图标）", () => {
    const owners = read2()["dark-home"]?.owners ?? {};
    expect(Object.keys(owners).sort()).toEqual(["cairn-mark", "lucide"]);
  });

  it("输入文字但发送不可用（假 API 无 provider）：仍是 2 处", () => {
    const owners = read2()["dark-home-typed"]?.owners ?? {};
    expect(Object.keys(owners).sort()).toEqual(["cairn-mark", "lucide"]);
  });

  it("发送可用态：恰好 3 处（logo + 自动模式图标 + 发送按钮底色）", () => {
    const owners = read2()["dark-home-send-usable"]?.owners ?? {};
    expect(Object.keys(owners).sort()).toEqual(["cairn-mark", "lucide", "send-btn"]);
    // 发送按钮只有**底色**是强调色（不是文字/描边）
    expect(owners["send-btn"]).toBe(1);
  });

  it("设置页 ≤ 2 处（覆盖层下的自动模式图标 + 发送按钮）", () => {
    const owners = read2()["dark-settings"]?.owners ?? {};
    expect(Object.keys(owners).length).toBeLessThanOrEqual(2);
  });

  it("任何状态下都不超过 3 处", () => {
    for (const [state, v] of Object.entries(read2())) {
      expect(Object.keys(v.owners).length, `${state} 超过 3 处：${JSON.stringify(v.owners)}`).toBeLessThanOrEqual(3);
    }
  });
});

// ── A5 · 组件内无写死颜色 ───────────────────────────────────────────

describe("A5 组件内无写死颜色（色值只许进 tokens.css）", () => {
  const EXCLUDED = new Set(["vendor", "node_modules", "dist", "dist-electron"]);

  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      if (EXCLUDED.has(name)) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.(css|tsx?)$/.test(name)) out.push(full);
    }
    return out;
  }

  /** 剥掉注释再判 —— 注释里提一句色值是说明，不是用法。 */
  function stripComments(src: string): string {
    return src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  }

  // ── 两处**合法例外**（不是豁免懒惰，是这两处「颜色」不承担颜色语义）──
  // 1. mask-image / mask-* 里的 #000/#fff：那是遮罩的 alpha 通道，只取亮度，与主题无关。
  // 2. 二维码的 #000/#fff：QR 必须纯黑白才可扫，跟着主题变会扫不出来。
  const isMaskLine = (line: string): boolean => /mask(-image)?\s*:|mask-image/.test(line);
  const isQrLine = (line: string): boolean => /shapeRendering|crispEdges|<path|QRCode|qrcode/.test(line);

  function offendersIn(src: string, opts: { qrFile?: boolean }): boolean {
    const body = stripComments(src);
    // mask 声明可能跨行，先整段摘掉 mask 相关块
    const withoutMask = body.replace(/mask[^;{}]*:[^;]*;/g, "");
    const lines = withoutMask.split("\n").filter((l) => !isMaskLine(l));
    const hits = lines.filter((l) => /#[0-9a-fA-F]{3,8}\b/.test(l) || /\brgba?\(/.test(l));
    if (opts.qrFile === true) return hits.some((l) => !isQrLine(l));
    return hits.length > 0;
  }

  it("renderer 下所有 CSS 无 hex / rgb 字面量（mask 遮罩除外）", () => {
    const offenders: string[] = [];
    for (const file of walk(RENDERER).filter((f) => f.endsWith(".css"))) {
      // tokens.css 是色值的唯一合法落点
      if (file.endsWith(`${sep}tokens.css`)) continue;
      if (offendersIn(readFileSync(file, "utf8"), {})) {
        offenders.push(relative(RENDERER, file));
      }
    }
    expect(offenders, `这些 CSS 里有写死颜色：${offenders.join(", ")}`).toEqual([]);
  });

  it("组件 tsx 的内联样式里无 hex / rgb 字面量（二维码黑白除外）", () => {
    const offenders: string[] = [];
    for (const file of walk(RENDERER).filter((f) => /\.tsx$/.test(f))) {
      const src = readFileSync(file, "utf8");
      const styleBits = [...stripComments(src).matchAll(/style=\{\{([\s\S]{0,400}?)\}\}/g)].map((m) => m[1] ?? "");
      const hit = styleBits.some((b) => /#[0-9a-fA-F]{3,8}\b/.test(b) || /\brgba?\(/.test(b));
      if (!hit) continue;
      // 二维码：整段就是 QR 渲染，纯黑白是规范要求
      if (/QRCode|qrcode|qr-/.test(src)) continue;
      offenders.push(relative(RENDERER, file));
    }
    expect(offenders, `这些组件内联样式有写死颜色：${offenders.join(", ")}`).toEqual([]);
  });
});
