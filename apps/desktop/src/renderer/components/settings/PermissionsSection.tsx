// 权限与安全段（2026-12-02 迁到 ui/PageShell 骨架）。
// 顶部常驻「当前权限档」：最松档（完全允许）用危险色，其余用中性色。
// 档位名与说明只在 MODE_LABEL 里写一份（芯片菜单 / 确认框 / 设置面同源）。
import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import type { AppSettings, PermissionMode } from "../../../../../../src/main/ipc-protocol";
import { selectablePermissionMode } from "../../../../../../src/permissions/modes";
import { STR } from "../../strings";
import { applyRadioNavigation } from "../../radio-nav";
import { OptionCard } from "../settings-ui";
import { Card, Row, Section } from "../ui";
import { ConfirmDialog } from "../ConfirmDialog";
import { MODE_LABEL, permissionConfirmCopy } from "../PermissionMenu";
import "./permissions.css";

const SETTINGS_MODE_IDS = ["read-only", "default", "auto", "full-access"] as const;

export const MODE_OPTIONS: readonly { id: PermissionMode; label: string; desc: string; warn?: string }[] =
  SETTINGS_MODE_IDS.map((id) => {
    const info = MODE_LABEL[id];
    // 2026-11-03 业主：引导与自动两档文案重叠，合并成一个「智能审批」入口（持久化 id 仍是 auto）。
    // 它免的是"逐笔问写"，不是"什么都不问"：风险 ≥ high 的动作照样出卡。
    const warn = id === "auto" ? STR.permissions.modeAutoWarn : id === "full-access" ? STR.permissions.modeFullWarn : undefined;
    return { id, label: info.label, desc: info.desc, ...(warn === undefined ? {} : { warn }) };
  });

/** 当前档位条：业主第 5 条要求「完全允许」时在权限页顶部显示当前档位。
 *  其余档位也显示，但只用中性色——这一条的目的是让「我现在被放宽到什么程度」始终可见，
 *  只在最松档才值得占用一行危险色。 */
function CurrentTier(props: { mode: PermissionMode }): React.JSX.Element {
  const current = selectablePermissionMode(props.mode);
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
    if ((id === "auto" || id === "full-access") && props.settings.mode !== id) {
      setConfirmMode(id);
      return;
    }
    props.onSave({ mode: id });
  };
  const confirmCopy = confirmMode === null ? null : permissionConfirmCopy(confirmMode);
  const selectedIndex = MODE_OPTIONS.findIndex((m) => m.id === selectablePermissionMode(props.settings.mode));
  return (
    <>
      <CurrentTier mode={props.settings.mode} />
      <Section title={STR.permissions.modesTitle} hint={STR.permissions.modesHint}>
        <Card>
          <div className="ss-opt-list" role="radiogroup" aria-label={STR.permissions.modesTitle}>
            {MODE_OPTIONS.map((m) => (
              <OptionCard
                key={m.id}
                checked={selectablePermissionMode(props.settings.mode) === m.id}
                title={m.label}
                desc={m.desc}
                tabIndex={selectablePermissionMode(props.settings.mode) === m.id ? 0 : -1}
                onKeyDown={(e) => {
                  applyRadioNavigation(e, selectedIndex, MODE_OPTIONS.length, (index) => {
                    const target = MODE_OPTIONS[index];
                    if (target !== undefined) requestMode(target.id);
                  });
                }}
                {...(m.warn !== undefined ? { danger: true, warn: m.warn } : {})}
                // 2026-11-02 真机：五档里「自动」和「完全允许」此前同样红描边，风险梯度读不出。
                // 自动 = 警告级（黄），完全允许 = 危险级（红），与权限菜单的档位色点口径一致。
                tone={m.id === "auto" ? "warn" : m.id === "full-access" ? "danger" : "normal"}
                onSelect={() => { requestMode(m.id); }}
              />
            ))}
          </div>
        </Card>
      </Section>

      <Section title={STR.permissions.securityTitle}>
        <Card>
          {/* 方案模式（2026-11-03 业主）：是否先出方案由 agent 自判，这里不再有用户开关。 */}
          <Row label={STR.permissions.network} desc={STR.permissions.networkDesc} />
        </Card>
      </Section>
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
