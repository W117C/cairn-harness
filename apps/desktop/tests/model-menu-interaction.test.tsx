import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { modelMenuLayout } from "../src/renderer/components/ModelPicker";
import { ModelMenu } from "../src/renderer/components/ModelMenu";

const HEADER_HEIGHT = 52;

describe("模型弹层的空间与键盘语义", () => {
  it("靠近窗口顶部时向下开，保留标题栏和窗口边距", () => {
    expect(modelMenuLayout(100, 132, 600, HEADER_HEIGHT)).toEqual({ up: false, maxHeight: 460 });
    expect(modelMenuLayout(620, 652, 700, HEADER_HEIGHT)).toEqual({ up: true, maxHeight: 560 });
    expect(modelMenuLayout(120, 152, 240, HEADER_HEIGHT)).toEqual({ up: false, maxHeight: 170, viewportTop: 58 });
    expect(modelMenuLayout(238, 270, 420, HEADER_HEIGHT)).toEqual({ up: false, maxHeight: 350, viewportTop: 58 });
  });

  it("两边都有空间时取空间大的一边（真机形态：上 327 / 下 453 该向下开）", () => {
    // 1440×864 空屏上 composer 触发器实测 top=371 bottom=403。
    // 旧判据 `above >= min(320, below)` 会向上开并把列表挤成 139px（内容 209px），
    // 最后一个 provider 的组头露着、它那一行模型整行看不见 ⇒ 读起来是空分组。
    expect(modelMenuLayout(371, 403, 864, HEADER_HEIGHT)).toEqual({ up: false, maxHeight: 453 });
    // 反向自证：镜像过来（上多下少）就该向上开，规则不是"一律向下"。
    expect(modelMenuLayout(600, 632, 864, HEADER_HEIGHT).up).toBe(true);
    // 单调性：任何一侧空间更大，就不许选另一侧（扫一遍，不靠单点）。
    let worst = "";
    for (let top = 60; top <= 800; top += 7) {
      const { maxHeight } = modelMenuLayout(top, top + 32, 864, HEADER_HEIGHT);
      const above = Math.max(0, Math.min(560, Math.floor(top - HEADER_HEIGHT - 6)));
      const below = Math.max(0, Math.min(560, Math.floor(864 - top - 32 - 8)));
      if (Math.max(above, below) < 260) continue; // 矮窗口那档走窗口内浮层
      const want = above >= below ? above : below;
      if (maxHeight !== want) worst = `top=${top} 选到 ${maxHeight}，应 ${want}`;
    }
    expect(worst, "弹层选边与空间不一致：" + worst).toBe("");
  });

  it("搜索框关联独立列表与当前焦点行（DeepSeek 规则：>4 个模型才出搜索）", () => {
    const six = [
      { registryId: "a", provider: "deepseek", label: "Model A", ctxWindow: 128000, tier: "standard" },
      { registryId: "b", provider: "deepseek", label: "Model B" },
      { registryId: "c", provider: "deepseek", label: "Model C" },
      { registryId: "d", provider: "deepseek", label: "Model D" },
      { registryId: "e", provider: "deepseek", label: "Model E" },
      { registryId: "f", provider: "deepseek", label: "Model F" },
    ];
    const html = renderToStaticMarkup(<ModelMenu
      options={six}
      value="b" onPick={() => undefined} initialFocus="model"
    />);
    // >4 个模型 ⇒ 搜索行出现，combobox 关联独立列表与当前焦点行
    expect(html).toContain('role="combobox"');
    const list = html.match(/id="([^"]+)" class="mp-models" role="listbox"/);
    expect(list).not.toBeNull();
    expect(html).toContain(`aria-controls="${list![1]}"`);
    const active = html.match(/aria-activedescendant="([^"]+)"/);
    expect(active).not.toBeNull();
    expect(html).toContain(`id="${active![1]}"`);
    expect(html).toMatch(/data-highlighted="true"[^>]*><span class="mi-name">Model B/);
    expect(html).toContain('title="标准 · 窗口 128.0k"');
    // ≤4 个模型 ⇒ 无搜索行（目录短，不需要搜）
    const few = renderToStaticMarkup(<ModelMenu
      options={[six[0]!, six[1]!, six[2]!, six[3]!]}
      value="b" onPick={() => undefined} initialFocus="model"
    />);
    expect(few).not.toContain('role="combobox"');
    expect(few).toContain('role="listbox"');
  });
});
