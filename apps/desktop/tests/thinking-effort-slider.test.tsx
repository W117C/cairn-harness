import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThinkingEffortSlider } from "../src/renderer/components/ThinkingEffortSlider";
import { STR } from "../src/renderer/strings";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("ThinkingEffortSlider（原生 range 思考强度滑块）", () => {
  it("渲染原生 <input type=\"range\">，min/max/value/aria-valuetext 准确且包含模型名", () => {
    const levels = ["off", "low", "medium", "high", "xhigh", "max"];
    const html = renderToStaticMarkup(
      <ThinkingEffortSlider
        levels={levels}
        value="medium"
        defaultLevel="medium"
        modelName="gpt-5-codex"
        onChange={() => undefined}
      />,
    );
    expect(html).toContain('type="range"');
    expect(html).toContain('min="0"');
    expect(html).toContain('max="5"');
    expect(html).toContain('step="1"');
    expect(html).toContain('value="2"');
    expect(html).toContain('aria-valuetext="');
    expect(html).toContain("gpt-5-codex");
    // 相等时不显示恢复默认按钮
    expect(html).not.toContain(STR.modelPicker.effortReset);
  });

  it("仅 2 档时渲染紧凑二段切换而非整行滑轨，不伪造未声明档位", () => {
    const html = renderToStaticMarkup(
      <ThinkingEffortSlider
        levels={["low", "high"]}
        value="low"
        onChange={() => undefined}
      />,
    );
    expect(html).toContain('data-binary="true"');
    expect(html).toContain("effort-binary-seg");
    expect(html).not.toContain('type="range"');
    expect(html).toContain(`>${STR.modelPicker.thinkLow}<`);
    expect(html).toContain(`>${STR.modelPicker.thinkHigh}<`);
    expect(html).not.toContain(`>${STR.modelPicker.thinkOff}<`);
    expect(html).not.toContain(`>${STR.modelPicker.thinkMedium}<`);
    expect(html).not.toContain(`>${STR.modelPicker.thinkMax}<`);
  });

  it("当前档位偏离模型默认档时显示恢复默认按钮", () => {
    const html = renderToStaticMarkup(
      <ThinkingEffortSlider
        levels={["off", "low", "medium", "high"]}
        value="high"
        defaultLevel="medium"
        onChange={() => undefined}
      />,
    );
    expect(html).toContain(STR.modelPicker.effortReset);
    expect(html).toContain('data-e="high" aria-pressed="true"');
  });

  it("CSS 严格分开声明 WebKit 与 Firefox 伪元素并提供 progress() 降级与 :focus-visible", () => {
    const css = read("../src/renderer/components/thinking-effort-slider.css");
    expect(css).toContain("::-webkit-slider-runnable-track");
    expect(css).toContain("::-webkit-slider-thumb");
    expect(css).toContain("::-moz-range-track");
    expect(css).toContain("::-moz-range-progress");
    expect(css).toContain("::-moz-range-thumb");
    // WebKit 与 Firefox 伪元素不合写在同一选择器列表
    expect(css).not.toMatch(/::-webkit-slider-[^,{]*,\s*::-moz-range-/);
    expect(css).toContain("@supports not (opacity: progress(1, 0, 100))");
    expect(css).toContain(":focus-visible");
  });

  it("轨道刻度点数量与档位数一致，模型名通过 data-model 传递而不冗余文本回显", () => {
    const html = renderToStaticMarkup(
      <ThinkingEffortSlider
        levels={["low", "medium", "high"]}
        value="medium"
        defaultLevel="low"
        modelName="gpt-5-codex"
        onChange={() => undefined}
      />,
    );
    expect(html).toContain('data-model="gpt-5-codex"');
    expect(html).not.toContain("effort-model-tag");
    expect(html.match(/class="effort-detent"/g)).toHaveLength(3);
  });
});
