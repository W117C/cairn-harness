// 权限面内部词改人话（2026-12-06 · 1.5-5）。
//
// 业主口径：本轮只改三处，其余同类词先列清单不动。
// 判据分两面：① 三处新值在场；② 旧内部词说法从**全应用面**消失（不是只从某一个文件）。
// 「评测判卷文件」这条硬边界不是删掉，是**收进技术细节**——所以还要钉它仍在 internalsBody 里。
import { describe, expect, it } from "vitest";
import { STR } from "../src/renderer/strings";
import { readAppSurface } from "./helpers/app-surface";

describe("三处内部词改人话", () => {
  it("完全允许主说明去掉「评测判卷文件仍受保护」，硬边界收进技术细节", () => {
    expect(STR.permissionModes.fullAccessDesc).toBe("不再询问任何操作");
    expect(STR.permissionModes.fullAccessDesc).not.toContain("判卷");
    // 收进技术细节 ≠ 删掉：读者仍查得到这条硬边界。
    expect(STR.permissions.internalsBody).toContain("评测判卷文件在所有档位下都受保护");
  });

  it("自动模式警示不再说「不设逐笔防线」", () => {
    expect(STR.permissions.modeAutoWarn).toBe("高风险操作仍会问你，确认后果再开启。");
    expect(STR.permissions.modeAutoWarn).not.toContain("逐笔");
  });

  it("审批超时说清「命令未执行」，不再说「按拒绝收束」", () => {
    expect(STR.toolGroup.reasonTimeout).toBe("审批超时，命令未执行（长时间没有回应，已自动拒绝）");
    expect(STR.toolGroup.reasonTimeout).not.toContain("收束");
  });

  it("旧说法从全应用面消失（读面，不是读单文件）", () => {
    const surface = readAppSurface();
    expect(surface).not.toContain("不设逐笔防线");
    // 已知边界（如实记，不静默忽略）：src/main/tool-gates.ts 的 askDenialText 仍产旧措辞。
    // 那串是**给模型的指引文本**，且渲染层 tool-failure.ts 靠匹配该子串分类失败，
    // 3 条 stream-process 判卷钉着它 —— 改它是跨模块 + 解析耦合 + 模型行为改动，
    // 超出「改三处文案」的范围。用户看到的那行走 toolGroup.reasonTimeout，已改。
    expect(surface).not.toContain("无人应答即按拒绝收束）\")");
    expect(surface).not.toContain("不再询问任何操作（评测判卷文件仍受保护）");
  });
});