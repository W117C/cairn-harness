import { describe, expect, it } from "vitest";
import {
  DEEP_TASK_CHARS,
  KERNEL_PROFILES,
  KERNEL_PROFILE_IDS,
  effectiveRepairFlags,
  isKernelProfileId,
  kernelProfileFace,
  KERNEL_PROFILE_REASON_LABELS,
  selectKernelProfileDecision,
  selectKernelProfile,
} from "../src/agent/kernel-profile";
import { buildRuntimeFace, diffRuntimeFaces } from "../src/agent/runtime-face";

const base = { mode: "default" as const, task: "把 src/a.ts 里的常量改成配置项" };

describe("内核档位：确定性选档", () => {
  it("显式指定优先于一切判据", () => {
    for (const id of KERNEL_PROFILE_IDS) {
      expect(selectKernelProfile({ ...base, requested: id }).id).toBe(id);
      expect(selectKernelProfile({ ...base, requested: id, quality: true }).id).toBe(id);
    }
  });

  it("设置页的 auto = 不钉死：与没指定同一条判据（不是第四档参数）", () => {
    expect(selectKernelProfile({ ...base, requested: "auto" })).toEqual(selectKernelProfile(base));
    expect(selectKernelProfile({ ...base, requested: null })).toEqual(selectKernelProfile(base));
    const q = selectKernelProfile({ ...base, requested: "auto", quality: true });
    expect(q.id).toBe("deep");
  });

  it("质量档固定选 deep（不因任务短而降级）", () => {
    expect(selectKernelProfile({ ...base, quality: true }).id).toBe("deep");
  });

  it("短问答 + 只读 ⇒ lean；同样的句子在可写档下不降档", () => {
    const task = "解释一下这个函数为什么慢";
    const auto = selectKernelProfile({ task, mode: "read-only" });
    expect(auto.id).toBe("lean");
    // 自动选中的 lean 不收窄工具面：可发现性只有用户显式选择才能动。
    expect(auto.toolAllowlist).toBeUndefined();
    expect(selectKernelProfile({ task, mode: "default" }).id).toBe("standard");
  });

  it("显式 --profile lean 才收窄工具面，且白名单里都是只读/检索工具", () => {
    const lean = selectKernelProfile({ ...base, mode: "read-only", requested: "lean" });
    expect(lean.toolAllowlist).toBeDefined();
    expect(lean.toolAllowlist).toEqual(["read_file", "grep", "glob", "list_dir", "read_doc", "calc", "clarify"]);
    expect(selectKernelProfile({ ...base, requested: "standard" }).toolAllowlist).toBeUndefined();
    expect(selectKernelProfile({ ...base, requested: "deep" }).toolAllowlist).toBeUndefined();
  });

  it("长任务/多阶段动词 ⇒ deep（中英各一）", () => {
    expect(selectKernelProfile({ task: "重构整个仓库的错误处理", mode: "default" }).id).toBe("deep");
    expect(selectKernelProfile({ task: "refactor the auth layer end-to-end", mode: "default" }).id).toBe("deep");
    expect(selectKernelProfile({ task: "x".repeat(DEEP_TASK_CHARS), mode: "default" }).id).toBe("deep");
  });

  it("普通改代码 ⇒ standard，且 standard 与产品缺省逐项相同", () => {
    const p = selectKernelProfile(base);
    expect(p.id).toBe("standard");
    expect(p.maxSteps).toBe(50);
    expect(p.autoVerifyRepair).toBe(false);
    expect(p.deliveryRepair).toBe(false);
    expect(p.thinking).toBeUndefined(); // 不覆盖用户/provider 的思考档
    // 与产品缺省**同源**（0.8，2026-11-05 调过）：写死 0.9 会让装配处误判「与缺省不同」，
    // 结果实跑 0.8、面记 0.9。
    expect(p.compactionRatio).toBe(0.8);
  });

  it("选档依据与实际档位一一对应（自动档也能说清「为什么是这一档」）", () => {
    const cases = [
      [{ ...base, requested: "deep" as const }, "explicit"],
      [{ ...base, quality: true }, "quality"],
      [{ task: "解释一下这个函数", mode: "read-only" as const }, "auto:read-only-question"],
      [{ task: "x".repeat(DEEP_TASK_CHARS), mode: "default" as const }, "auto:long-task"],
      [{ task: "重构整个仓库的错误处理", mode: "default" as const }, "auto:deep-hint"],
      [base, "auto:default"],
    ] as const;
    for (const [input, reason] of cases) {
      const d = selectKernelProfileDecision(input);
      expect(d.reason).toBe(reason);
      // 依据只是解释：它不得改变选档结果（两条入口必须同档）。
      expect(d.profile).toEqual(selectKernelProfile(input));
      expect(KERNEL_PROFILE_REASON_LABELS[d.reason].length).toBeGreaterThan(0);
    }
  });

  it("同一输入两次选档结果一致（可重放的前提）", () => {
    const a = selectKernelProfile({ ...base, task: "排查这个 flaky 测试" });
    const b = selectKernelProfile({ ...base, task: "排查这个 flaky 测试" });
    expect(a).toEqual(b);
  });

  it("实际生效的返修开关：档位只能往上加，不能凭档位单独开花钱闸", () => {
    const standard = KERNEL_PROFILES.standard;
    const deep = KERNEL_PROFILES.deep;
    // standard + 什么都没开 ⇒ 两个都关（与引入档位前逐字相同）
    expect(effectiveRepairFlags(standard, {})).toEqual({ autoVerify: false, autoVerifyRepair: false, deliveryRepair: false });
    // deep 但 autoVerify 没开：交付返修开（不跑外部命令），验证返修必须关（不偷跑 lint/test）
    expect(effectiveRepairFlags(deep, {})).toEqual({ autoVerify: false, autoVerifyRepair: false, deliveryRepair: true });
    // deep + 用户显式开 autoVerify ⇒ 验证返修才跟着开
    expect(effectiveRepairFlags(deep, { autoVerify: true })).toEqual({ autoVerify: true, autoVerifyRepair: true, deliveryRepair: true });
    // standard 下用户显式打开的值不被档位摘掉
    expect(effectiveRepairFlags(standard, { autoVerify: true, autoVerifyRepair: true, deliveryRepair: true }))
      .toEqual({ autoVerify: true, autoVerifyRepair: true, deliveryRepair: true });
    // 质量模式：两道闸都开（它的语义本来就是更严的闭环）
    expect(effectiveRepairFlags(standard, { quality: true }))
      .toEqual({ autoVerify: true, autoVerifyRepair: true, deliveryRepair: true });
    // 质量模式也不能把用户显式关掉的 autoVerify 变成“开”之外的东西：它本来就要开闸。
    expect(effectiveRepairFlags(deep, { quality: true, autoVerifyRepair: false }).autoVerifyRepair).toBe(true);
  });

  it("档位只往上加：deep 的步数与返修都严格大于 standard", () => {
    expect(KERNEL_PROFILES.deep.maxSteps).toBeGreaterThan(KERNEL_PROFILES.standard.maxSteps);
    expect(KERNEL_PROFILES.lean.maxSteps).toBeLessThan(KERNEL_PROFILES.standard.maxSteps);
    expect(KERNEL_PROFILES.deep.compactionRatio).toBeLessThan(KERNEL_PROFILES.standard.compactionRatio);
  });

  it("deep 不自动打开收束闸（autoVerify 是花钱行为，只认用户显式开关）", () => {
    // 档位里根本没有 autoVerify 这个键：它在三档下都跟随 settings / `--auto-verify`。
    for (const id of KERNEL_PROFILE_IDS) {
      expect(Object.hasOwn(KERNEL_PROFILES[id], "autoVerify")).toBe(false);
    }
  });

  it("isKernelProfileId 只认三档（大小写/空串都拒绝）", () => {
    expect(isKernelProfileId("deep")).toBe(true);
    expect(isKernelProfileId("Deep")).toBe(false);
    expect(isKernelProfileId("")).toBe(false);
    expect(isKernelProfileId(null)).toBe(false);
  });
});

describe("内核档位进运行时面指纹（可重放）", () => {
  const face = (id: "lean" | "standard" | "deep") =>
    buildRuntimeFace({
      toolNames: ["read_file"],
      plugins: [],
      settings: kernelProfileFace(KERNEL_PROFILES[id]),
      appVersion: "0.2.0",
      protocolVersion: 89,
    });

  it("换档 ⇒ 配置面指纹变化，且漂移逐项点名（不是一句「配置面变了」）", () => {
    const drift = diffRuntimeFaces(face("lean"), face("deep"));
    expect(drift).toHaveLength(1);
    expect(drift[0]?.face).toBe("settings");
    expect(drift[0]?.detail).toContain("kernelProfile");
    expect(drift[0]?.detail).toContain("kernelMaxSteps");
  });

  it("同一档两次算 ⇒ 零漂移（指纹稳定）", () => {
    expect(diffRuntimeFaces(face("standard"), face("standard"))).toEqual([]);
  });
});
