// 记录模型建议的目标措辞。用户确认前，续跑按原目标与预算判断。
import { ToolError, type Tool, type ToolContext, type ToolResult } from "./base.js";
import type { AgentEvent } from "../events";

export const REFINE_GOAL_TOOL = "refine_goal";

/** 会话当前目标态里本工具需要的那几项（结构接口：测不必造完整 GoalView）。 */
export interface GoalViewLike {
  objective: string;
  maxTurns: number;
  maxUsd: number;
  turn: number;
  stopped: string | null;
}

export function createRefineGoalTool(currentGoal: () => Promise<GoalViewLike | null>): Tool {
  return {
    name: REFINE_GOAL_TOOL,
    async run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
      if (!ctx.emit) return { ok: false, output: "refine_goal: 无落流通道（fail-closed：目标锚点必须可审计）" };
      for (const k of ["max_turns", "max_usd", "budget", "turns"] as const) {
        if (args[k] !== undefined) {
          throw new ToolError(`refine_goal: ${k} 不归模型改——轮次帽与美元闸由人设定（要改请到 goal 面板）；本工具只记录目标措辞建议`);
        }
      }
      const objective = typeof args.objective === "string" ? args.objective.trim() : "";
      if (objective === "") throw new ToolError("refine_goal: objective 必须是非空字符串（空目标等于让 agent 自己猜要干什么）");

      const view = await currentGoal();
      if (view === null) {
        return { ok: false, output: "refine_goal: 这个会话没有已武装的长任务目标 ⇒ 模型不自行武装（续跑与预算闸归人）" };
      }
      if (view.stopped !== null) {
        return { ok: false, output: "refine_goal: 该目标已停（" + view.stopped + "）⇒ 要接着跑请用户重新设定目标" };
      }

      // 沿用 goal_set 的建议来源标记，回放时仍以用户设置为准。
      const ev: AgentEvent = {
        type: "goal_set",
        objective,
        max_turns: view.maxTurns,
        max_usd: view.maxUsd,
        set_by: "model",
      };
      await ctx.emit(ev);
      const usd = view.maxUsd > 0 ? "美元上限 $" + view.maxUsd.toFixed(4) : "美元闸关（只按轮次停）";
      return {
        ok: true,
        output: "[goal] 已记录目标措辞建议：" + objective +
          "；轮次上限 " + String(view.maxTurns) + "、" + usd + " 均照原样（归人，本工具不动）" +
          "；当前是第 " + String(view.turn) + " 轮，用户确认前仍按原目标继续。",
      };
    },
  };
}
