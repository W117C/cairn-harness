import { describe, expect, it } from "vitest";
import { formatPopoutTitle } from "../src/renderer/components/PopoutApp";

describe("独立窗格标题", () => {
  it("按窗格类型与活动 locale 设置标题", () => {
    expect(formatPopoutTitle("terminal", null, "zh-CN")).toBe("Cairn · 终端");
    expect(formatPopoutTitle("terminal", null, "en-US")).toBe("Cairn · Terminal");
    expect(formatPopoutTitle("changes", "session-1", "en-US")).toBe("Cairn · Changes · session-1");
  });

  it("长会话 id 截断，中文与英文窗格名都从目录取", () => {
    const id = "123456789012345678901234567890";
    expect(formatPopoutTitle("file", id, "zh-CN")).toBe("Cairn · 文件 · 123456789012345678901234…");
    expect(formatPopoutTitle("team", id, "en-US")).toBe("Cairn · Team · 123456789012345678901234…");
  });
});
