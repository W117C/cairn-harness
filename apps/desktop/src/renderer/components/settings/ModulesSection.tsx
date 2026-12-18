import { useState } from "react";
import type { EvolveModuleVersionSummary, EvolveModulesReport } from "../../../../../../src/main/ipc-protocol";
import { ConfirmDialog } from "../ConfirmDialog";
import { Badge, SettingsRow, SettingsSection } from "../settings-ui";
import { STR } from "../../strings";

function stateLabel(state: EvolveModuleVersionSummary["state"], loadable: boolean): string {
  // 「已生效」是运行面事实，不是安装事实：没人消费的 kind 只能写「已装」。
  if (state === "active") return loadable ? STR.evolve.modulesStateActive : STR.evolve.modulesStateActiveUnconsumed;
  if (state === "previous") return STR.evolve.modulesStatePrevious;
  if (state === "staged") return STR.evolve.modulesStateStaged;
  if (state === "deprecated") return STR.evolve.modulesStateDeprecated;
  return STR.evolve.modulesStatePruned;
}

function gateLabel(result: "pass" | "fail" | "pending"): string {
  if (result === "pass") return STR.evolve.modulesGatePass;
  if (result === "fail") return STR.evolve.modulesGateFail;
  return STR.evolve.modulesGatePending;
}

function versionDescription(version: EvolveModuleVersionSummary): string {
  const gates = version.gates.length === 0
    ? STR.evolve.modulesNoGates
    : version.gates
      .map((gate) => gateLabel(gate.result).replace("{name}", gate.name))
      .join("、");
  const permissions = version.permissions.length === 0
    ? STR.evolve.modulesNoPermissions
    : STR.evolve.modulesPermissions.replace("{p}", version.permissions.join("、"));
  const blocked = version.execution?.eligible === false
    ? " · " + STR.evolve.modulesExecutionBlocked.replace("{reason}", version.execution.reason ?? STR.evolve.modulesUnknown)
    : "";
  // 已生效却没人消费（本版 desktop-panel）：必须说出来，否则这一行看上去是绿的。
  const unconsumed = version.loadable
    ? ""
    : " · " + STR.evolve.modulesUnconsumed.replace("{reason}", version.unconsumedReason ?? STR.evolve.modulesUnknown);
  return gates + " · " + permissions + blocked + unconsumed;
}

function hasBlockedVersion(versions: readonly EvolveModuleVersionSummary[]): boolean {
  return versions.some((version) =>
    version.state === "active"
    && (version.execution?.eligible === false || version.gates.some((gate) => gate.result === "fail")));
}

/** 已装但运行面没有消费方（不会生效）——与「有阻塞」是两件事，混进同一个数会让人去找一道不存在的门。 */
function hasInertActive(bundle: { activeVersion: string | null; versions: readonly EvolveModuleVersionSummary[] }): boolean {
  return bundle.activeVersion !== null && !activeConsumed(bundle);
}

/** 已生效的版本有没有人消费：没有就不许打绿标（「权限不足」是另一件事，不在这里判）。 */
function activeConsumed(bundle: { activeVersion: string | null; versions: readonly EvolveModuleVersionSummary[] }): boolean {
  const active = bundle.versions.find((version) => version.version === bundle.activeVersion);
  return active !== undefined && active.loadable;
}

export function ModulesSection(props: {
  modules: EvolveModulesReport;
  /** 人工回滚（active/previous 指针对换）；缺席 = 不提供按钮（判卷/纯展示面）。 */
  onRollback?: (id: string, expectedPrevious: string) => void;
  rollbackBusyId?: string | null;
}): React.JSX.Element {
  const modules = props.modules;
  const [ask, setAsk] = useState<{ id: string; from: string; to: string } | null>(null);
  // 汇总「已生效」只算真的会生效的包：装了但没人消费的不能混进这个数（本版 desktop-panel）。
  const activeCount = modules.bundles.filter((bundle) => bundle.activeVersion !== null && activeConsumed(bundle)).length;
  const blockedCount = modules.bundles.filter((bundle) => hasBlockedVersion(bundle.versions)).length;
  const inertCount = modules.bundles.filter(hasInertActive).length;
  return (
    <SettingsSection title={STR.evolve.modulesTitle} hint={STR.evolve.modulesHint}>
      {modules.state === "broken" && (
        <p className="sp-note err" role="alert">
          {STR.evolve.modulesBroken.replace("{detail}", modules.detail?.trim() || STR.evolve.modulesUnknown)}
        </p>
      )}
      {modules.state === "absent" && <p className="sp-note">{STR.evolve.modulesAbsent}</p>}
      {modules.state === "ok" && modules.bundles.length === 0 && (
        <p className="sp-note">{STR.evolve.modulesEmpty}</p>
      )}
      {modules.state === "ok" && modules.bundles.length > 0 && (
        <>
          <SettingsRow label={STR.evolve.modulesTotal}>
            <span className="sp-chips">
              <span className="sp-chip">
                <span className="sp-chip-k">{STR.evolve.totalChip}</span>
                <span className="sp-chip-v">{String(modules.bundles.length)}</span>
              </span>
              <span className="sp-chip">
                <span className="sp-chip-k">{STR.evolve.modulesActive}</span>
                <span className="sp-chip-v">{String(activeCount)}</span>
              </span>
              <span className="sp-chip">
                <span className="sp-chip-k">{STR.evolve.modulesBlocked}</span>
                <span className="sp-chip-v">{String(blockedCount)}</span>
              </span>
              {inertCount > 0 && (
                <span className="sp-chip">
                  <span className="sp-chip-k">{STR.evolve.modulesInert}</span>
                  <span className="sp-chip-v">{String(inertCount)}</span>
                </span>
              )}
            </span>
          </SettingsRow>
          {modules.bundles.map((bundle) => (
            <div className="sp-module" key={bundle.id}>
              <SettingsRow
                label={bundle.id}
                {...(bundle.previousVersion === null
                  ? {}
                  : { desc: STR.evolve.modulesRollbackTo.replace("{version}", bundle.previousVersion) })}
              >
                <Badge tone={bundle.activeVersion !== null && activeConsumed(bundle) && !hasBlockedVersion(bundle.versions) ? "ok" : "neutral"}>
                  {bundle.activeVersion === null
                    ? STR.evolve.modulesBadgeInactive
                    : activeConsumed(bundle)
                      ? STR.evolve.modulesBadgeActive.replace("{version}", bundle.activeVersion)
                      : STR.evolve.modulesBadgeUnconsumed.replace("{version}", bundle.activeVersion)}
                </Badge>
                {/* 「可回滚」要有真入口：没有 onRollback 的纯展示面不摆一枚点了没反应的按钮。 */}
                {props.onRollback !== undefined && bundle.activeVersion !== null && bundle.previousVersion !== null && (
                  <button
                    type="button"
                    className="mini-btn ghost"
                    disabled={props.rollbackBusyId === bundle.id}
                    onClick={() => {
                      setAsk({ id: bundle.id, from: bundle.activeVersion ?? "", to: bundle.previousVersion ?? "" });
                    }}
                  >
                    {props.rollbackBusyId === bundle.id
                      ? STR.evolve.writing
                      : STR.evolve.modulesRollbackAction.replace("{version}", bundle.previousVersion)}
                  </button>
                )}
              </SettingsRow>
              {bundle.versions.map((version) => (
                <SettingsRow
                  key={version.version}
                  label={version.version}
                  desc={versionDescription(version)}
                >
                  <Badge tone={version.state === "active" && version.loadable && version.execution?.eligible !== false ? "ok" : "neutral"}>
                    {stateLabel(version.state, version.loadable)}
                  </Badge>
                </SettingsRow>
              ))}
            </div>
          ))}
          <p className="sp-note">{STR.evolve.modulesFooter}</p>
        </>
      )}
      {ask !== null && props.onRollback !== undefined && (
        <ConfirmDialog
          title={STR.evolve.modulesRollbackConfirmTitle}
          note={STR.evolve.modulesRollbackConfirmNote
            .replace("{id}", ask.id).replace("{from}", ask.from).replace("{to}", ask.to)}
          confirmLabel={STR.evolve.modulesRollbackAction.replace("{version}", ask.to)}
          onClose={() => { setAsk(null); }}
          onConfirm={() => {
            const target = ask;
            setAsk(null);
            props.onRollback?.(target.id, target.to);
          }}
        />
      )}
    </SettingsSection>
  );
}
