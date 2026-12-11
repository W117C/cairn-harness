// 第 949 页：设置页头不许自己抄一份分区名。
// `settings-nav.tsx#SECTIONS` 自称「顺序固定，唯一事实源——导航与命令面板只许从这里取」，
// 但 `SettingsPanel` 的七个页头各写了一遍字面量：导航改名、页头还留旧话。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NAV_GROUPS, SECTIONS, SETTINGS_PAGE_ORDER, navGroupLabel, sectionById, sectionLabel } from "../src/renderer/components/settings-nav";
import { getLocale, setLocale } from "../src/renderer/state/locale";
import { readAppSurface } from "./helpers/app-surface";
import { resolveValue, strValue, SRC_VALUE } from "./helpers/str-source";

const ROOT = join(import.meta.dirname, "..");
const panel = readFileSync(join(ROOT, "src/renderer/components/SettingsPanel.tsx"), "utf8");

describe("设置分区标题只有一个出口（第 949 页）", () => {
  it("sectionLabel 对每个分区都回 SECTIONS 里的那一行", () => {
    for (const s of SECTIONS) expect(sectionLabel(s.id)).toBe(s.label);
    expect(sectionLabel("general")).toBe("通用");
    expect(sectionLabel("about")).toBe("关于与更新");
    expect(sectionLabel("nope" as never)).toBe("nope"); // 认不出的原样返回，不编
    expect(sectionById("general")?.label).toBe("通用");
    expect(panel).toContain("const s = sectionById(id);");
  });

  it("英文环境的分区名与分组名跟随活动文案目录", () => {
    const previous = getLocale();
    try {
      setLocale("en-US");
      expect(sectionLabel("general")).toBe("General");
      expect(sectionLabel("about")).toBe("About & updates");
      expect(navGroupLabel("basic")).toBe("Basics");
      expect(navGroupLabel("tools")).toBe("Models & tools");
    } finally {
      setLocale(previous);
    }
  });

  it("每个分区恰好在一个导航组里（2026-12-01 规范 §6 四组），且不重不漏", () => {
    // 分组的唯一事实源是 settings-nav 的 NAV_GROUPS：漏一个分区 ⇒ 它在导航里消失，
    // 用户没有入口；重复一个分区 ⇒ 导航里出现两项同一个分区。
    // 导航项全集 = SECTIONS 运行时值 **减去** 页面式那两项（技能中心 / 工作树）。
    // 那两项 2026-12-01 起移到主界面侧栏，不再是设置页导航项（业主裁 + 一处入口纪律）。
    // 用运行时值而不是源码正则：SECTIONS 里有 `...PAGE_SECTIONS` 展开，正则数不出来。
    const grouped = NAV_GROUPS.flatMap((g) => g.sections);
    const pageSectionIds = new Set<string>(SETTINGS_PAGE_ORDER);
    const all = SECTIONS.map((s) => s.id).filter((id) => !pageSectionIds.has(id));
    expect([...grouped].sort()).toEqual([...all].sort());
    // 反向：技能中心 / 工作树确实**不在**导航里（它们在主界面侧栏）。
    for (const id of pageSectionIds) expect(grouped).not.toContain(id);
    expect(new Set(grouped).size).toBe(grouped.length);
    // 规范的四组（顺序也钉住）
    expect(NAV_GROUPS.map((g) => g.id)).toEqual(["basic", "tools", "agent", "advanced"]);
    for (const g of NAV_GROUPS) expect(navGroupLabel(g.id), g.id).not.toBe("");
  });

  it("页头不再写字面量，且六个分区都走 sectionLabel", () => {
    // 字面量页头全应用不许再有（拆到 settings/*.tsx 的页也算回退；第 1304 页分类迁移）。
    expect(readAppSurface()).not.toContain('SettingsPage title="');
    // 2026-12-03：通用页的壳归 GeneralSection（它要在同一页里切出「壁纸」二级页，
    // 外面再包一层一级页壳会长出两个标题）⇒ 通用不再由 panel 包，其余分区不变。
    expect(panel).not.toContain('<SettingsPage title={sectionLabel("general")}>');
    for (const id of ["provider", "permissions", "shortcuts", "advanced", "about"]) {
      expect(panel).toContain(`<SettingsPage title={sectionLabel("${id}")}>`);
    }
  });

  it("分区内部的段标题不许与分区名同名（页头下再顶一行同名标题）", () => {
    // 第 1066 页：GeneralSection 按区拆分至 settings/，段标题扫描随正文走（monolith + settings/*.tsx）。
    const SETTINGS_DIR = join(ROOT, "src/renderer/components/settings");
    const sections = [
      readFileSync(join(ROOT, "src/renderer/components/settings-sections.tsx"), "utf8"),
      ...readdirSync(SETTINGS_DIR).filter((f) => f.endsWith(".tsx")).sort().map((f) => readFileSync(join(SETTINGS_DIR, f), "utf8")),
    ].join("\n");
    // 第 1075 页：标题收编进 STR 后只剩 {STR.general.appearanceTitle} 这种形状——两种形状都解析回值再判，
    // 否则 GeneralSection 会从扫描面里静默消失（判据空跑成绿就是放低门槛）。
    // 2026-12-03（评审 M1）：壳组件两代并存（SettingsSection / ui 的 Section）——只认旧拼写会让
    // About（3 条）与 Shortcuts（1 条）静默退出扫描面。两种拼写都扫，并把总量钉死：
    // 33 = HEAD 旧扫描器可见的 19 条 SettingsSection + 14 条此前只认旧拼写而漏掉的 Section
    //（Channels 2 / Team 3 / Provider 1 / Advanced 6 / Permissions 2）；About 3 + Shortcuts 1 重新入场。
    const titleRe = new RegExp("<(?:SettingsSection|Section) title=" + SRC_VALUE, "gu");
    const titles = [...sections.matchAll(titleRe)]
      .map((m) => resolveValue(m[1], m[2]))
      .filter((t): t is string => t !== undefined);
    expect(titles.length, "标题总量（两代壳都扫；改了标题面就要同步这条真值）").toBe(33);
    // 逐条钉住本批迁移的 4 条标题确实重新进入判据（不是靠别的文件把总数撑过线）。
    for (const key of ["about.sectionTitle", "about.preferencesTitle", "about.doctorTitle", "shortcutsSection.title"]) {
      const value = strValue(key);
      expect(value, `STR.${key} 取不到`).toBeTypeOf("string");
      expect(titles, `STR.${key} 没进入标题扫描面`).toContain(value);
    }
    const nav = new Set(SECTIONS.map((s) => s.label));
    const dup = titles.filter((t) => nav.has(t));
    expect(dup, "这些段标题与分区名同名：" + dup.join(" | ")).toEqual([]);
  });

  it("分区名两两不同（同名两个分区，导航里读不出区别）", () => {
    const labels = SECTIONS.map((s) => s.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
