// 设置页「运行内核」（2026-12-17）：
// ① 四档都能选，数据来自 KERNEL_PROFILES（不抄第二份步数/压缩线）；
// ② 选中态来自 settings.kernelProfile；点击回写单键 `kernelProfile`；
// ③ 导航可达、可搜索；页头走 sectionLabel（分区标题唯一出口）；
// ④ 文案全部来自 STR（源文无裸中文），窄容器下参数摘要可换行。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { KernelSection, kernelOptionsOf, kernelParamsOf } from "../src/renderer/components/settings/KernelSection";
import { KERNEL_PROFILES } from "../../../src/agent/kernel-profile";
import { DEFAULT_SETTINGS } from "../../../src/main/settings";
import { SECTIONS, filterSections, sectionLabel } from "../src/renderer/components/settings-nav";
import { STR } from "../src/renderer/strings";

const kernelSrc = readFileSync(fileURLToPath(new URL("../src/renderer/components/settings/KernelSection.tsx", import.meta.url)), "utf8");
const panelSrc = readFileSync(fileURLToPath(new URL("../src/renderer/components/SettingsPanel.tsx", import.meta.url)), "utf8");

describe("KernelSection（四档选择）", () => {
  it("渲染四档：自动 / 精简 / 标准 / 深度，选中态来自 settings", () => {
    const html = renderToStaticMarkup(
      <KernelSection
        settings={{ ...DEFAULT_SETTINGS, kernelProfile: "deep" }}
        profiles={KERNEL_PROFILES}
        onSave={() => undefined}
      />,
    );
    for (const label of ["自动", "精简", "标准", "深度"]) expect(html).toContain(label);
    expect((html.match(/role="radio"/g) ?? []).length).toBe(4);
    const checked = [...html.matchAll(/role="radio"[^>]*aria-checked="true"[^>]*>.*?ss-opt-title">([^<]+)</g)].map((m) => m[1]);
    expect(checked).toEqual(["深度"]);
  });

  it("参数摘要来自 KERNEL_PROFILES：改表即改界面，不抄第二份数字", () => {
    expect(kernelParamsOf(KERNEL_PROFILES.lean)).toContain(String(KERNEL_PROFILES.lean.maxSteps));
    expect(kernelParamsOf(KERNEL_PROFILES.deep)).toContain(String(KERNEL_PROFILES.deep.maxSteps));
    expect(kernelParamsOf(KERNEL_PROFILES.deep)).toContain("70%");
    // 与产品缺省同源（不是写死 90%）：改缺省时界面跟着改，不出现「界面说 90、实跑 80」。
    expect(kernelParamsOf(KERNEL_PROFILES.standard)).toContain(String(Math.round(KERNEL_PROFILES.standard.compactionRatio * 100)) + "%");
    const opts = kernelOptionsOf(KERNEL_PROFILES);
    expect(opts.map((o) => o.id)).toEqual(["auto", "lean", "standard", "deep"]);
    expect(opts[0]?.params).toContain("不减少可用工具");
    // 自动档不是第四档参数：它的标题与描述来自 STR，而不是 KERNEL_PROFILES 里编出来的一档。
    expect(opts[0]?.title).toBe(STR.kernel.autoTitle);
  });

  it("点选回写单键 kernelProfile（不进 panelPatch 白名单）", () => {
    const calls: Array<[string, string]> = [];
    const html = renderToStaticMarkup(
      <KernelSection
        settings={DEFAULT_SETTINGS}
        profiles={KERNEL_PROFILES}
        onSave={(key, value) => { calls.push([key, value]); }}
      />,
    );
    expect(html).toContain('aria-label="内核档位"');
    expect(kernelSrc).toContain('props.onSave("kernelProfile", o.id)');
    expect(panelSrc).toContain("onSave={(key, value) => { void saveSettingKey(key, value); }}");
  });

  it("生效边界写在界面上：下一轮生效，不暗示在途 run 会换档", () => {
    const html = renderToStaticMarkup(
      <KernelSection settings={DEFAULT_SETTINGS} profiles={KERNEL_PROFILES} onSave={() => undefined} />,
    );
    expect(html).toContain(STR.kernel.nextRun);
    expect(html).toContain(STR.kernel.effectiveDesc);
    // 思考档会被模型能力夹取：界面上要说清「只降不升、不会让任务失败」，否则用户会以为
    // 「我选了深度档，模型却按低档跑」是 bug。
    expect(html).toContain(STR.kernel.thinkingClamp);
    expect(html).toContain(STR.kernel.thinkingCap);
  });
});

describe("设置导航与页头接线", () => {
  it("导航有「运行内核」，标题唯一出口 sectionLabel 能取到", () => {
    expect(SECTIONS.some((s) => s.id === "kernel")).toBe(true);
    expect(sectionLabel("kernel")).toBe("运行内核");
    expect(panelSrc).toContain('section === "kernel"');
    expect(panelSrc).toContain('<SettingsPage title={sectionLabel("kernel")}');
  });

  it("搜索词覆盖中英文（内核/档位/精简/深度/profile/lean/deep）", () => {
    expect(filterSections("内核")).toEqual(["kernel"]);
    expect(filterSections("档位")).toContain("kernel");
    expect(filterSections("精简")).toContain("kernel");
    expect(filterSections("deep")).toContain("kernel");
    expect(filterSections("profile")).toContain("kernel");
  });

  it("组件源文不写裸中文（文案走 STR）", () => {
    const stripped = kernelSrc
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((line) => {
        const at = line.indexOf("//");
        return at < 0 ? line : line.slice(0, at);
      })
      .join("\n");
    const literals = [...stripped.matchAll(/"([^"\n]*)"/g), ...stripped.matchAll(/'([^'\n]*)'/g)].map((m) => m[1] ?? "");
    const offenders = literals.filter((t) => /[\u4e00-\u9fff]/.test(t));
    expect(offenders).toEqual([]);
  });
});
