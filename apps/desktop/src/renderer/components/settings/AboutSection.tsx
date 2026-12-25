// 设置页「关于与更新」与「快捷键」段（自 settings-sections.tsx 拆出，对齐 settings/KernelSection.tsx 先例）。
// settings-sections.tsx 保留同名 re-export，既有外部 import 面零变更。
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { BuildInfo } from "../../../../../../src/main/build-info";
import type { DoctorReport } from "../../../../../../src/main/doctor";
import type { AppSettings } from "../../../../../../src/main/ipc-protocol";
import type { LicenseState } from "../../../../../../src/main/license";
import type { SectionId } from "../../app-controls";
import { isCompositionEnter } from "../../ime";
import { SHORTCUT_GROUPS } from "../../shortcuts";
import { STR } from "../../strings";
import { ConfirmDialog } from "../ConfirmDialog";
import { Field, SettingsRow, SettingsSection } from "../settings-ui";
import {
  doctorReportText,
  doctorRows,
  doctorTarget,
  doctorVerdictText,
  type DoctorKeyStatus,
  type DoctorRow,
} from "./doctor-view";

/** 「关于与更新」诊断信息折叠区文案（术语收容所）：工程词集中在这里供对照，
 *  正文一律说人话（总纲阶段 3-3「去掉界面中所有内部术语」的收容侧）。 */
export const DIAGNOSTICS_TEXT =
  "调度器：serveScheduler 常驻；运行历史 = journal 投影；技能正文由 expandSkillInvocation 展开。" +
  "主进程日志写在应用数据目录的 logs/main.log（超过 2 MiB 轮转为 main.1.log），" +
  "可从菜单栏「帮助 → 打开日志文件夹」打开。以上为工程术语，供排查时对照日志使用。";

// ── 关于与更新段 ─────────────────────────────────────────────────────────

/** 只把 ISO 日期截到日：签发的 expires_at 常带 T00:00:00Z，原样显示又长又像调试串。 */
function licenseDate(iso: string): string {
  const m = /^\d{4}-\d{2}-\d{2}/.exec(iso);
  return m === null ? iso : m[0];
}

/** 许可证状态 → 一行给人看的话（四态全显式；不把「没校验」说成「有效」）。 */
export function licenseLabel(state: LicenseState | null | undefined): string {
  if (state === null || state === undefined) return "未读取";
  switch (state.state) {
    case "valid": return state.expiresAt === null ? "有效 · " + state.licensee : "有效 · " + state.licensee + " · 至 " + licenseDate(state.expiresAt);
    case "expired": return "已过期 · " + state.licensee;
    case "invalid": return "无效 · " + state.reason;
    case "inactive": return "未激活";
  }
}

/** 到期摘要：30 天内才提醒；过期/当天/未来 N 天各一句。`now` 注入便于判卷不赌时钟。 */
export function licenseExpiryHint(state: LicenseState | null | undefined, now: number = Date.now()): string | null {
  if (state === null || state === undefined) return null;
  if (state.state === "expired") return `已于 ${licenseDate(state.expiresAt)} 过期`;
  if (state.state !== "valid" || state.expiresAt === null) return null;
  const at = Date.parse(state.expiresAt);
  if (Number.isNaN(at)) return null;
  const days = Math.ceil((at - now) / (24 * 60 * 60 * 1000));
  if (days < 0) return `已于 ${licenseDate(state.expiresAt)} 过期`;
  if (days === 0) return "今天到期";
  if (days <= 30) return `还有 ${String(days)} 天到期`;
  return null;
}

/** 诊断结果的行渲染：失败的、且应用里能改的项做成按钮，点了跳到对应设置分区；
 *  其余（Node / 工作区 / 设置文件 / 会话数据）保持只读行——不摆「点了没反应」的入口。 */
export function DoctorResultView(props: {
  rows: readonly DoctorRow[];
  onOpenSection?: (section: SectionId) => void;
}): React.JSX.Element {
  return (
    <>
      {props.rows.map((row) => {
        const target = row.ok ? undefined : doctorTarget(row.id);
        const body = (
          <>
            <span className="ss-doctor-mark" aria-hidden="true">{row.ok ? "✓" : "✗"}</span>
            <span className="ss-doctor-label">{row.label}</span>
            <span className="ss-doctor-detail">{row.detail}{row.hint !== undefined ? `（${row.hint}）` : ""}</span>
          </>
        );
        return target !== undefined && props.onOpenSection !== undefined ? (
          <button
            key={row.id}
            type="button"
            data-doctor-id={row.id}
            className={"ss-doctor-row ss-doctor-row-action " + (row.ok ? "ok" : "bad")}
            aria-label={`${row.label}：到设置里处理`}
            title="到设置里处理这一项"
            onClick={() => { props.onOpenSection?.(target); }}
          >
            {body}
            <ChevronRight size={13} className="ss-doctor-go" aria-hidden="true" />
          </button>
        ) : (
          <div key={row.id} data-doctor-id={row.id} className={"ss-doctor-row " + (row.ok ? "ok" : "bad")}>
            {body}
          </div>
        );
      })}
    </>
  );
}

type DoctorState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; report: DoctorReport; keys: DoctorKeyStatus | null };

export function AboutSection(props: {
  version: string | null;
  updateMsg: string | null;
  onCheckUpdate: () => void;
  /** 更新源地址（settings.updateManifestUrl）；空 = 未配置。 */
  updateManifestUrl?: string;
  /** 单键直写更新源（不走 panelPatch 白名单）。 */
  onSaveManifest?: (url: string) => void;
  /** 工程细节（术语收容所）；缺省用 DIAGNOSTICS_TEXT。 */
  diagnostics?: string;
  /** 许可证状态（getState().license；缺省 undefined 显示「未读取」而不是「未激活」）。 */
  license?: LicenseState | null;
  /** 诊断失败项的落点：切到对应设置分区（缺省 = 不给按钮，保持只读）。 */
  onOpenSection?: (section: SectionId) => void;
  /** 导入许可证成功后回灌状态（缺省 = 只显示本次导入结果，不更新上方标签）。 */
  onLicenseChanged?: (state: LicenseState) => void;
  /** 导入偏好成功后回灌整份设置（缺省 = 只显示回执，不刷新面板）。 */
  onPreferencesImported?: (settings: AppSettings) => void;
  /** 包内 build-info.json；开发态/旧包为 null（版本行只显示版本号）。 */
  build?: BuildInfo | null;
}): React.JSX.Element {
  // v34「运行诊断」：按钮点下去才跑（会做一次沙箱自检，不在面板打开时偷偷跑）。
  const [doctor, setDoctor] = useState<DoctorState>({ status: "idle" });
  /** 「复制报告」的回执：null = 还没点过/已重新诊断；成功与失败都给一句，不静默。 */
  const [copyMsg, setCopyMsg] = useState<string | null>(null);
  /** 许可证导入的三态：idle / importing / 一句话回执。 */
  const [licenseBusy, setLicenseBusy] = useState(false);
  const [licenseMsg, setLicenseMsg] = useState<string | null>(null);
  /** 「导出诊断包」的忙碌/回执：文件落盘成功要给路径，取消不报错。 */
  const [exportBusy, setExportBusy] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  /** 偏好备份的忙碌/回执：导入会覆盖当前偏好，成功/失败都要有回执。 */
  const [prefBusy, setPrefBusy] = useState(false);
  const [prefMsg, setPrefMsg] = useState<string | null>(null);
  const exportPreferences = async (): Promise<void> => {
    setPrefBusy(true);
    setPrefMsg(null);
    try {
      const r = await window.agent.exportPreferences();
      if (r.canceled === true) { setPrefMsg("已取消导出"); return; }
      if (r.ok && r.path !== undefined) { setPrefMsg(`已保存：${r.path}`); return; }
      setPrefMsg(`导出失败：${r.error ?? "未知原因"}`);
    } catch (err) {
      setPrefMsg(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPrefBusy(false);
    }
  };
  const [pendingImport, setPendingImport] = useState<{ patch: Record<string, unknown>; ignored: string[] } | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const importPreferences = async (): Promise<void> => {
    setPrefBusy(true);
    setPrefMsg(null);
    try {
      const r = await window.agent.importPreferences();
      if (r.canceled === true) { setPrefMsg("已取消导入"); return; }
      if (!r.ok || r.patch === undefined) { setPrefMsg(`导入失败：${r.error ?? "备份不合格"}`); return; }
      // 先预览、后应用：导入是覆盖写，不能让用户在没看见改了哪几项时就落盘。
      setPendingImport({ patch: r.patch as Record<string, unknown>, ignored: r.ignored ?? [] });
    } catch (err) {
      setPrefMsg(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPrefBusy(false);
    }
  };
  const applyPendingImport = async (): Promise<void> => {
    if (pendingImport === null) return;
    setPrefBusy(true);
    try {
      const next = await window.agent.setSettings(pendingImport.patch);
      props.onPreferencesImported?.(next);
      const count = Object.keys(pendingImport.patch).length;
      const ignored = pendingImport.ignored.length > 0 ? `；忽略 ${pendingImport.ignored.length} 项不认识的设置` : "";
      setPrefMsg(`已导入 ${count} 项偏好${ignored}`);
      setPendingImport(null);
    } catch (err) {
      setPrefMsg(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPrefBusy(false);
    }
  };
  const resetPreferences = async (): Promise<void> => {
    setPrefBusy(true);
    try {
      const next = await window.agent.resetPreferences();
      props.onPreferencesImported?.(next);
      setPrefMsg("已恢复默认偏好");
      setResetOpen(false);
    } catch (err) {
      setPrefMsg(`恢复失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPrefBusy(false);
    }
  };
  const exportDiagnostics = async (): Promise<void> => {
    if (doctor.status !== "ready") return;
    setExportBusy(true);
    setExportMsg(null);
    try {
      const text = doctorReportText({
        version: props.version,
        generatedAt: new Date().toISOString(),
        verdict: doctorVerdictText(doctor.report, doctorRowsView),
        rows: doctorRowsView,
      });
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
      const r = await window.agent.exportDiagnostics(text, `Cairn-diagnostics-${stamp}.md`);
      if (r.canceled === true) { setExportMsg("已取消导出"); return; }
      if (r.ok && r.path !== undefined) { setExportMsg(`已保存：${r.path}`); return; }
      setExportMsg(`导出失败：${r.error ?? "未知原因"}`);
    } catch (err) {
      setExportMsg(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExportBusy(false);
    }
  };
  const importLicense = async (): Promise<void> => {
    setLicenseBusy(true);
    setLicenseMsg(null);
    try {
      const r = await window.agent.importLicense();
      if ("canceled" in r && r.canceled === true) { setLicenseMsg("已取消导入"); return; }
      if (r.ok && r.state.state === "valid") {
        props.onLicenseChanged?.(r.state);
        setLicenseMsg(`许可证已导入：${r.state.licensee}`);
        return;
      }
      if (r.ok && r.state.state === "expired") {
        props.onLicenseChanged?.(r.state);
        setLicenseMsg(`许可证已导入，但已过期：${r.state.licensee}`);
        return;
      }
      setLicenseMsg(`导入失败：${r.error ?? "签名或文件不合格"}`);
    } catch (err) {
      setLicenseMsg(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLicenseBusy(false);
    }
  };
  const runDoctor = async () => {
    setCopyMsg(null);
    setDoctor({ status: "loading" });
    try {
      const [report, keys] = await Promise.all([
        window.agent.doctor(),
        window.agent.providerKeyStatus().catch(() => null),
      ]);
      if (!report.ok) { setDoctor({ status: "error", error: report.error }); return; }
      setDoctor({ status: "ready", report: report.report, keys });
    } catch (err) {
      setDoctor({ status: "error", error: err instanceof Error ? err.message : String(err) });
    }
  };
  const doctorRowsView = doctor.status === "ready" ? doctorRows(doctor.report, doctor.keys) : [];
  return (
    <SettingsSection title="版本与更新">
      <SettingsRow label="版本">
        {/* 2026-11-02 真机：版本 + 构建时间 + 签名 + 冒烟 + commit 全挤在一行，右侧被裁成「已过」。
            版本号单独一行，构建信息另起一行允许折行。 */}
        <div className="ss-inline ss-version">
          {props.version !== null ? <span className="sp-tag">{props.version}</span> : <span className="sp-dim">未获取</span>}
          {props.build !== undefined && props.build !== null && (
            <span className="sp-dim ss-version-meta" role="status">
              构建于 {props.build.createdAt.slice(0, 10)} · 签名 {props.build.signature} · 打包冒烟 {props.build.packagedSmoke === "passed" ? "已通过" : "未通过"}
              {props.build.sourceCommit !== undefined && <> · {props.build.sourceCommit.slice(0, 8)}{props.build.sourceDirty ? "（含未提交修改）" : ""}</>}
            </span>
          )}
        </div>
      </SettingsRow>
      <SettingsRow label="许可证" desc="导入发行方签发的 license.json；验签通过才会覆盖现有文件。">
        <div className="ss-inline">
          <span className="sp-tag">{licenseLabel(props.license)}</span>
          {licenseExpiryHint(props.license) !== null && <span className="sp-dim" role="status">{licenseExpiryHint(props.license)}</span>}
          <button type="button" className="mini-btn" disabled={licenseBusy} onClick={() => { void importLicense(); }}>
            {licenseBusy ? "导入中…" : "导入许可证…"}
          </button>
          {licenseMsg !== null && <span className="sp-dim" role="status">{licenseMsg}</span>}
        </div>
      </SettingsRow>
      <SettingsRow label="更新">
        {/* 2026-11-02：此前是 ghost 变体（透明底、无描边），读作一行文字而不是按钮。
            它是这个分区的主操作，回到默认描边按钮。 */}
        <button type="button" className="mini-btn" onClick={props.onCheckUpdate}>检查更新</button>
        {props.updateMsg !== null && <span className="sp-dim">{props.updateMsg}</span>}
      </SettingsRow>
      {/* 更新源（2026-10-18 补）：此前这个字段只能改 settings.json，界面上是死胡同——
          「未配置更新源」永远消不掉，用户没有任何地方可以填。字段本身一直在 settings 里
          （settings.ts updateManifestUrl），缺的只是一个入口。 */}
      {props.onSaveManifest !== undefined && (
        <SettingsRow label={STR.update.manifestLabel} desc={STR.update.manifestDesc}>
          <div className="ss-inline">
            <Field width="full">
              <input
                aria-label={STR.update.manifestLabel}
                defaultValue={props.updateManifestUrl ?? ""}
                placeholder={STR.update.manifestPlaceholder}
                onKeyDown={(e) => { if (e.key === "Enter" && !isCompositionEnter(e, null)) { e.preventDefault(); e.currentTarget.blur(); } }}
                onBlur={(e) => {
                  const next = e.target.value.trim();
                  if (next !== (props.updateManifestUrl ?? "")) props.onSaveManifest?.(next);
                }}
              />
            </Field>
            {(props.updateManifestUrl ?? "") === "" && <span className="sp-dim">{STR.update.manifestEmpty}</span>}
          </div>
        </SettingsRow>
      )}
      <SettingsRow label="偏好备份" desc="只含主题、字号、权限档、内核档位、预算与开关；模型、项目路径、会话不进备份。">
        <div className="ss-inline">
          <button type="button" className="mini-btn" disabled={prefBusy} onClick={() => { void exportPreferences(); }}>
            导出偏好…
          </button>
          <button type="button" className="mini-btn" disabled={prefBusy} onClick={() => { void importPreferences(); }}>
            导入偏好…
          </button>
          <button type="button" className="mini-btn danger-text" disabled={prefBusy} onClick={() => { setResetOpen(true); }}>
            恢复默认…
          </button>
          {prefMsg !== null && <span className="sp-dim" role="status">{prefMsg}</span>}
        </div>
      </SettingsRow>
      <SettingsRow label="运行诊断" desc="检查环境、密钥、权限、沙箱、工作区与插件状态（只读，含一次沙箱自检）。">
        <div className="ss-inline">
          <button type="button" className="mini-btn" disabled={doctor.status === "loading"} onClick={() => { void runDoctor(); }}>
            {doctor.status === "loading" ? "诊断中…" : "运行诊断"}
          </button>
          <button
            type="button"
            className="mini-btn"
            disabled={doctor.status !== "ready"}
            title="把这份诊断报告复制到剪贴板，便于贴进问题反馈"
            onClick={() => {
              if (doctor.status !== "ready") return;
              if (typeof navigator === "undefined" || navigator.clipboard === undefined) {
                setCopyMsg("复制失败：剪贴板不可用");
                return;
              }
              const text = doctorReportText({
                version: props.version,
                generatedAt: new Date().toISOString(),
                verdict: doctorVerdictText(doctor.report, doctorRowsView),
                rows: doctorRowsView,
              });
              void navigator.clipboard.writeText(text).then(
                () => { setCopyMsg("已复制诊断报告"); },
                (err: unknown) => { setCopyMsg(`复制失败：${err instanceof Error ? err.message : String(err)}`); },
              );
            }}
          >
            复制报告
          </button>
          <button
            type="button"
            className="mini-btn"
            disabled={doctor.status !== "ready" || exportBusy}
            title="导出诊断报告 + 主进程日志尾部（Markdown），便于附到问题反馈"
            onClick={() => { void exportDiagnostics(); }}
          >
            {exportBusy ? "导出中…" : "导出诊断包…"}
          </button>
          {copyMsg !== null && <span className="sp-dim" role="status">{copyMsg}</span>}
          {exportMsg !== null && <span className="sp-dim" role="status">{exportMsg}</span>}
        </div>
      </SettingsRow>
      {doctor.status === "error" && (
        <div className="ss-note err" role="alert">诊断失败：{doctor.error}</div>
      )}
      {doctor.status === "ready" && (
        <div className="ss-doctor" role="status" aria-label="诊断结果">
          <div className="ss-doctor-verdict">{doctorVerdictText(doctor.report, doctorRowsView)}</div>
          <DoctorResultView rows={doctorRowsView} onOpenSection={props.onOpenSection} />
        </div>
      )}
      <SettingsRow label="工程细节">
        <details className="ss-diag">
          <summary>展开</summary>
          <div className="ss-diag-body">{props.diagnostics ?? DIAGNOSTICS_TEXT}</div>
        </details>
      </SettingsRow>
      {pendingImport !== null && (
        <ConfirmDialog
          title="导入偏好？"
          note={`将覆盖 ${Object.keys(pendingImport.patch).length} 项：${Object.keys(pendingImport.patch).slice(0, 8).join("、")}${Object.keys(pendingImport.patch).length > 8 ? " 等" : ""}。模型、项目路径、会话与首启标记不会改变。`}
          confirmLabel="应用"
          onConfirm={() => { void applyPendingImport(); }}
          onClose={() => { setPendingImport(null); }}
        />
      )}
      {resetOpen && (
        <ConfirmDialog
          title="恢复默认偏好？"
          note="会把主题、字号、权限档、预算与开关恢复为默认；模型、项目路径、会话与首启标记不会改变。"
          confirmLabel="恢复默认"
          onConfirm={() => { void resetPreferences(); }}
          onClose={() => { setResetOpen(false); }}
        />
      )}
    </SettingsSection>
  );
}

/** 快捷键（P3-3 · brief 九节）：核心表渲染自 SHORTCUTS（单一事实源——Sidebar/命令面板 tooltip 同源）；
 *  完整速查（含窗格/视图键）按 ⌘/ 弹层。 */
export function ShortcutsSection(): React.JSX.Element {
  return (
    /* 2026-11-02：此前只列 13 条核心键，但 ⌘/ 弹层有 40+ 条（含窗格/视图/查找族）——
       同一件事两份数据，设置页成了精简版。现在直接渲染完整分组表（SHORTCUT_GROUPS，
       与 ⌘/ 弹层同一事实源）；核心键仍由 SHORTCUTS 承担 tooltip 取键。 */
    <SettingsSection title="按键一览" hint="完整速查表按 ⌘/ 随时调出">
      {SHORTCUT_GROUPS.map((g) => (
        <div key={g.title}>
          <h2 className="ss-sec-title kx-group-title">{g.title}</h2>
          <div className="kx-list">
            {g.rows.map((row) => (
              <div className="kx-row" key={`${g.title}:${row.keys}:${row.what}`}>
                <kbd className="kx-keys">{row.keys}</kbd>
                <span className="kx-what">{row.what}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </SettingsSection>
  );
}
