export type WorkerEvidence = "verified" | "failed" | "stale" | "absent";

/** 执行终态之外的交付验收。`evidence` 复用 worker 回程四态，不另造验证枚举。 */
export interface DeliveryAcceptance {
  accepted: boolean;
  evidence?: WorkerEvidence;
  reason?: string;
}

export interface DeliveryAcceptanceInput {
  mode: string;
  terminalResolved?: boolean;
  terminalStatus?: "done" | "failed" | "cancelled";
  lastResult?: {
    artifacts: {
      files_changed?: string[];
      verified?: WorkerEvidence;
    };
  };
}

export type DeliveryAcceptanceLabel = "交付通过" | "交付未通过" | "交付过期" | "交付未验证";

/** worker 执行完成后的交付验收判据。
 *  read worker 是咨询，没有代码交付要验；write worker 只有真改过文件时才要求 `verified`。
 *  `done` 保持不变，验收结果另列，避免把执行成功与可合并混成同一个布尔。 */
export function deliveryAcceptanceFor(worker: DeliveryAcceptanceInput): DeliveryAcceptance {
  if (worker.terminalResolved !== true || worker.terminalStatus !== "done") {
    return { accepted: false, reason: "not_done" };
  }
  if (worker.mode === "read") return { accepted: true };
  const result = worker.lastResult;
  if (result === undefined) return { accepted: false, evidence: "absent", reason: "result_missing" };
  if ((result.artifacts.files_changed?.length ?? 0) === 0) {
    const evidence = result.artifacts.verified;
    if (evidence === "failed" || evidence === "stale" || evidence === "absent") {
      return { accepted: false, evidence, reason: "verification_" + evidence };
    }
    return { accepted: true };
  }
  const evidence = result.artifacts.verified ?? "absent";
  if (evidence === "verified") return { accepted: true, evidence };
  return { accepted: false, evidence, reason: "verification_" + evidence };
}

export function acceptanceLabelFor(acceptance: DeliveryAcceptance): DeliveryAcceptanceLabel {
  if (acceptance.accepted) return "交付通过";
  if (acceptance.evidence === "failed") return "交付未通过";
  if (acceptance.evidence === "stale") return "交付过期";
  return "交付未验证";
}
