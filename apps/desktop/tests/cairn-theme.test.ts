// 规范角色 → 官方 CDS 令牌 的映射契约（2026-12-01《Agent 桌面端 UI 规范》）。
//
// 这条判卷钉的是**映射关系**，不是某几个 hex 字面量：
// 业主拍板「不新建暗色盘，沿用 CDS 官方灰阶，规范底色按角色映射到最接近的官方令牌」，
// 所以每个规范角色都指向一个**官方令牌名**（--gray-810 之类），不是抄一个 hex。
//
// 为什么要单独一条判卷
// ──────────────────────
// 暗色实际渲染值来自 cds-adapter.css（实测 --bg-100 解析成 `from var(--surface-1) h s l`
// → #151515），**不是** tokens.css 的暗色块 ⇒ 改 tokens.css 不会生效。
// 规范那套底色因此落在 cairn-theme.css（最后载入）。若这份映射被静默改掉，
// 界面会无声地退回官方盘——没有任何现有判卷会红。
//
// 「不新建暗色盘」这条约束本身也要钉住：每个角色必须指向官方令牌，
// 不能写成字面量 hex（那就成了新盘，官方升级时脱钩）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const theme = readFileSync(fileURLToPath(new URL("../src/renderer/cairn-theme.css", import.meta.url)), "utf8");
const official = readFileSync(
  fileURLToPath(new URL("../src/renderer/vendor/cds-official/tokens.css", import.meta.url)),
  "utf8",
);

describe("规范主题层（cairn-theme.css）", () => {
  it("规范角色逐个指向官方令牌，不许抄成字面量 hex", () => {
    // 角色 → 官方令牌名（右侧必须是 var(--官方名) 或 from var(--官方名) h s l）
    const expected: Readonly<Record<string, string>> = {
      "--cairn-surface-base": "--gray-810",
      "--cairn-surface-sidebar": "--gray-840",
      "--cairn-surface-raised": "--gray-750",
      "--cairn-surface-card": "--gray-800",
      "--cairn-surface-selected": "--gray-700",
      "--cairn-text-primary": "--text-primary",
      "--cairn-text-secondary": "--text-secondary",
      "--cairn-text-muted": "--gray-300",
      "--cairn-accent": "--clay",
      "--cairn-accent-ink": "--gray-810",
      "--cairn-focus-ring": "--gray-50",
    };
    for (const [role, officialName] of Object.entries(expected)) {
      const m = new RegExp(`${role}:\\s*([^;]+);`).exec(theme);
      expect(m, `角色 ${role} 未声明`).not.toBeNull();
      const value = m![1]!.trim();
      // 值必须引用官方令牌名
      expect(value, `${role} 应指向 ${officialName}`).toContain(`var(${officialName})`);
      // 且不许是字面量 hex/rgb —— 那就变成「新盘」了
      expect(value, `${role} 不许抄成字面量`).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });

  it("被引用的官方令牌在官方薄里真有定义（不许指向不存在的名字）", () => {
    const defined = new Set(
      [...official.matchAll(/(?:^|[{;])\s*(--[A-Za-z][\w-]*)\s*:/gm)].map((m) => m[1]),
    );
    const referenced = [...theme.matchAll(/from var\((--[\w-]+)\) h s l/g)].map((m) => m[1]!);
    const dangling = [...new Set(referenced)].filter((name) => !defined.has(name));
    expect(dangling).toEqual([]);
  });

  it("弱化文字不走官方 text-muted（它在浮起/选中面上不过 AA）", () => {
    // 官方 muted（暗 = gray-400 #898781）在 gray-750 上 3.90:1、gray-700 上 3.27:1，
    // 不过 AA 4.5:1；gray-300 #a5a49a 在五个面上是 4.69–7.09:1。业主裁「统一用 gray-300」。
    const muted = /--cairn-text-muted:\s*([^;]+);/.exec(theme)?.[1] ?? "";
    expect(muted).toContain("var(--gray-300)");
    expect(muted).not.toContain("text-muted");
  });

  it("强调色上的文字是深字（gray-810），不是官方 --on-accent 白字", () => {
    // 白字在 clay #d97757 上只有 3.12:1（仅够非文本 3:1）；深字 5.34:1 过 AA。
    const ink = /--cairn-accent-ink:\s*([^;]+);/.exec(theme)?.[1] ?? "";
    expect(ink).toContain("var(--gray-810)");
    expect(ink).not.toContain("on-accent");
    // 语义位桥接也要把强调色上的前景指向同一个深字
    expect(theme).toMatch(/--fg-on-accent:\s*var\(--cairn-accent-ink\);/);
  });

  it("焦点环走中性色（不用 --clay），但**不能去掉**", () => {
    // 业主裁「键盘焦点环用中性色（主文字色的低透明度描边），不用强调色，也不能去掉」。
    expect(theme).toMatch(/--cairn-focus-ring:\s*from var\(--gray-50\) h s l;/);
    // 2026-12-03 业主第 1 条：全站中性色，亮色也不再落回官方控件蓝。
    expect(theme).not.toMatch(/--cairn-focus-ring:\s*var\(--accent-control\)/);
    // 焦点环的三个 token 在亮暗两套里都有定义（缺一个 ⇒ 亮色下焦点不可见）
    const darkBlock = theme.slice(theme.indexOf('html[data-theme="dark"]'));
    for (const name of ["--cairn-focus-ring", "--cairn-focus-ring-alpha", "--cairn-focus-glow-alpha"]) {
      expect(theme, `${name} 未声明`).toContain(name);
      expect(darkBlock, `暗色块缺 ${name}`).toContain(name);
    }
  });

  it("卡片背景与主背景只差 2 个色阶是**已知边界**，不是 bug（官方该区间无中间档）", () => {
    // 官方灰阶 750 → 800 之间没有中间档；候选 gray-750 等于「浮起背景」，
    // 业主明确指示不要改成 gray-750（会把卡片抬到输入框同一档）。故保持 gray-800。
    expect(theme).toMatch(/--cairn-surface-card:\s*from var\(--gray-800\) h s l;/);
    expect(theme).toMatch(/--cairn-surface-base:\s*from var\(--gray-810\) h s l;/);
    // 官方薄里 gray-750 与 gray-800 之间确实没有档（这条是本注释的事实依据）
    const grays = new Set(
      [...official.matchAll(/--gray-(\d+):/g)].map((m) => Number(m[1])),
    );
    const between = [...grays].filter((n) => n > 750 && n < 800);
    expect(between, "官方灰阶在 750–800 之间若已有中间档，本条断言要重估").toEqual([]);
  });

  it("语义位桥接把组件消费的既有语义名接到规范角色（组件不改也能吃到新盘）", () => {
    // 桥接必须在 body 作用域（与 cds-adapter.css 同特异性、靠载入顺序取胜）：
    // 若只写 html 作用域，body 上适配层自己的声明会盖掉继承值 ⇒ 本层等于没生效。
    expect(theme).toMatch(/body\[data-dsh-claude-style\]\[data-ds-dark-theme\]\s*\{[^}]*--bg-100:/);
    // 桥接的每个目标都要有对应的角色定义
    for (const role of ["--cairn-surface-base", "--cairn-surface-sidebar", "--cairn-surface-card",
      "--cairn-surface-raised", "--cairn-text-primary", "--cairn-text-secondary",
      "--cairn-text-muted", "--cairn-border-subtle", "--cairn-border-control", "--cairn-accent-ink"]) {
      expect(theme, `角色 ${role} 未定义`).toContain(role);
    }
  });
});

describe("强调色收敛（2026-12-01 规范：只用一个强调色，而且只出现在少数几处）", () => {
  const theme = readFileSync(new URL("../src/renderer/cairn-theme.css", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/renderer/components/home-stage.css", import.meta.url), "utf8");

  it("暗色的 --accent-brand 被重定向到中性档（选中/开关/滑杆不再吃橙色）", () => {
    // 这个令牌被 83 处消费在「这里被选中 / 正在运行」这类状态标记上。
    // 让它继续等于 --clay，整屏到处是橙，强调色就不强调任何东西了。
    expect(theme).toContain("--accent-brand: from var(--gray-700) h s l;");
    expect(theme).toContain("--accent-brand-ink: from var(--gray-50) h s l;");
  });

  it("真强调色只走 --cairn-accent，且只有三处消费", () => {
    // 三处：logo / 发送按钮底色 / 开启自动模式图标。
    // 判据是**消费点**不是字面量：多一处就说明强调色又扩散了。
    const accentConsumers = [
      ...styles.matchAll(/hsl\(var\(--cairn-accent\)\)/g),
      ...home.matchAll(/hsl\(var\(--cairn-accent\)\)/g),
    ];
    expect(accentConsumers.length, "styles.css + home-stage.css 里的 --cairn-accent 消费点").toBe(3);
    // 逐个点名（顺序无关，但要都能找到）。
    expect(home).toContain("color: hsl(var(--cairn-accent));");                       // logo
    // 自动模式图标：2026-12-01 改成常驻强调色（规范把它列为三处之一，激活与否都该认得出）。
    // 2026-12-01 业主：自动模式挪进输入框底部行（ComposerChin 的 auto 槽位），选择器跟着换。
    expect(home).toContain(".composer-chin [data-quick=\"auto\"] > svg");        // 自动模式图标
    expect(styles).toContain("background: hsl(var(--cairn-accent)); color: hsl(var(--fg-on-accent));"); // 发送按钮
  });

  it("发送按钮不走被重定向的 --accent-brand（那是状态标记的令牌）", () => {
    // 发送按钮底色若写 --accent-brand，收敛后它会变中性灰 —— 规范点名的第二处就丢了。
    // 先剥注释：说明文字里提到这个令牌名不算消费（否则注释自己会被判成违规）。
    const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
    const sendBtn = stripComments(styles.slice(styles.indexOf(".send-btn {"), styles.indexOf(".send-btn:hover")));
    expect(sendBtn).toContain("--cairn-accent");
    expect(sendBtn).not.toContain("--accent-brand");
  });
});
