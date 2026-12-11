// M2d remember 工具权限门工厂（拆分自 agent-runner.ts）：
// 主会话与 worker 共用同一套 permissions/rememberDecision 裁决口径。
import { rememberDecision, type PermissionMode } from "../permissions";
import type { Tool } from "../tools";
import { remember } from "../tools/remember";
import { denied } from "./tool-gates";

/** M2d：remember 门语义（可测工厂）：方案门写禁 / 档位表判 deny·ask·allow。 */
export function createGatedRemember(deps: {
  getMode(): PermissionMode;
  isPlanBlocked(): boolean;
  /** ask 裁决时的审批口；缺省 = 非交互 fail-closed 拒绝。 */
  getAsk(): ((args: Record<string, unknown>, signal?: AbortSignal) => Promise<boolean>) | undefined;
}): Tool {
  return {
    name: "remember",
    async run(args, ctx) {
      const mode = deps.getMode();
      // 裁决口径走**共用那一份**（`permissions/rememberDecision`）——主会话与 worker 同一件事
      // 必须同一个答案，两处各写一份就会漂，而漂的方向是 worker 那条更松。
      const decision = rememberDecision({ scope: args.scope, mode, isPlanBlocked: deps.isPlanBlocked });
      if (decision === "deny") {
        return denied(
          "remember",
          mode,
          deps.isPlanBlocked() ? "方案门：先批后写（当前没有已批准的方案）" : "只读档拒写向工具",
        );
      }
      if (decision === "ask") {
        // 项目层写入免批；全局层需审批，无审批口 fail-closed。
        const ask = deps.getAsk();
        if (!ask) return denied("remember", mode, "非交互模式（fail-closed）");
        if (!(await ask(args, ctx.signal))) return denied("remember", mode, "未获批准");
      }
      return remember.run(args, ctx);
    },
  };
}
