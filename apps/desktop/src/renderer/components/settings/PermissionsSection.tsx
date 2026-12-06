// 权限与安全段（2026-12-02 迁到 ui/PageShell 骨架）。
// 顶部常驻「当前权限档」：最松档（完全允许）用危险色，其余用中性色。
// 档位名与说明只在 MODE_LABEL 里写一份（芯片菜单 / 确认框 / 设置面同源）。
import { useState } from "react";
import { ChevronRight, ShieldAlert } from "lucide-react";
import type { AppSettings, PermissionMode } from "../../../../../../src/main/ipc-protocol";
import { DEFAULT_PERMISSION_MODES, clampDefaultPermissionMode, selectablePermissionMode } from "../../../../../../src/permissions/modes";
import { STR } from "../../strings";
import { applyRadioNavigation } from "../../radio-nav";
import { OptionCard } from "../settings-ui";
import { Card, Row, Section } from "../ui";
import { ConfirmDialog } from "../ConfirmDialog";
import { MODE_LABEL, permissionConfirmCopy } from "../PermissionMenu";
import "./permissions.css";

// 2026-12-06 业主裁：默认档只三档。完全允许只能是**任务级覆盖**，
// 不得当新任务起点（它也是 IM 渠道 / 团队成员这些非输入框入口唯一读得到的档）。
// 集合取核心唯一事实源，不在这里再抄一份。
export const MODE_OPTIONS: readonly { id: PermissionMode; label: string; desc: string; warn?: string }[] =
  DEFAULT_PERMISSION_MODES.map((id) => {
    const info = MODE_LABEL[id];
    // 2026-11-03 业主：引导与自动两档文案重叠，合并成一个「智能审批」入口（持久化 id 仍是 auto）。
    // 它免的是"逐笔问写"，不是"什么都不问"：风险 ≥ high 的动作照样出卡。
    const warn = id === "auto" ? STR.permissions.modeAutoWarn : undefined;
    return { id, label: info.label, desc: info.desc, ...(warn === undefined ? {} : { warn }) };
  });

/** 当前档位条：业主第 5 条要求「完全允许」时在权限页顶部显示当前档位。
 *  其余档位也显示，但只用中性色——这一条的目的是让「我现在被放宽到什么程度」始终可见，
 *  只在最松档才值得占用一行危险色。 */
function CurrentTier(props: { mode: PermissionMode }): React.JSX.Element {
  const current = selectablePermissionMode(clampDefaultPermissionMode(props.mode));
  const info = MODE_LABEL[current];
  const danger = current === "full-access";
  return (
    <div className="perm-current" data-tone={danger ? "danger" : "neutral"}>
      <ShieldAlert size={15} aria-hidden="true" />
      <span className="perm-current-k">{STR.permissions.currentTier}</span>
      <strong className="perm-current-v">{info.label}</strong>
    </div>
  );
}

export function PermissionsSection(props: {
  settings: AppSettings;
  onSave: (patch: Record<string, unknown>) => void;
}): React.JSX.Element {
  const [confirmMode, setConfirmMode] = useState<PermissionMode | null>(null);
  const requestMode = (id: PermissionMode): void => {
    if (id === "auto" && props.settings.mode !== id) {
      setConfirmMode(id);
      return;
    }
    props.onSave({ mode: id });
  };
  const confirmCopy = confirmMode === null ? null : permissionConfirmCopy(confirmMode);
  // 显示跟持久化走同一道夹取：存量 full-access 已被迁回 default，
  // 这里也用夹取后的值 ⇒ 不会出现「四张卡一张都没选中」的坏状态。
  const current = selectablePermissionMode(clampDefaultPermissionMode(props.settings.mode));
  const selectedIndex = MODE_OPTIONS.findIndex((m) => m.id === current);
  return (
    <>
      <CurrentTier mode={props.settings.mode} />
      <Section title={STR.permissions.modesTitle} hint={STR.permissions.modesHint}>
        <Card>
          <div className="ss-opt-list" role="radiogroup" aria-label={STR.permissions.modesTitle}>
            {MODE_OPTIONS.map((m) => (
              <OptionCard
                key={m.id}
                checked={current === m.id}
                title={m.label}
                desc={m.desc}
                tabIndex={current === m.id ? 0 : -1}
                onKeyDown={(e) => {
                  applyRadioNavigation(e, selectedIndex, MODE_OPTIONS.length, (index) => {
                    const target = MODE_OPTIONS[index];
                    if (target !== undefined) requestMode(target.id);
                  });
                }}
                // 2026-12-03 业主第 5 条：选项**同一种卡片**。
                // 风险不再染整张卡（红描边 + 红底会让「选项」看起来像「错误」），
                // 只用一个很小的徽标说；内部词收进页尾「技术细节」。
                {...(m.warn !== undefined ? { warn: m.warn } : {})}
                {...(m.warn !== undefined ? { riskTag: STR.permissions.riskWarnTag } : {})}
                {...(m.warn !== undefined ? { riskTone: "warn" as const } : {})}
                onSelect={() => { requestMode(m.id); }}
              />
            ))}
          </div>
          {/* 2026-12-06 业主裁：「完全允许」不可作默认档 ⇒ 它不再是第四张可选卡，
              而是一行**说明位**：告诉读者它存在、以及在哪里开。
              摆一张禁用卡会让人反复去点一个永远点不亮的选项。 */}
          <div className="ss-full-note" data-full-access-note="true">
            <strong>{MODE_LABEL["full-access"].label}</strong>
            <span className="ss-full-risk" data-tone="danger">{STR.permissions.riskDangerTag}</span>
            {/* 两句都是新信息：它**做什么**（含硬边界）与它**在哪开**。
                只留后者会让读者不知道这一档到底放开了什么。 */}
            <span>{MODE_LABEL["full-access"].desc}</span>
            <span>{STR.permissions.fullAccessNote}</span>
          </div>
        </Card>
      </Section>

      <Section title={STR.permissions.securityTitle}>
        <Card>
          {/* 方案模式（2026-11-03 业主）：是否先出方案由 agent 自判，这里不再有用户开关。 */}
          <Row label={STR.permissions.network} desc={STR.permissions.networkDesc} wide />
        </Card>
      </Section>
      {/* 内部词只出现在这里（2026-12-03 业主第 5 条）：它们解释的是实现，不是读者要做的决定。 */}
      <details className="ss-details">
        <summary className="ui-fold-summary"><ChevronRight size={11} className="ui-fold-chev" aria-hidden="true" />{STR.permissions.internalsTitle}</summary>
        <p>{STR.permissions.internalsBody}</p>
      </details>
      {confirmMode !== null && confirmCopy !== null && (
        <ConfirmDialog
          title={confirmCopy.title}
          note={confirmCopy.desc}
          confirmLabel={STR.permissions.confirmSwitch}
          danger
          onClose={() => { setConfirmMode(null); }}
          onConfirm={() => { const m = confirmMode; setConfirmMode(null); props.onSave({ mode: m }); }}
        />
      )}
    </>
  );
}
