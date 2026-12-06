// 验证状态的四个词只有一套（第 944 页）：编排面 EVIDENCE_LABEL 与交付卡 STATUS_LABEL
// 此前各写一份（「验证失败/验证过期」vs「验证未过/证据已过期」），同样四个状态两套说法。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { VERIFICATION_NOT_REQUIRED, verificationLabel } from "../src/renderer/derived/verification-labels";
import { readAppSurface } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const surface = readAppSurface();

describe("验证状态词表", () => {
  it("四个状态一套词；认不出的原样返回（不替事件流编词）", () => {
    expect(verificationLabel("verified")).toBe("已验证");
    expect(verificationLabel("failed")).toBe("验证失败");
    expect(verificationLabel("stale")).toBe("证据已过期");
    expect(verificationLabel("absent")).toBe("未验证");
    expect(verificationLabel("weird")).toBe("weird");
    expect(VERIFICATION_NOT_REQUIRED).toBe("无需验证");
  });

  it("编排面读同一份；交付卡按 DSH 不再承担验证状态，也不另写一套词", () => {
    const orchestration = read("../src/renderer/derived/orchestration.ts");
    expect(orchestration).toContain('from "./verification-labels"');
    expect(orchestration).toContain("verificationLabel(evidence)");
    // 读**整面**：EVIDENCE_LABEL 现读仍活在 derived/verification-labels.ts（那是定义处），
    // 所以「别处不许再手抄一份词表」只有读面才证得了——单文件版挡不住第三份副本。
    expect(surface, "EVIDENCE_LABEL 只允许定义在 derived/verification-labels.ts").not.toMatch(/const EVIDENCE_LABEL\s*[:=]/);

    const card = read("../src/renderer/components/ChangeSummaryCard.tsx");
    expect(card).not.toContain("verificationLabel");
    // STATUS_LABEL 这个名字在 settings/EvolvePanel.tsx 里另有同名的 playbook 状态表（不同领域），
    // 所以这里不能按名字读面——按**验证领域的词**读面才有意义（下面那条「验证未过」）。
    expect(card).not.toContain("STATUS_LABEL");
    // 读面要剥注释：这串现在只活在 derived/verification-labels.ts 的说明注释里（讲历史），
    // 但注释里出现旧文案不等于代码里还在用。把注释剥掉再断言，才量的是**代码**。
    const code = surface.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code, "「验证未过」这类硬编码文案必须走 verificationLabel()").not.toContain("验证未过");
  });
});
