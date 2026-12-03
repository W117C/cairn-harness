/**
 * 空任务候选的**采集层**（只读，不写盘）。
 *
 * 分工：判定在 `src/main/empty-sessions.ts`（纯函数，成对判卷），
 * 这里只负责把 listSessions 的投影 + 首行 fork 标记 + 事件类型凑成 facts。
 *
 * 为什么不在 listSessions 里顺手加：列表是全站高频路径（每开一个窗口都扫一遍），
 * 而「事件类型集合」要读文件体。候选清理是低频动作，不该让列表为它付代价。
 */
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  emptySessionCandidates,
  type EmptySessionCandidate,
  type EmptySessionFacts,
} from "../../../../src/main/empty-sessions";
import { listSessions, type SessionInfo } from "../../../../src/main/sessions";
import type { SessionMetadataRecord } from "../../../../src/main/session-metadata";

/** 只读前 N 字节数事件类型。C 档要判「是不是只有用户消息」，读到出现非 user 事件即可停。 */
const TYPE_SCAN_BYTES = 64 * 1024;

/**
 * 扫前若干行拿事件类型集合与「首行是否 fork 记录」。
 * 只读前 64KB：C 档的定义是「只有 session_meta + user_message」，
 * 一旦读到任何别的类型就能立刻判定「不是 C」，不需要读全文。
 */
async function scanTypes(p: string): Promise<{ headIsForkMeta: boolean; eventTypes: string[] }> {
  let text = "";
  try {
    const fh = await open(p, "r");
    try {
      const buf = Buffer.alloc(TYPE_SCAN_BYTES);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      text = buf.subarray(0, bytesRead).toString("utf8");
    } finally {
      await fh.close();
    }
  } catch {
    return { headIsForkMeta: false, eventTypes: [] };
  }
  const types: string[] = [];
  let headIsForkMeta = false;
  let first = true;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // 末行可能被 64KB 截断成半个 JSON —— 丢弃即可，它不影响前面已读到的事实。
      break;
    }
    if (parsed === null || typeof parsed !== "object") continue;
    const rec = parsed as { type?: unknown; fork?: unknown };
    const type = typeof rec.type === "string" ? rec.type : null;
    if (type !== null) types.push(type);
    if (first) {
      headIsForkMeta = type === "session_meta" && rec.fork !== undefined && rec.fork !== null;
      first = false;
    }
  }
  return { headIsForkMeta, eventTypes: types };
}

/**
 * 只读：返回可清理的空任务候选。**不修改任何文件。**
 * 排序与勾选默认值由 `emptySessionCandidates` 决定（A→B→C）。
 */
export async function collectEmptySessionCandidates(
  root: string,
  now: number = Date.now(),
  metadataById?: ReadonlyMap<string, SessionMetadataRecord>,
): Promise<EmptySessionCandidate[]> {
  // ⚠️ 必须把元数据表传进 listSessions：不传 ⇒ `archived` / `pinned` / `projectId`
  // 永远缺席 ⇒ 刚归档的任务立刻又出现在候选里（实测：归档成功、候选数不变）。
  const listed: SessionInfo[] = await listSessions(root, metadataById);
  const facts: EmptySessionFacts[] = [];
  for (const info of listed) {
    // 已经能排除的（置顶/定时/项目/归档/太新）不必读文件体 —— 候选清理只看剩下的。
    const cheap: EmptySessionFacts = {
      id: info.id,
      lines: info.lines,
      mtimeMs: info.mtimeMs,
      ...(info.pinned !== undefined ? { pinned: info.pinned } : {}),
      ...(info.archived !== undefined ? { archived: info.archived } : {}),
      ...(info.projectId !== undefined ? { projectId: info.projectId } : {}),
      ...(info.origin !== undefined ? { origin: info.origin } : {}),
    };
    // 只有「行数落在可能档位里」的才去扫类型：
    //   0 行 ⇒ A 档，不需要类型；>=2 行 ⇒ 才可能要判 C；1 行 ⇒ 要看首行是不是 fork。
    const worthScanning = info.lines === 1 || info.lines >= 2;
    if (worthScanning) {
      const { headIsForkMeta, eventTypes } = await scanTypes(join(root, `${info.id}.jsonl`));
      facts.push({ ...cheap, headIsForkMeta, eventTypes });
    } else {
      facts.push(cheap);
    }
  }
  return emptySessionCandidates(facts, now);
}

/** 供判卷/诊断用：单个会话的原始扫描结果（不做档位判定）。 */
export async function scanSessionFacts(p: string): Promise<{ headIsForkMeta: boolean; eventTypes: string[] }> {
  const st = await stat(p);
  if (!st.isFile()) return { headIsForkMeta: false, eventTypes: [] };
  return await scanTypes(p);
}
