// 设置页「运行内核」段（2026-12-17）：把内核档位偏好摆到桌面。
//
// 为什么单独成文件：`settings-sections.tsx` 已顶到渲染层行数帽，且这一段的数据面
// （档位参数）来自 `src/agent/kernel-profile.ts` 的同一张表——不在这里抄第二份数字。
//
// 生效边界写在界面上：下一个 run 起点。在途 run 不换档（ADR 0010 §4），否则同一轮
// 的行为不可归因。`auto` 不是第四档参数，而是「按任务形状选」这个选择本身。
import type { KernelProfile, KernelProfilePreference } from "../../../../../../src/agent/kernel-profile";
import type { AppSettings } from "../../../../../../src/main/ipc-protocol";
import { Badge, OptionCard, SettingsRow, SettingsSection } from "../settings-ui";
import { STR } from "../../strings";

/** 每档在界面上的一句人读说明 + 自动档单独一段（数据来自 KERNEL_PROFILES，数字不抄第二份）。 */
export interface KernelOptionView {
  id: KernelProfilePreference;
  title: string;
  desc: string;
  /** 参数摘要（步数/思考/返修/压缩/工具面）；自动档用「按任务形状选」。 */
  params: string;
}

function pct(ratio: number): string {
  return String(Math.round(ratio * 100)) + "%";
}

function thinkingLabel(thinking: KernelProfile["thinking"]): string {
  if (thinking === undefined) return STR.kernel.thinkingDefault;
  return STR.kernel.thinkingValues[thinking];
}

/** 一档的参数摘要：只列真正随档位变化的项，缺省项不伪装成「关」。 */
export function kernelParamsOf(profile: KernelProfile): string {
  const parts = [
    STR.kernel.paramSteps.replace("{n}", String(profile.maxSteps)),
    STR.kernel.paramThinking.replace("{v}", thinkingLabel(profile.thinking)),
    STR.kernel.paramVerifyRepair.replace("{v}", profile.autoVerifyRepair ? STR.kernel.on : STR.kernel.off),
    STR.kernel.paramDeliveryRepair.replace("{v}", profile.deliveryRepair ? STR.kernel.on : STR.kernel.off),
    STR.kernel.paramCompaction.replace("{v}", pct(profile.compactionRatio)),
    profile.toolAllowlist === undefined
      ? STR.kernel.paramToolsFull
      : STR.kernel.paramToolsLean.replace("{n}", String(profile.toolAllowlist.length)),
  ];
  return parts.join(" · ");
}

export function kernelOptionsOf(profiles: Readonly<Record<"lean" | "standard" | "deep", KernelProfile>>): readonly KernelOptionView[] {
  return [
    { id: "auto", title: STR.kernel.autoTitle, desc: STR.kernel.autoDesc, params: STR.kernel.autoParams },
    { id: "lean", title: STR.kernel.leanTitle, desc: profiles.lean.summary, params: kernelParamsOf(profiles.lean) },
    { id: "standard", title: STR.kernel.standardTitle, desc: profiles.standard.summary, params: kernelParamsOf(profiles.standard) },
    { id: "deep", title: STR.kernel.deepTitle, desc: profiles.deep.summary, params: kernelParamsOf(profiles.deep) },
  ];
}

export function KernelSection(props: {
  settings: AppSettings;
  profiles: Readonly<Record<"lean" | "standard" | "deep", KernelProfile>>;
  /** 单键直写（与高级段同一条路：不进 panelPatch 白名单）。 */
  onSave: (key: "kernelProfile", value: KernelProfilePreference) => void;
}): React.JSX.Element {
  const current = props.settings.kernelProfile;
  const options = kernelOptionsOf(props.profiles);
  return (
    <>
      <SettingsSection title={STR.kernel.title} hint={STR.kernel.hint}>
        <div className="ss-opt-list" role="radiogroup" aria-label={STR.kernel.aria}>
          {options.map((o) => (
            <OptionCard
              key={o.id}
              checked={o.id === current}
              title={o.title}
              desc={o.desc}
              meta={o.params}
              onSelect={() => { props.onSave("kernelProfile", o.id); }}
            />
          ))}
        </div>
      </SettingsSection>

      <SettingsSection title={STR.kernel.detailTitle}>
        <SettingsRow label={STR.kernel.effectiveLabel} desc={STR.kernel.effectiveDesc}>
          <Badge tone="neutral">{STR.kernel.nextRun}</Badge>
        </SettingsRow>
        <SettingsRow label={STR.kernel.thinkingLabel} desc={STR.kernel.thinkingClamp}>
          <Badge tone="neutral">{STR.kernel.thinkingCap}</Badge>
        </SettingsRow>
      </SettingsSection>
    </>
  );
}
