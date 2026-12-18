// 首页空态 hero（2026-12-18）：只剩问候语与提示条——项目 chip 已拆到 workbench-empty-chip.tsx，
// 挪到输入卡下方（对照 Claude 桌面端：hero 居中，Project or folder 跟输入框走）。
import type { Dispatch, SetStateAction } from "react";
import type { ProjectDiagnosis } from "../../../../../src/main/ipc-protocol";
import type { SectionId } from "../app-controls";
import { CairnMark } from "../components/CairnMark";
import { ErrorStrip } from "../components/ErrorStrip";
import { ImportDiagnosisCard } from "../components/ImportDiagnosisCard";
import { NoticeStrip } from "../components/NoticeStrip";
import { ProviderBanner } from "../components/ProviderBanner";
import { STR } from "../strings";
import type { SurfaceError } from "../surface-error";

export interface WorkbenchEmptySurfaceProps {
  greeting: string;
  lastError: string | SurfaceError | null;
  clearLastError: () => void;
  activeId: string | null;
  setLogTarget: Dispatch<SetStateAction<string | null>>;
  lastNotice: string | null;
  clearLastNotice: () => void;
  providerOk: boolean | null;
  setSettingsSection: Dispatch<SetStateAction<SectionId | undefined>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  importDiagnosis: { name: string; diagnosis: ProjectDiagnosis } | null;
  setImportDiagnosis: Dispatch<SetStateAction<{ name: string; diagnosis: ProjectDiagnosis } | null>>;
}

export function WorkbenchEmptySurface(props: WorkbenchEmptySurfaceProps): React.JSX.Element {
  const {
    greeting,
    lastError,
    clearLastError,
    activeId,
    setLogTarget,
    lastNotice,
    clearLastNotice,
    providerOk,
    setSettingsSection,
    setSettingsOpen,
    importDiagnosis,
    setImportDiagnosis,
  } = props;

  return (
    <div className="zone-stream">
      <div>
        {lastError !== null && (
          <ErrorStrip
            message={lastError}
            onDismiss={clearLastError}
            {...(activeId !== null ? { onViewLog: () => { setLogTarget(activeId); } } : {})}
          />
        )}
        {lastNotice !== null && <NoticeStrip message={lastNotice} onDismiss={clearLastNotice} />}
        {providerOk === false && (
          <ProviderBanner onOpenSettings={() => { setSettingsSection("provider"); setSettingsOpen(true); }} />
        )}
        {importDiagnosis !== null && (
          <ImportDiagnosisCard
            name={importDiagnosis.name}
            diagnosis={importDiagnosis.diagnosis}
            onDismiss={() => { setImportDiagnosis(null); }}
          />
        )}
      </div>
      <div className="empty">
        <h1 className="empty-greet" data-dsh-claude-part="hero-headline" data-dsh-claude-holds="hero-mark">
          <CairnMark className="empty-greet-mark" />
          <span><span className="empty-greet-period">{greeting}，</span>{STR.empty.greetingAsk}</span>
        </h1>
      </div>
    </div>
  );
}
