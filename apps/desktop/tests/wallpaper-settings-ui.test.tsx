// 壁纸设置行判卷（2026-11-14 · 设计规格 §5.4）：
// 外观分段里出现壁纸行、三个滑杆，以及选/清两个动作。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GeneralSection } from "../src/renderer/components/settings/GeneralSection";
import { glassBlurPx } from "../src/renderer/state/wallpaper";
import { DEFAULT_SETTINGS, type AppSettings } from "../../../src/main/settings";

const noop = (): void => undefined;

function markup(over: Partial<AppSettings["wallpaper"]> = {}, unavailable = false): string {
  const settings: AppSettings = {
    ...DEFAULT_SETTINGS,
    wallpaper: { ...DEFAULT_SETTINGS.wallpaper, ...over },
  };
  return renderToStaticMarkup(
    <GeneralSection
      settings={settings}
      textSize="md"
      uiSize="2"
      onSave={noop}
      onLocaleChange={noop}
      onCtrlTab={noop}
      onTextSize={noop}
      onUiSize={noop}
      onWindowVibrancy={noop}
      onNotify={noop}
      onWallpaperPick={noop}
      onWallpaperOpacity={noop}
      onWallpaperScrim={noop}
      onWallpaperGlass={noop}
      onWallpaperClear={noop}
      wallpaperUnavailable={unavailable}
        onWallpaperRotation={() => {}}
      // 2026-12-01 规范 §6：壁纸折叠成一行入口，进入二级页才展示。
      // 这组判卷测的是**二级页里的内容**，所以渲染展开态（生产默认是折叠的）。
      initialWallpaperOpen
    />,
  );
}

/** 折叠态渲染（生产默认）：不传 initialWallpaperOpen。 */
function collapsed(over: Partial<AppSettings["wallpaper"]> = {}): string {
  const settings: AppSettings = {
    ...DEFAULT_SETTINGS,
    wallpaper: { ...DEFAULT_SETTINGS.wallpaper, ...over },
  };
  return renderToStaticMarkup(
    <GeneralSection
      settings={settings}
      textSize="md"
      uiSize="2"
      onSave={noop}
      onLocaleChange={noop}
      onCtrlTab={noop}
      onTextSize={noop}
      onUiSize={noop}
      onWindowVibrancy={noop}
      onNotify={noop}
      onWallpaperPick={noop}
      onWallpaperOpacity={noop}
      onWallpaperScrim={noop}
      onWallpaperGlass={noop}
      onWallpaperClear={noop}
      wallpaperUnavailable={false}
      onWallpaperRotation={() => {}}
    />,
  );
}

describe("壁纸折叠成二级页（2026-12-01 规范 §6）", () => {
  it("折叠态：通用页只有一行「壁纸」入口，四类决定的内容都不渲染", () => {
    const html = collapsed();
    // 入口在（一行 + 「打开」按钮）。
    expect(html).toContain("壁纸");
    expect(html).toContain("打开");
    // 壁纸各类决定的内容都不在通用页里（判据同展开态，用必然出现的四行）。
    for (const absent of ["当前壁纸", "定时轮换", "轮换依据"]) {
      expect(html, `折叠态不该渲染「${absent}」的内容`).not.toContain(absent);
    }
  });

  it("展开态：壁纸是独立的二级页（面包屑「通用 › 壁纸」），一级三行都在", () => {
    const html = markup();
    // 2026-12-03 业主 F 条：二级页有**自己的页面标题**，位置感由面包屑承担；
    // 页内不再有「返回」按钮（同页两个「返回」含义不同）。
    expect(html).toContain('class="ui-page-crumb"');
    expect(html).toContain(">通用</button>");
    expect(html).toContain("壁纸</h1>");
    expect(html).not.toContain("返回");
    // 一级只留三件事：当前壁纸 / 定时轮换 / 显示。轮换关着时「轮换依据」不出现（渐进展示）。
    for (const present of ["当前壁纸", "定时轮换", "壁纸不透明度"]) {
      expect(html, `展开态要渲染「${present}」`).toContain(present);
    }
    expect(html).not.toContain("轮换依据");
    // 展开态不再显示「打开」（那是折叠态的入口）。
    expect(html).not.toContain(">打开<");
  });
});

describe("壁纸设置行", () => {
  it("外观分段里有壁纸行：两张滑杆 + 玻璃强度三档（2026-11-17 玻璃质感打磨）", () => {
    const html = markup();
    expect(html).toContain("壁纸");
    // 玻璃从连续滑杆改离散三档（模糊半径随档联动，见 glassBlurPx）；壁纸/压暗两张滑杆保留。
    expect((html.match(/type="range"/g) ?? []).length).toBe(2);
    expect(html).toContain('data-glass-tiers="true"');
    for (const tier of ["mild", "mid", "strong"]) expect(html).toContain(`data-glass-tier="${tier}"`);
    // 当前档 = mid（DEFAULT_SETTINGS.wallpaper.glassAlpha = 0.25），恰一枚 aria-pressed=true。
    expect((html.match(/aria-pressed="true"[^>]*data-glass-tier="mid"/) ?? []).length).toBe(1);
    // 玻璃组内恰一枚选中（组外还有轮换依据的 aria-pressed，不能全局计数）。
    const group = html.slice(html.indexOf('data-glass-tiers="true"'), html.indexOf("</span>", html.indexOf('data-glass-tiers="true"')));
    expect((group.match(/aria-pressed="true"/g) ?? []).length).toBe(1);
  });

  it("玻璃强度 → 模糊半径映射钉死（轻 8 / 中 14 / 重 22）", () => {
    expect(glassBlurPx(0.12)).toBe(8);
    expect(glassBlurPx(0.16)).toBe(8);
    expect(glassBlurPx(0.25)).toBe(14);
    expect(glassBlurPx(0.3)).toBe(14);
    expect(glassBlurPx(0.45)).toBe(22);
  });

  it("效果预览：设了壁纸出小样、没设不出；图片型用媒体地址", () => {
    expect(markup()).not.toContain('data-wallpaper-preview="true"');
    const set = markup({ kind: "image", path: "/tmp/a.png", revision: 7 });
    expect(set).toContain('data-wallpaper-preview="true"');
    expect(set).toMatch(/cw-preview-media[^>]*src="cairn-wallpaper:\/\/[^"]*7/);
    // 预览里那块玻璃卡用真身同一条地板公式（不是另画示意图）。
    expect(set).toContain("cw-preview-glass");
  });

  it("降级：设了壁纸但媒体读不出 ⇒ 行里点名「文件不可用」；没设壁纸不点名", () => {
    expect(markup({ kind: "image", path: "/tmp/gone.png" }, true)).toContain("文件不可用");
    // 没有壁纸时「不可用」无从谈起（降级态只对已设壁纸有意义）
    expect(markup({ kind: "none", path: null }, true)).not.toContain("文件不可用");
    // 正常态不出现
    expect(markup({ kind: "image", path: "/tmp/a.png" }, false)).not.toContain("文件不可用");
  });

  it("壁纸自成一段：各行分开，二级页里只有壁纸（通用其余两段不跟着来）", () => {
    // 2026-11-16（R3）：整块壁纸原先挂在「外观」段尾的**一条** SettingsRow 里，
    // 真机截图上是一条从右往左堆的控件带。拆行后每件事各占一行，行标签就是它的名字。
    const html = markup();
    for (const label of ["当前壁纸", "定时轮换", "壁纸不透明度"]) expect(html).toContain(label);
    // 进阶项收进「更多选项」（2026-12-03 业主第 4 条·渐进展示）。
    expect(html).toContain("更多选项");
    // 2026-12-03 业主 F 条：进了壁纸二级页就只装壁纸——通用页的外观/使用习惯不跟着一起显示
    // （否则「壁纸页」里一半内容与壁纸无关）。
    expect(html).not.toContain("使用习惯");
    expect(html).not.toContain("外观");
  });

  it("没设壁纸时给「选择」入口、设了才给「清除」", () => {
    expect(markup()).toContain("选择图片或视频");
    expect(markup()).not.toContain("清除");
    const set = markup({ kind: "image", path: "/tmp/a.png" });
    expect(set).toContain("清除");
  });
});

// 2026-11-17 真机 bug 修：松手三连写（opacity/scrim/glassAlpha 各一笔 setSettings），
// 后两笔用旧 settings 快照展开壁纸 ⇒ 把第一笔的新值覆盖回旧值，表现「拖完弹回原位」。
// 现在固定为**一笔合并写**（onWallpaperDisplay → 一次 setSettings 带全三格）。
describe("滑杆松手一次落盘（三连写覆盖 bug 的防回归）", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/settings/GeneralSection.tsx", import.meta.url)), "utf8");
  const panel = readFileSync(fileURLToPath(new URL("../src/renderer/components/SettingsPanel.tsx", import.meta.url)), "utf8");
  it("commit 以合并写为首选（onWallpaperDisplay），三笔单独回调只作回落", () => {
    expect(src).toContain("props.onWallpaperDisplay({");
    expect(src).toMatch(/if \(props\.onWallpaperDisplay !== undefined\)/);
    // 三笔调用仍在，但只能在 else 分支（回落），不能是唯一路径
    const commitBlock = src.slice(src.indexOf("const commitScales = (): void => {"), src.indexOf("return (", src.indexOf("const commitScales = (): void => {")));
    expect(commitBlock).toContain("onWallpaperDisplay");
  });
  it("SettingsPanel 把合并写接到同一笔 saveWallpaper（一次 setSettings）", () => {
    expect(panel).toContain("onWallpaperDisplay={(next) => { void saveWallpaper(next); }}");
  });
});
