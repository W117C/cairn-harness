// 单文件否定断言的棘轮（2026-11-16 · 第 1306 页）。
//
// AGENTS.md 的规则：对 renderer **源文本**做否定断言必须读整个应用面，否则代码一搬走，
// 断言就空过——空过不是通过。第 1305 页把这类断言逐条分类迁移后，余下 5 处各有
// 「位置敏感」的理由（同一串在别处合法，读面会误红）。本判卷把那 5 处冻结成上限：
//   · 新出现的单文件否定断言 ⇒ 红（要么改用 readAppSurface()，要么在本表登记理由）；
//   · 已登记文件条数变多 ⇒ 红（上限只许降）；
//   · 条数变少 ⇒ 也要来改这张表（把上限收紧，别让豁免变成永久漏洞）。
//
// 判据只看「接收者绑定自单个 renderer .ts/.tsx 文件」的 expect(...).not.toContain/Match，
// 不碰 CSS / HTML / 主进程 / 日志：那些不是应用面，规则不适用。
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TESTS_DIR = fileURLToPath(new URL("./", import.meta.url));

/** 已登记的单文件否定断言：文件 ⇒ 条数上限。每一条都必须写明「为什么不能读面」。 */
const SINGLE_FILE_NEGATIVES: Readonly<Record<string, { max: number; why: string }>> = {
  // —— 2026-12-05 复核：下面每条都实测过「被否定的那串在应用面里还有没有」。
  // 面上还有 ⇒ 位置敏感，读面必误红，只能单文件读；面上没有 ⇒ 改读面（已改完，不在本表）。
  "notice-strip-dismiss.test.tsx": {
    max: 1,
    why: "这条断言的是「WorkbenchView 不再自绘自动消失计时器」（useAutoDismiss(）。该 hook 在 ErrorStrip 里合法，读面必红——同一时刻只允许错误条持有一套计时器",
  },
  "workbench-tools.test.tsx": {
    max: 2,
    why: "两条都限定「⋮ 菜单不许有」：① inspectorShow 是顶栏那枚开关的文案（在 HeaderQuickActions 里合法，读面必红）；② PANE_OPENABLE 是窗格登记表本身（在 pane-registry 里合法）。它们断言的是「菜单不再列第二份」，只能单文件读",
  },
  "ambient-field.test.ts": {
    max: 3,
    why: "三条都限定 AmbientField 自身：①「不许拿绝对时钟 draw(now,…)」——别的画布这样写合法；②「不许只听 window.resize」——resize 监听在别的组件里合法；③「循环内不许逐帧拼 fillStyle 串」——颜色串在 boot-field.ts 里合法。读面会把三处合法用法都算进来",
  },
  "background-running.test.ts": {
    max: 1,
    why: "markBackgroundRunning 的纯函数仍住在 session-identity 且被同文件单测直接调用（合法）；这条断言的是「session-subscription 不再有这条后台点灯旁路」，读面会把定义处算进来",
  },
  "change-diff-state.test.ts": {
    max: 1,
    why: "useLazyChangeDiff 在 change-diff-state.ts 是定义处；断言限定「Inspector.tsx 不自己调 hook」，读面会红",
  },
  "command-palette.test.tsx": {
    max: 1,
    why: "该串在命令面板自身合法，断言的是「这条提示语不在面板字符串里」",
  },
  "composer-phase.test.ts": {
    max: 1,
    why: "CairnLoader 在 Stream/ThinkingLive 合法，断言的是「输入区不再有它」",
  },
  "composer-rework.test.tsx": {
    max: 1,
    why: "剩下这条读的是 renderer 拼出来的 HTML 串（非源文件），断言的是「该 DOM 属性不出现」",
  },
  "demo-banner.test.tsx": {
    max: 1,
    why: "providerOk 现读仍在 state/workbench.ts 与 WorkbenchView.tsx（数据键，合法）；断言限定侧栏不画它",
  },
  "interaction-deadends.test.ts": {
    max: 1,
    why: "剩这条在 revealBlock 片段窗口内读（位置敏感：锚点前 N 字符），跨文件拼面会空过",
  },
  "live-time.test.ts": {
    max: 1,
    why: "relativeTime 在 derived 里合法；断言限定「这个消费面不传 Date.now()」，读面会把别的合法调用算进来",
  },
  "overlay-mutex.test.ts": {
    max: 1,
    why: "setOpen((v) => !v) 在 WorkStatusPanel 合法，断言的是「互斥浮层不各自翻状态」",
  },
  "popout-event-scope.test.ts": {
    max: 1,
    why: "剩这条是多行序列（catch 后紧跟 onEvent 注册），读面拼接会改变换行位置导致永远匹配不上",
  },
  "popover.test.tsx": {
    max: 1,
    why: "剩这条查 PathMenu.tsx 的 function Pop 形态；Pop 这个名字在别处合法，读面会误红",
  },
  "preview-failure-surface.test.tsx": {
    max: 2,
    why: "两处都作用在**剥过注释的派生串**上（chrome.ts 去注释后 / previewFailureError 的返回值），不是原始源文件",
  },
  "r1-stream-surfaces.test.tsx": {
    max: 2,
    why: "props.rows.reduce((sum, r) => 与 filter+toolStatusOf 在别处合法；断言限定「Stream 这个消费面不再自己聚合」",
  },
  "r2-composer-geometry.test.tsx": {
    max: 1,
    why: "calc(8 * 1.7 * var(--fs-body-md)) 是旧的魔法数高度，读面已无它——但断言上下文是 Composer 的 maxHeight 推导，位置敏感",
  },
  "settings-evolve.test.tsx": {
    max: 1,
    why: "evolve 字样在 SettingsPanel 的注释与历史代码里合法，断言限定「设置页不再连 evolve 分区」；读面会被注释误红",
  },
  "settings-sections.test.tsx": {
    max: 1,
    why: "SHORTCUTS.map 在快捷键弹层合法，断言的是「设置页不再复读键位表」",
  },
  "terminal-clipboard.test.ts": {
    max: 1,
    why: "() => undefined 全应用常见，断言限定「PaneDock 内仅此两处被修掉」",
  },
  "tool-rows.test.tsx": {
    max: 3,
    why: "三处都在片段窗口内（hook 源码窗口 / CSS 规则块），位置敏感；读面会失去「哪一段」这个语义",
  },
  "verification-labels.test.ts": {
    max: 2,
    why: "剩两条读的是 ChangeSummaryCard 是否**承担**验证状态（组件职责），不是「全应用不许出现这个词」",
  },
};

function testFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...testFiles(full));
    else if (/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** 数一个测试源里「对单文件 renderer 源做否定断言」的条数。导出供自检使用。 */
export function countSingleFileNegatives(source: string): number {
  const singleFileIds = new Set<string>();
  // 读法 A：`readRendererFile("components/X.tsx")`（helper 自己拼 renderer 根）
  const readRenderer = /const\s+([A-Za-z_$][\w$]*)\s*(?::\s*string)?\s*=\s*readRendererFile\(\s*"([^"]+)"\s*\)/g;
  // 读法 B：`readFileSync(fileURLToPath(new URL("../src/renderer/…", import.meta.url)), "utf8")`
  const readFs = /const\s+([A-Za-z_$][\w$]*)\s*(?::\s*string)?\s*=\s*readFileSync\(\s*fileURLToPath\(\s*new URL\(\s*"([^"]+)",\s*import\.meta\.url\s*\)\s*\)\s*,\s*"utf8"\s*\)/g;
  // 读法 C（2026-12-05 补）：本地 helper
  //   `const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8")`
  // 再 `const src = read("../src/renderer/components/X.tsx")`。这是仓里**最常用**的写法，
  // 而旧取料面只认 A/B 两种 ⇒ 这道门对它们**零覆盖**：它一直绿着，但一条也没数到。
  // 一个「绿着却不量东西」的棘轮比没有这道门更坏——它制造「这条规则有人在管」的错觉。
  const readHelper = /const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*\(\s*([A-Za-z_$][\w$]*)\s*:[^)]*\)\s*(?::\s*[A-Za-z_$][\w$<>[\]| ]*)?=>\s*readFileSync\(\s*fileURLToPath\(\s*new URL\(\s*\2\s*,/g;
  const helpers = new Set<string>();
  let h: RegExpExecArray | null;
  while ((h = readHelper.exec(source)) !== null) helpers.add(h[1]!);
  const helperNames = [...helpers].join("|");
  const readViaHelper = new RegExp(
    helperNames === ""
      ? "(?!)"
      : "const\\s+([A-Za-z_$][\\w$]*)\\s*(?::\\s*string)?\\s*=\\s*(?:" + helperNames + ")\\(\\s*\"([^\"]+)\"\\s*\\)",
    "g",
  );
  let m: RegExpExecArray | null;
  while ((m = readRenderer.exec(source)) !== null) {
    const path = m[2]!;
    // 只算 renderer 的 .ts/.tsx；CSS / HTML / 官方 vendor 薄不是应用面。
    if (/\.(ts|tsx)$/.test(path) && !path.includes("vendor/")) singleFileIds.add(m[1]!);
  }
  while ((m = readFs.exec(source)) !== null) {
    const path = m[2]!;
    if (path.includes("/src/renderer/") && /\.(ts|tsx)$/.test(path) && !path.includes("vendor/")) {
      singleFileIds.add(m[1]!);
    }
  }
  while ((m = readViaHelper.exec(source)) !== null) {
    const path = m[2]!;
    if (path.includes("/src/renderer/") && /\.(ts|tsx)$/.test(path) && !path.includes("vendor/")) {
      singleFileIds.add(m[1]!);
    }
  }
  let count = 0;
  for (const id of singleFileIds) {
    const escaped = id.replace(/\$/g, "\\$");
    count += (source.match(new RegExp(`expect\\(${escaped}\\)\\.not\\.to(?:Contain|Match)\\(`, "g")) ?? []).length;
  }
  return count;
}

describe("单文件否定断言棘轮：全应用禁令必须读面，位置敏感必须登记", () => {
  it("扫描器自检：两种读法都认得出，应用面读不算（否则下表恒真）", () => {
    const sample = [
      'import { readRendererFile } from "./helpers/app-surface";',
      'const src = readRendererFile("components/Foo.tsx");',
      "expect(src).not.toContain(\"x\");",
      // 第二种读法：直接 readFileSync + fileURLToPath(new URL("../src/renderer/..."))
      'const raw = readFileSync(fileURLToPath(new URL("../src/renderer/strings.ts", import.meta.url)), "utf8");',
      "expect(raw).not.toMatch(/z/);",
      // CSS / 主进程不是应用面
      'const css = readRendererFile("styles.css");',
      "expect(css).not.toContain(\"q\");",
      'const main = readFileSync(fileURLToPath(new URL("../src/main/index.ts", import.meta.url)), "utf8");',
      "expect(main).not.toContain(\"w\");",
      'const appSrc = readAppSurface();',
      "expect(appSrc).not.toContain(\"y\");",
    ].join("\n");
    expect(countSingleFileNegatives(sample)).toBe(2);
  });

  it("每条登记都写了理由（空理由 = 没登记）", () => {
    for (const [file, { why }] of Object.entries(SINGLE_FILE_NEGATIVES)) {
      expect(why.trim().length, `${file} 的理由是空的`).toBeGreaterThan(8);
    }
  });

  const measured = new Map<string, number>();
  const self = fileURLToPath(import.meta.url);
  for (const file of testFiles(TESTS_DIR)) {
    // 判卷自己带着合成样本（字符串里就有 readRendererFile 的写法），不把自己算进被检面。
    if (file === self) continue;
    const count = countSingleFileNegatives(readFileSync(file, "utf8"));
    if (count > 0) measured.set(relative(TESTS_DIR, file), count);
  }

  it("没有未登记的单文件否定断言（新位点要么读面，要么在本表写明理由）", () => {
    const unregistered = [...measured.keys()].filter((file) => SINGLE_FILE_NEGATIVES[file] === undefined);
    expect(
      unregistered,
      "这些测试对单个 renderer 文件做否定断言：改成 readAppSurface()/readAppPageSurface()，" +
        "或在本文件 SINGLE_FILE_NEGATIVES 登记文件、条数与「为什么不能读面」",
    ).toEqual([]);
  });

  it("已登记文件不许超过上限（棘轮只降不升）", () => {
    const growth = Object.entries(SINGLE_FILE_NEGATIVES)
      .map(([file, { max }]) => ({ file, max, actual: measured.get(file) ?? 0 }))
      .filter(({ max, actual }) => actual > max);
    expect(growth, "条数变多说明又新增了单文件否定断言；请改读应用面，不要抬高上限").toEqual([]);
  });

  it("已登记文件变少也要收紧上限（豁免不许变成永久漏洞）", () => {
    for (const [file, { max }] of Object.entries(SINGLE_FILE_NEGATIVES)) {
      const actual = measured.get(file) ?? 0;
      expect(
        actual,
        `${file} 现在只有 ${actual} 条（上限 ${max}）；收紧 SINGLE_FILE_NEGATIVES，或整条删掉`,
      ).toBe(max);
    }
  });
});
