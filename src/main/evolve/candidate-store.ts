// 候选档案存储（Cairn Evolve · P3）：每个候选取一个 JSON 快照，状态可更新（draft→…→promoted）。
// 档案不是事实源：事实仍是 Episode/Experiment/Playbook；这里的评分与族谱用于父代采样与审计。

import { join } from "node:path";
import { validateCandidate, type CandidateRecord } from "../../agent/evolve/candidates";
import { evolveDirFor } from "./paths";
import { listEvolveRecords, readEvolveRecord, writeEvolveRecord } from "./record-store";

export const CANDIDATES_DIR = "candidates";

export function candidatesDirFor(workspace: string): string {
  return join(evolveDirFor(workspace), CANDIDATES_DIR);
}

export function candidatePathFor(workspace: string, id: string): string {
  return join(candidatesDirFor(workspace), id + ".json");
}

export async function loadCandidate(workspace: string, id: string): Promise<CandidateRecord | null> {
  const raw = await readEvolveRecord(candidatePathFor(workspace, id));
  if (raw === null) return null;
  const candidate = raw as unknown as CandidateRecord;
  return validateCandidate(candidate).length === 0 ? candidate : null;
}

/** 新建候选；同 id 已存在 ⇒ 拒绝（状态更新走 saveCandidate）。 */
export async function createCandidate(workspace: string, candidate: CandidateRecord): Promise<string> {
  const issues = validateCandidate(candidate);
  if (issues.length > 0) throw new Error("候选不合法：" + issues.join("；"));
  return writeEvolveRecord(candidatePathFor(workspace, candidate.id), candidate, "候选 " + candidate.id + " 已存在");
}

/** 状态/晋升字段更新；不新建 id。 */
export async function saveCandidate(workspace: string, candidate: CandidateRecord): Promise<string> {
  const issues = validateCandidate(candidate);
  if (issues.length > 0) throw new Error("候选不合法：" + issues.join("；"));
  return writeEvolveRecord(candidatePathFor(workspace, candidate.id), candidate);
}

/** 列表：新档案在前；坏档跳过（CLI 可另报）。 */
export async function listCandidates(workspace: string): Promise<CandidateRecord[]> {
  return listEvolveRecords(candidatesDirFor(workspace), (id) => loadCandidate(workspace, id), "newest");
}
