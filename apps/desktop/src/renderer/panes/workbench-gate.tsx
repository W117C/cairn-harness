import type { Dispatch, SetStateAction } from "react";
import type { ClarifyQuestion, PlanProposal } from "../../../../../src/events";
import type { AskPayload, PermissionMode } from "../../../../../src/main/ipc-protocol";
import { ApprovalCard } from "../components/ApprovalCard";
import { ClarifyCard } from "../components/ClarifyCard";
import { MODE_LABEL } from "../components/PermissionMenu";
import { PlanCard } from "../components/PlanCard";

export interface WorkbenchGateProps {
  askForActive: AskPayload | null;
  pendingClarify: { callId: string; questions: ClarifyQuestion[]; } | null;
  pendingPlan: { callId: string; plan: PlanProposal; } | null;
  runningActive: boolean;
  setMode: Dispatch<SetStateAction<PermissionMode>>;
  setLastNotice: (message: string, sessionId?: string | undefined) => void;
  setLastError: (message: string, sessionId?: string | undefined) => void;
}

export function WorkbenchGate(props: WorkbenchGateProps): React.JSX.Element {
  const { askForActive, pendingClarify, pendingPlan, runningActive, setMode, setLastNotice, setLastError } = props;
  return (
    <div className="zone-gate">
      {askForActive !== null && (
        <ApprovalCard
          ask={askForActive}
          onDowngrade={() => {
            void window.agent.setSettings({ mode: "default" }).then(() => {
              setMode("default");
              setLastNotice(`权限档已降到「${MODE_LABEL.default.label}」——${MODE_LABEL.default.desc}`);
            }).catch((err: unknown) => {
              setLastError(`权限档保存失败：${err instanceof Error ? err.message : String(err)}`);
            });
          }}
          onDecide={(approved, scope) => {
            void window.agent.decide(askForActive.askId, approved, scope).then((ok) => {
              if (!ok) setLastError("审批提交失败");
            }).catch((err: unknown) => {
              setLastError(`审批提交失败：${err instanceof Error ? err.message : String(err)}`);
            });
          }}
        />
      )}
      {askForActive === null && pendingClarify !== null && (
        <ClarifyCard
          key={pendingClarify.callId}
          callId={pendingClarify.callId}
          questions={pendingClarify.questions}
          onSubmit={(callId, answers) => {
            void window.agent.submitClarify(callId, answers).then((ok) => {
              if (!ok) setLastError("澄清提交失败");
            }).catch((err: unknown) => {
              setLastError(`澄清提交失败：${err instanceof Error ? err.message : String(err)}`);
            });
          }}
        />
      )}
      {askForActive === null && pendingClarify === null && pendingPlan !== null && (
        <PlanCard
          key={pendingPlan.callId}
          callId={pendingPlan.callId}
          plan={pendingPlan.plan}
          onDecide={(approved, callId) => {
            void window.agent.decidePlan(approved, callId).then((ok) => {
              if (!ok) setLastError("方案决议失败");
            }).catch((err: unknown) => {
              setLastError(`方案决议失败：${err instanceof Error ? err.message : String(err)}`);
            });
          }}
        />
      )}
    </div>
  );
}
