// CDS 一比一判卷（2026-10-27）：
// 事实源是 `src/renderer/vendor/cds-official/tokens.css`——Claude Desktop 3.6556.2 里
// 逐字节取出的官方 vanilla 令牌样式薄（来源与 sha256 见同目录 UPSTREAM.json）。
//
// 为什么判卷读**两个文件**而不是只读 adapter：
//   ① 判「我们没改官方那 1021 条声明」= 官方文件 sha256 对得上（染改官方值不行）；
//   ② 判「adapter 真的接到了官方值上」= adapter 里每一条映射的右侧必须**解析得到**官方令牌。
//   只判 ①，adapter 可以完全不接；只判 ②，官方文件被改成我们的旧值也能绿。两条一起才成立。
//
// 纪律：adapter 的映射表是**声明式**的（右值只许是 var(--官方名)），
// 这样「一比一」不是靠人眼比对 hex，而是靠这条判卷在每次改色时挡住漂移。
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { evidenceMissingMessage, staleEvidenceReason } from "./helpers/renderer-evidence";

const officialPath = fileURLToPath(new URL("../src/renderer/vendor/cds-official/tokens.css", import.meta.url));
const upstreamPath = fileURLToPath(new URL("../src/renderer/vendor/cds-official/UPSTREAM.json", import.meta.url));
const adapterPath = fileURLToPath(new URL("../src/renderer/cds-adapter.css", import.meta.url));
const mainPath = fileURLToPath(new URL("../src/renderer/main.tsx", import.meta.url));
const entry = readFileSync(mainPath, "utf8");

// 真机取料（`electron scripts/cds-values-probe.cjs` 现跑）。缺席时相关断言 skip 并明说不算通过。
// 把 getComputedStyle 的 `rgb(r, g, b)` / `color(srgb r g b)` 归一成 hex，便于和官方取值逐字比对。
// 2026-11-29：7.37095.0 的官方面经 adapter 相对色映射后，Chrome 会把 body 面色回报成
// color(srgb …) 形态（0–1 浮点），数值与官方 hex 逐字相等（#fcfcfb = 0.988235/0.988235/0.984314）。
// color(srgb …) 的通道是 0–1 浮点（×255 取整）；rgb() 的通道已是 0–255 整数。两条归一化路径。
function srgbByte(channel: string): string {
  return Math.round(Number(channel) * 255).toString(16).padStart(2, "0");
}
function rgbByte(channel: string): string {
  return Number(channel).toString(16).padStart(2, "0");
}
const HEX_HASH = String.fromCharCode(35);
function hex(rgb: string): string {
  const channels = rgb.startsWith("color(srgb")
    ? rgb.slice(11).replace(")", "").trim().split(" ").filter((part) => part !== "").map(srgbByte)
    : rgb.slice(rgb.indexOf("(") + 1, rgb.indexOf(")")).split(",").map((part) => rgbByte(part.trim()));
  if (channels.length < 3 || channels.some((part) => part === "" || Number.isNaN(Number.parseInt(part, 16)))) {
    throw new Error("不是 rgb()/color(srgb) 结果: ".concat(rgb));
  }
  return [HEX_HASH, channels[0], channels[1], channels[2]].join("");
}

const measuredPath = fileURLToPath(new URL("../outputs/cds-parity-verify/values.json", import.meta.url));
const hasMeasured = existsSync(measuredPath);
const measured = (hasMeasured ? JSON.parse(readFileSync(measuredPath, "utf8")) : {}) as {
  appRendered?: boolean;
  officialSheetLoaded: boolean;
  rendererDigest?: string;
  buildFresh?: boolean;
  light: { tokens: Record<string, string>; paint?: Record<string, string | null> };
  dark: { tokens: Record<string, string>; paint?: Record<string, string | null> };
};

// 摘要规格住在 tests/helpers/renderer-evidence.ts（与 scripts/lib/renderer-evidence.cjs
// 同一份）：四个真机判卷共用一处复算，漂移会以「证据过期」红出来，不会静默放绿。

const official = readFileSync(officialPath, "utf8");
const adapter = readFileSync(adapterPath, "utf8");
const upstream = JSON.parse(readFileSync(upstreamPath, "utf8")) as {
  files: readonly { file: string; sha256: string; bytes: number }[];
  tokenDeclarationCount: number;
  uniqueTokenNames: number;
};

/** 从一整张样式薄里取某个选择器块内的声明（同名多次出现时全部返回，按出现顺序）。 */
function declarationsIn(css: string, selector: string, name: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    // 选择器必须**整段相等**才取它的块，不能用子串匹配：
    // 上游 7.37095.0 把 `:root` 写成 `:root,[data-mode=light],[data-mode=dark],[data-mode=system]`
    // （多档选择器合并成一条规则），子串匹配会把 `:root` 命中到 `:root,[data-mode=…]` 那一块上——
    // 那一块里没有 surface/page-bg，取到的就是 undefined，判卷报「官方值没了」这种假象。
    const at = css.indexOf(selector, from);
    if (at < 0) return out;
    // 确认这是一段**选择器**而不是声明值/标识符里恰好含 ":root"：
    // 前一个非空白字符必须是 `{`、`}` 或 `,`（选择器列表里的逗号）之一。
    const before = css.slice(0, at).replace(/\s+$/, "");
    const prev = before.at(-1);
    if (prev !== "{" && prev !== "}" && prev !== ",") {
      from = at + selector.length;
      continue;
    }
    // 后面必须紧跟 `{`（或选择器列表里的 `,`）——不能是 `:root-other` 这种更长标识符。
    const after = css.slice(at + selector.length);
    if (!/^\s*[,{]/.test(after)) {
      from = at + selector.length;
      continue;
    }
    const open = css.indexOf("{", at);
    if (open < 0) return out;
    let depth = 0;
    let i = open;
    for (; i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const block = css.slice(open, i + 1);
    // 声明同样不许要求「行首」：上游把整张薄压成**单行**，
    // 旧写法 `^\s*--x\s*:` 在多行薄上成立、在单行薄上恒不命中 ⇒ 计数读成 0。
    const re = new RegExp(`(?:^|[{;])\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:\\s*([^;]+);`, "m");
    const match = block.match(re);
    if (match !== null) out.push(match[1].trim());
    from = i + 1;
  }
  return out;
}

describe("官方 CDS 令牌薄未被改写", () => {
  it("sha256 与 UPSTREAM.json 记录一致（改了官方值这条先红）", () => {
    const actual = createHash("sha256").update(official).digest("hex");
    const declared = upstream.files.find((file) => file.file === "tokens.css");
    expect(declared).toBeDefined();
    expect(actual).toBe(declared?.sha256);
    expect(Buffer.byteLength(official)).toBe(declared?.bytes);
  });

  it("薄是纯 CSS：止点落在闭合花括号，不许混进压缩 JS（第 1175 页事故）", () => {
    // 5.1231.2 把样式薄改成多段模板串拼接（`,b=`</style>...）；旧抽取器用 </style> 当止点，
    // 把 5 字节 JS 混进 tokens.css ⇒ sha 对得上、判卷全绿，但 PostCSS/Vite 构建当场红。
    // sha/条数都查不出这一类：必须直接钉「文件是一张 CSS 表」这件事。
    const trimmed = official.trimEnd();
    expect(trimmed.endsWith("}"), `官方薄末尾不是闭合花括号：${JSON.stringify(trimmed.slice(-24))}`).toBe(true);
    expect(official).not.toContain("`,b=`");
    expect(official).not.toContain("</style>");
    expect(official).not.toMatch(/^\s*[A-Za-z_$][\w$]*\s*=\s*[`'"{]/m);
  });
  it("声明条数与唯一令牌名数与抽取记录一致（只准随重新抽取变化，不准手改）", () => {
    // 计数不许依赖「声明在行首」：上游 7.37095.0 起把整张薄压成**单行**，
    // 旧写法 `^\s*--x\s*:` 在多行薄上成立、在单行薄上只认到第一条 ⇒ 读数错成 1。
    // 改按「声明前必须是 `{` 或 `;`」计数——那是 CSS 语法本身，与排版无关。
    const all = [...official.matchAll(/(?:^|[{;])\s*(--[A-Za-z][\w-]*)\s*:/gm)].map((m) => m[1] as string);
    expect(all.length).toBe(upstream.tokenDeclarationCount);
    expect(new Set(all).size).toBe(upstream.uniqueTokenNames);
  });
});

describe("adapter 的每条映射都解析到官方令牌（不是我们的旧字面量）", () => {
  /** adapter 声明块里的 `--cairn-x: var(--官方名);` 形式映射。 */
  // 2026-12-05：先留**未过滤**的全部声明。原来只留了 mappings（已滤成 var/from var 两种形状），
  // 下面「没有一条映射把官方值抄成字面量」再拿 mappings 去筛字面量 ⇒ 字面量早在第 150 行就被滤掉了，
  // 那条断言**恒真**（实测注入 `--bg-999: #fcfcfb;` 仍绿）。空转断言比没有断言更坏：它制造「有人在管」的错觉。
  const allDeclarations = [...adapter.matchAll(/^\s*(--[A-Za-z][\w-]*)\s*:\s*([^;]+);/gm)]
    .map((match) => ({ target: match[1], value: match[2].trim() }));
  const mappings = allDeclarations
    // 两种合法形状：`var(--官方名)` 直接转发；`from var(--官方名) h s l` 把整色拆成三元组。
    // 后者是 Cairn 颜色接口（hsl(var(--x))）与 CDS 整色值之间的桥，同样必须指向官方名。
    .filter((mapping) => mapping.value.startsWith("var(--") || mapping.value.startsWith("from var(--"));

  it("映射非空（空表会让下面每条恒真）", () => {
    expect(mappings.length).toBeGreaterThanOrEqual(24);
  });

  it("每条 var(--x) 的 x 在官方薄里真有定义", () => {
    const defined = new Set(
      [...official.matchAll(/(?:^|[{;])\s*(--[A-Za-z][\w-]*)\s*:/gm)].map((match) => match[1]),
    );
    const dangling = mappings
      .map((mapping) => mapping.value.replace(/^from\s+/, "").replace(/^var\(\s*/, "").replace(/[\s,)].*$/, ""))
      .filter((name) => !defined.has(name));
    expect(dangling).toEqual([]);
  });

  it("没有自引用（`--x: var(--x)` 在 CSS 里是循环 ⇒ 声明作废 ⇒ 组件拿到空值）", () => {
    const circular = mappings.filter((mapping) =>
      new RegExp(`var\\(\\s*${mapping.target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\)`).test(mapping.value),
    );
    expect(circular).toEqual([]);
  });

  it("没有一条映射把官方值抄成字面量（抄成字面量会让官方升级时静默脱钩）", () => {
    // 读**未过滤**的 allDeclarations：字面量声明根本进不了 mappings，拿它筛永远是空数组。
    // 唯一的例外是适配器自己的作用域标记（它不映射官方值，只是给本层起个名字）。
    const ALLOWED_LITERALS = new Set(["--cairn-cds-scope"]);
    const literal = allDeclarations
      .filter((d) => !ALLOWED_LITERALS.has(d.target))
      .filter((d) => /#[0-9a-f]{3,8}\b|^\d+(\.\d+)?%?\s/i.test(d.value));
    expect(literal, "这些声明把官方值抄成了字面量；改成 var(--官方名) 或 from var(--官方名) h s l").toEqual([]);
    // 自证：白名单本身也得真的用得上（否则它是死名单）。
    // 注意 `--cairn-cds-scope` 写在单行 `:root { … }` 里，行首锚定的 allDeclarations 抓不到它——
    // 所以这条自证直接扫原文，不借 allDeclarations 的匹配规则（否则它自己会变成死断言）。
    for (const name of ALLOWED_LITERALS) {
      expect(adapter.includes(name), `白名单里的 ${name} 在 adapter 里已不存在；删掉这条豁免`).toBe(true);
    }
  });
});

describe("主题样式接线（codex-palette 首个载入，cairn-theme 最后压底）", () => {
  it("main.tsx 以 codex-palette.css 起手、tokens/styles 在中间、cairn-theme.css 压底", () => {
    const at = (needle: string): number => entry.indexOf(needle);
    const palette = at('"./codex-palette.css"');
    const theme = at('"./cairn-theme.css"');
    expect(palette).toBeGreaterThan(-1);
    for (const mid of ['"./tokens.css"', '"./styles.css"', '"./components/session-header.css"']) {
      expect(at(mid)).toBeGreaterThan(palette);
      expect(at(mid)).toBeLessThan(theme);
    }
    const afterTheme = entry.slice(theme + '"./cairn-theme.css"'.length);
    const laterImports = [...afterTheme.matchAll(/^import "\.\/([^"]+\.css)";/gm)].map((match) => match[1]);
    expect(laterImports).toEqual([]);
  });

  it("adapter 把官方薄 import 进来（官方令牌因此真的进入产物）", () => {
    expect(adapter).toContain('@import "./vendor/cds-official/tokens.css"');
  });

  it("main.tsx 真的 load adapter+components 且在 cairn-theme 之前（断链一周没人响的补钉）", () => {
    const at = (needle: string): number => entry.indexOf(needle);
    const theme = at('"./cairn-theme.css"');
    for (const mid of ['"./cds-adapter.css"', '"./cds-components.css"']) {
      expect(at(mid), `main.tsx 缺 ${mid}（链路断了判卷照样绿）`).toBeGreaterThan(-1);
      expect(at(mid)).toBeLessThan(theme);
    }
    expect(at('"./cds-adapter.css"')).toBeLessThan(at('"./cds-components.css"'));
  });
});

describe("官方 CDS 的暗色靠 data-mode 划作用域，Cairn 的主题键必须两处都写", () => {
  it("官方薄里暗色块的选择器是 [data-mode=\"dark\"]（不是 data-theme）", () => {
    // 判的是**作用域键**，不判排版：上游 7.37095.0 把属性值去掉了引号（`[data-mode=dark]`）
    // 并把整张薄压成单行，旧正则（`[data-mode="dark"]` + 换行 + `[data-mode="system"]`）恒不命中。
    // 两种写法都认，但**只认 data-mode**：出现 data-theme 就红（那才是真的接错键）。
    expect(official).toMatch(/\[data-mode\s*=\s*"?dark"?\]/);
    expect(official).toMatch(/\[data-mode\s*=\s*"?system"?\]/);
    expect(official).not.toContain('data-theme="dark"');
  });

  it("themeKeysOf 同时产出 data-theme 与 data-mode（漏一个 ⇒ 暗色静默退回亮色）", async () => {
    const { themeKeysOf } = await import("../src/renderer/theme");
    expect(themeKeysOf("dark").attributes).toEqual({ "data-theme": "dark", "data-mode": "dark" });
    expect(themeKeysOf("light").attributes).toEqual({ "data-theme": "light", "data-mode": "light" });
    expect(themeKeysOf("dark").bodyDark).toBe(true);
    expect(themeKeysOf("light").bodyDark).toBe(false);
  });
});

describe("外壳画布按官方 surface 档位取（Claude 的页面/侧栏/接缝不在令牌里，由宿主定）", () => {
  it("surface-0..3 官方值是 gray-20/10/0/0 与暗色 900/850/830/800", () => {
    expect(declarationsIn(official, ":root", "--surface-0")[0]).toBe("var(--gray-20)");
    expect(declarationsIn(official, ":root", "--surface-1")[0]).toBe("var(--gray-10)");
    expect(declarationsIn(official, ":root", "--surface-2")[0]).toBe("var(--gray-0)");
    expect(declarationsIn(official, ":root", "--surface-3")[0]).toBe("var(--gray-0)");
  });

  it("页画布 --page-bg 缺省就等于 surface-0（官方 elevation 规则）", () => {
    expect(declarationsIn(official, ":root", "--page-bg")[0]).toBe("var(--surface-0)");
  });
});

describe("实测值对得上官方（证据来自真实 renderer 的 getComputedStyle，不是读 CSS 文本）", () => {
  it.skipIf(!hasMeasured)("官方调色板真的进了产物（gray-20 / gray-900 解析得出）", () => {
    expect(measured.officialSheetLoaded).toBe(true);
  });

  it("证据在场（随仓库入库；缺席即红——跳过不等于通过）", () => {
    // 从前这里是一条恒真断言（`typeof hasMeasured` 永远是 "boolean"）；它挡不住「删掉证据文件 ⇒
    // 整组 skip ⇒ 套件仍然全绿」。证据文件是入库件，缺席只可能是被删，所以这里必须红。
    expect(
      hasMeasured,
      evidenceMissingMessage("outputs/cds-parity-verify/values.json", "electron scripts/cds-values-probe.cjs outputs/cds-parity-verify/values.json"),
    ).toBe(true);
  });

  it.skipIf(!hasMeasured)("surface 四档亮色 = gray-20 / gray-10 / gray-0 / gray-0", () => {
    expect(hex(measured.light.tokens["--surface-0"])).toBe("#f9f9f7");
    expect(hex(measured.light.tokens["--surface-1"])).toBe("#fcfcfb");
    expect(hex(measured.light.tokens["--surface-2"])).toBe("#ffffff");
    expect(hex(measured.light.tokens["--surface-3"])).toBe("#ffffff");
  });

  it.skipIf(!hasMeasured)("surface 四档暗色 = gray-900 / gray-850 / gray-830 / gray-800", () => {
    expect(hex(measured.dark.tokens["--surface-0"])).toBe("#0b0b0b");
    expect(hex(measured.dark.tokens["--surface-1"])).toBe("#151515");
    expect(hex(measured.dark.tokens["--surface-2"])).toBe("#1a1a19");
    expect(hex(measured.dark.tokens["--surface-3"])).toBe("#20201f");
  });

  it.skipIf(!hasMeasured)("clay 亮暗同值（模式稳定色阶），accent 的 bg 双主题相反", () => {
    expect(hex(measured.light.tokens["--clay"])).toBe("#d97757");
    expect(hex(measured.dark.tokens["--clay"])).toBe("#d97757");
    expect(hex(measured.light.tokens["--bg-accent"])).toBe("#cde2fb");
    expect(hex(measured.dark.tokens["--bg-accent"])).toBe("#032042");
  });

  it.skipIf(!hasMeasured)("刻度：--radius 8px(0.5rem) / --h-control 32px(2rem)", () => {
    expect(measured.light.tokens["--radius"]).toBe("8px");
    expect(measured.light.tokens["--h-control"]).toBe("32px");
  });
});

describe("画出来的颜色 = 官方档位（2026-10-28 补：令牌对但元素被皮肤盖住的假通过）", () => {
  // 教训：先前只量 `--surface-*` 令牌，全绿；实际截图暗色整屏却是皮肤近似色 #141413。
  // 这组断言量 `.side` / body / `[data-composer-card]` 的**实际背景色**，且要求 appRendered。
  const m = measured as unknown as {
    appRendered?: boolean;
    light: { paint?: Record<string, string | null> };
    dark: { paint?: Record<string, string | null> };
  };

  it.skipIf(!hasMeasured)("探针必须真的把界面渲染出来（渲染失败时下面每条都会是 null）", () => {
    expect(m.appRendered).toBe(true);
  });

  it.skipIf(!hasMeasured)("亮色：页面壳 #ffffff / 侧栏 #fafafa / 输入卡 #ffffff（7.37095.0 真机）", () => {
    expect(hex(m.light.paint?.body as string)).toBe("#ffffff");
    // 侧栏底色在 .side-wrap（.side 本身透明）：Codex 亮色侧栏 #F7F7F8（cairn-theme --cairn-surface-sidebar），
    // 旧值 #fafafa 是官方 surface-1 档位，07ff47ef 脱链后已不是实际画出色。
    expect(hex(m.light.paint?.sidebar as string)).toBe("#f7f7f8");
    expect(hex(m.light.paint?.composerCard as string)).toBe("#ffffff");
  });

  it.skipIf(!hasMeasured)("暗色：页面壳 #1e1e1d / 侧栏 #181817 / 输入卡 #30302e（2026-12-01 规范角色映射）", () => {
    // 2026-12-01《Agent 桌面端 UI 规范》改：暗色不再直接用官方 surface-1/surface-0，
    // 而是由 cairn-theme.css 把「规范角色」映射到官方灰阶（业主拍板「不新建暗色盘，
    // 沿用 CDS 官方灰阶，规范底色按角色映射到最接近的官方令牌」）：
    //   主背景 → gray-810 #1e1e1d / 侧栏 → gray-840 #181817。
    // 官方 --surface-* 令牌本身**未变**（官方薄不许改），变的是元素实际画出来的颜色。
    // 2026-12-10 重采（Codex 视觉为准）：暗色画布 = cairn base #0D0D0F、侧栏 = sidebar #111113、
    // 输入卡 = card rgb(22,22,24)。旧值（#1e1e1d/#181817/#30302e）是 2026-12-01 规范角色映射的读数，
    // 07ff47ef 改 Codex 盘后已作废；此处钉现行 cairn-theme 真值，改盘须同步改这里。
    expect(hex(m.dark.paint?.body as string)).toBe("#0d0d0f");
    expect(hex(m.dark.paint?.sidebar as string)).toBe("#111113");
    expect(hex(m.dark.paint?.composerCard as string)).toBe("#161618");
  });

  it.skipIf(!hasMeasured)("证据与当前 renderer 源、当前构建同一代（旧读数必须重跑探针）", () => {
    // 两件事合成一条（同一实现在 helpers/renderer-evidence.ts，四个消费者共用）：
    //   · 摘要对不上 ⇒ 量完之后源又变了；
    //   · buildFresh 非 true ⇒ 先改源、没重建就跑探针（量到旧 dist，摘要却按新源写）。
    expect(staleEvidenceReason(measured)).toBeNull();
  });
});
