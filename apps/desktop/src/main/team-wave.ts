// 一轮里的**波次**：被 @ 到的多个人按顺序跑，**每人开跑前重读共享流**。
//
// 为什么按顺序而不是真并行：两个原因都成立——
//  ① 密钥注入是进程级的（v75 串行闸），并行会串键；
//  ② 真并行时 A 看不到 B「这一轮刚说的」，那正是台账里挂了几轮的限制。
// 按顺序 + 每次重读 ⇒ 后面的成员**看得见前面刚说完的话**，而且不串键。代价是慢一点，写清楚。
import type { AgentEvent } from "../../../../src/events";
import { projectGroupStream } from "../../../../src/agent/team/stream";
import { composeRoundTask } from "../../../../src/agent/team/round-context";

export interface WaveStartResult {
  ok: boolean;
  sessionId?: string;
  error?: string;
  reply?: string;
}

export interface WaveInput {
  speakers: readonly string[];
  /** 群里这一轮的任务书（最后一条 user_message）。 */
  task: string;
  read: () => Promise<readonly AgentEvent[]>;
  start: (memberId: string, task: string) => Promise<WaveStartResult>;
  writeBack: (memberId: string, reply: string) => Promise<void>;
  onSkip?: (memberId: string, reason: string) => void;
  signal?: AbortSignal;
}

export interface WaveResult {
  ok: boolean;
  ran: { memberId: string; sessionId?: string; sawPrior: boolean }[];
  failed?: { memberId: string; error: string };
}

export async function runWave(input: WaveInput): Promise<WaveResult> {
  const ran: WaveResult["ran"] = [];
  const seen = new Set<string>();
  const uniqueSpeakers: string[] = [];
  for (const memberId of input.speakers) {
    if (seen.has(memberId)) continue;
    seen.add(memberId);
    uniqueSpeakers.push(memberId);
  }
  for (const memberId of uniqueSpeakers) {
    if (input.signal?.aborted) {
      return { ok: false, ran, failed: { memberId, error: "波次已取消" } };
    }
    // 每次**重读**：前一个人刚说的话要进后一个人的任务书。
    const events = await input.read();
    const items = projectGroupStream(events).items;
    const sawPrior = items.some((i) => i.kind === "agent");
    const composed = composeRoundTask({ task: input.task, items, speaker: memberId });
    const started = await input.start(memberId, composed);
    if (started.ok !== true) {
      return { ok: false, ran, failed: { memberId, error: started.error ?? "开跑失败" } };
    }
    ran.push({ memberId, ...(started.sessionId === undefined ? {} : { sessionId: started.sessionId }), sawPrior });
    if (started.reply === undefined || started.reply.trim() === "") {
      return { ok: false, ran, failed: { memberId, error: "成员收束后没有最终回复" } };
    }
    try {
      await input.writeBack(memberId, started.reply);
    } catch (error) {
      return {
        ok: false,
        ran,
        failed: { memberId, error: error instanceof Error ? error.message : String(error) },
      };
    }
  }
  return { ok: true, ran };
}
