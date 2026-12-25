import { buildEvolveReport } from "../../../../src/main/evolve/report";
import { activatePlaybookEntry, dormantPlaybookEntry } from "../../../../src/main/evolve/activation";
import { reactivateGlobalExperience, revokeGlobalExperience } from "../../../../src/main/evolve/globalize";
import { setGlobalEvolveFrozen } from "../../../../src/main/evolve/global-playbook-store";
import { setEvolveFrozen } from "../../../../src/main/evolve/governance";
import { rollbackModuleBundle } from "../../../../src/main/evolve/module-rollback";

const NO_OPEN_WORK = "先打开一件作品，再改这件作品的进化设置";

export function createEvolveIpcHandlers(
  resolveOpenWorkspace: () => string | null,
  unboundWorkspace: string,
) {
  const reportWorkspace = (): string => resolveOpenWorkspace() ?? unboundWorkspace;
  const requireOpenWorkspace = (): string => {
    const workspace = resolveOpenWorkspace();
    if (workspace === null) throw new Error(NO_OPEN_WORK);
    return workspace;
  };
  return {
    evolveReport: () => buildEvolveReport(reportWorkspace()),
    evolveSetFrozen: async (frozen: unknown) => {
      const workspace = requireOpenWorkspace();
      await setEvolveFrozen(workspace, frozen === true);
      return buildEvolveReport(workspace);
    },
    evolveActivate: async (id: unknown) => {
      const workspace = requireOpenWorkspace();
      if (typeof id !== "string" || id.trim().length === 0) {
        return { ok: false, reason: "经验 id 必填", report: await buildEvolveReport(workspace) };
      }
      const result = await activatePlaybookEntry(workspace, id, { apply: true });
      const report = await buildEvolveReport(workspace);
      if (result.outcome === "activated" || result.outcome === "already-active") {
        return { ok: true, report };
      }
      if (result.outcome === "refused") {
        return {
          ok: false,
          reason: result.blockers.map((blocker) => blocker.code + "：" + blocker.detail).join("；"),
          report,
        };
      }
      return {
        ok: false,
        reason: result.outcome === "frozen" ? "STOP 冻结中：不激活" : "未应用",
        report,
      };
    },
    evolveDormant: async (id: unknown) => {
      const workspace = requireOpenWorkspace();
      if (typeof id !== "string" || id.trim().length === 0) {
        return { ok: false, reason: "经验 id 必填", report: await buildEvolveReport(workspace) };
      }
      const result = await dormantPlaybookEntry(workspace, id, { apply: true });
      const report = await buildEvolveReport(workspace);
      if (result.outcome === "dormant") return { ok: true, report };
      if (result.outcome === "refused") return { ok: false, reason: result.reason, report };
      return {
        ok: false,
        reason: result.outcome === "frozen" ? "STOP 冻结中：不转休眠" : "未应用",
        report,
      };
    },
    evolveGlobalRevoke: async (id: unknown) => {
      const workspace = reportWorkspace();
      if (typeof id !== "string" || id.trim().length === 0) {
        return { ok: false, reason: "全局经验 id 必填", report: await buildEvolveReport(workspace) };
      }
      const result = await revokeGlobalExperience(id, { apply: true }).catch((err: unknown) => ({
        outcome: "refused" as const,
        reason: err instanceof Error ? err.message : String(err),
      }));
      const report = await buildEvolveReport(workspace);
      if (result.outcome === "revoked") return { ok: true, report };
      if (result.outcome === "refused") return { ok: false, reason: result.reason, report };
      return {
        ok: false,
        reason: result.outcome === "frozen" ? "全局 STOP 冻结中：不撤销" : "未应用",
        report,
      };
    },
    evolveGlobalSetFrozen: async (frozen: unknown) => {
      await setGlobalEvolveFrozen(frozen === true);
      return buildEvolveReport(reportWorkspace());
    },
    evolveGlobalActivate: async (id: unknown) => {
      const workspace = reportWorkspace();
      if (typeof id !== "string" || id.trim().length === 0) {
        return { ok: false, reason: "全局经验 id 必填", report: await buildEvolveReport(workspace) };
      }
      const result = await reactivateGlobalExperience(id, { apply: true }).catch((err: unknown) => ({
        outcome: "refused" as const,
        reason: err instanceof Error ? err.message : String(err),
      }));
      const report = await buildEvolveReport(workspace);
      if (result.outcome === "reactivated") return { ok: true, report };
      if (result.outcome === "refused") return { ok: false, reason: result.reason, report };
      return {
        ok: false,
        reason: result.outcome === "frozen" ? "全局 STOP 冻结中：不恢复" : "未应用",
        report,
      };
    },
    evolveRollbackModule: async (id: unknown, expectedPrevious: unknown) => {
      const workspace = requireOpenWorkspace();
      if (typeof id !== "string" || id.trim().length === 0) {
        return { ok: false, reason: "模块包 id 必填", report: await buildEvolveReport(workspace) };
      }
      if (typeof expectedPrevious !== "string" || expectedPrevious.trim().length === 0) {
        return { ok: false, reason: "要回滚到的版本必填（按界面上看到的那一版传）", report: await buildEvolveReport(workspace) };
      }
      const result = await rollbackModuleBundle(workspace, id, expectedPrevious);
      const report = await buildEvolveReport(workspace);
      return result.ok ? { ok: true, report } : { ok: false, reason: result.reason, report };
    },
  };
}
