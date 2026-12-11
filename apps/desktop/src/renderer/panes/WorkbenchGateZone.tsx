import { lazy } from "react";
import { ClarifyCard } from "../components/ClarifyCard";
import { PlanCard } from "../components/PlanCard";
import type { WorkbenchShellDeps } from "./workbench-view-deps";

const ApprovalCard = lazy(() => import("../components/ApprovalCard").then((m) => ({ default: m.ApprovalCard })));

type WorkbenchGateZoneProps = Pick<WorkbenchShellDeps,
  "asksForActive" | "pendingClarify" | "pendingPlan" | "permissionGuard" | "setLastError"
>;

export function WorkbenchGateZone({
  asksForActive, pendingClarify, pendingPlan, permissionGuard, setLastError,
}: WorkbenchGateZoneProps) {
  return (
    <div className="zone-gate">
      {/* 多张待批（2026-12-07 运行状态第二批）：列表现在会同时停多张；
          先给一句计数，读者才知道列表还没完。 */}
      {asksForActive.length > 1 && (
        <div
          role="status"
          style={{ color: "var(--muted-foreground)", fontSize: "var(--text-note, 12px)", padding: "0 2px 6px" }}
        >
          还有 {asksForActive.length - 1} 张待批
        </div>
      )}
      {asksForActive.map((ask) => (
        <ApprovalCard
          key={ask.askId}
          ask={ask}
          // 连拦降级（§2.2 双向断路器）：一键落到**比当前更保守**的那一档。
          // 为什么落「需要审批」而不是再往下：auto 是「免逐笔问写」的档，
          // 连拦说明被免掉的那层正在出事，退回逐笔审批就是这副断路器要说的话。
          // 2026-12-06 业主裁：**写本任务覆盖，不再动全局**。
          onDowngrade={() => { permissionGuard.apply("default"); }}
          onDecide={(approved, scope) => {
            void window.agent.decide(ask.askId, approved, scope).then((ok) => {
              if (!ok) setLastError("审批提交失败");
            }).catch((err: unknown) => {
              setLastError(`审批提交失败：${err instanceof Error ? err.message : String(err)}`);
            });
          }}
        />
      ))}
      {asksForActive.length === 0 && pendingClarify !== null && (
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
      {asksForActive.length === 0 && pendingClarify === null && pendingPlan !== null && (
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
