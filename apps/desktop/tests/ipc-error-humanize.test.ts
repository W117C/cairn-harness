// IPC 错误人话化（2026-12-07 试用反馈 3）：认得的给人话+下一步，原文进 detail。
import { describe, expect, it } from "vitest";
import { humanizeIpcError } from "../src/renderer/ipc-error";

describe("humanizeIpcError", () => {
  it("没打开项目：人话在前，原文进 detail", () => {
    const raw = "Error invoking remote method 'agent:provider-save': Error: 工作区未知——先在当前窗口打开一个项目";
    const e = humanizeIpcError(new Error(raw), "保存失败");
    expect(e.title).toBe("还没有打开项目");
    expect(e.body).toContain("无处可存");
    expect(e.next).toContain("打开一个项目");
    expect(e.detail).toBe(raw);
  });
  it("窗口已关：给下一步", () => {
    const e = humanizeIpcError(new Error("调用窗口已关闭"), "保存失败");
    expect(e.title).toBe("窗口已关闭");
  });
  it("安全存储不可用：认得", () => {
    const e = humanizeIpcError(new Error("安全存储不可用：key 无法保存"), "保存失败");
    expect(e.title).toContain("安全存储");
  });
  it("认不出的：fallback 标题 + 原文进 detail，不直出内部话当标题", () => {
    const e = humanizeIpcError(new Error("Error invoking remote method 'agent:xyz': boom"), "保存失败");
    expect(e.title).toBe("保存失败");
    expect(e.detail).toContain("agent:xyz");
    expect(e.title).not.toContain("Error invoking");
  });
  it("非 Error 输入也收口", () => {
    const e = humanizeIpcError("随便的字符串错误", "保存失败");
    expect(e.detail).toBe("随便的字符串错误");
  });
});
