import { app } from "electron";
import { globalMemoryDir, projectMemoryDir } from "../../../../../src/agent/memory/store";
import { grantPatch, projectSecretGrants, requestPatch } from "../../../../../src/agent/team/secrets";
import { projectGroupStream } from "../../../../../src/agent/team/stream";
import type { ImHost } from "../../../../../src/im/host";
import { getLastWorkspace } from "../../../../../src/main/runner-workspace";
import { readSessionEvents, workspaceOfSessionsRoot } from "../../../../../src/main/sessions";
import type { TeamRosterPayload } from "../../../../../src/main/ipc-protocol";
import { providerKeyBackend } from "../../../../../src/main/provider-keys";
import { getSettings } from "../../../../../src/main/settings-handlers";
import { planRound } from "../../../../../src/orchestration/speech";
import type { KernelHost } from "../kernel-host";
import { memoryPanelFor } from "../memory-panel";
import { defaultStartDeps, dispatchToMember, type StartRun } from "../team-dispatch";
import { createTeamGroup } from "../team-group";
import { advanceGroupRound, groupTaskOf } from "../team-round";
import { appendTeamPatch, readTeamRecords, readTeamRoster, saveTeamMemberLifecycle, teamLogPath } from "../team-store";
import { runTeamGroupWave } from "../team-wave-runtime";

interface TeamImIpcDeps {
  explicitSessionsRoot: (workspace: unknown) => Promise<string | undefined>;
  teamInsightsOf: (
    roster: Awaited<ReturnType<typeof readTeamRoster>>,
    settings: Awaited<ReturnType<typeof getSettings>>,
  ) => Promise<NonNullable<TeamRosterPayload["insights"]>>;
  run: StartRun;
  hasWorkspace: KernelHost["hasWorkspace"];
  getImHost: () => ImHost | null;
}

/** IM 密钥落盘（safeStorage）：返回值只报成败，值不进日志、不进连接记录。 */
const imPutSecret = async (storeKey: string, value: string): Promise<{ ok: boolean; error?: string }> => {
  const backend = providerKeyBackend();
  if (backend === null) return { ok: false, error: "安全存储不可用（headless 或 safeStorage 不可用），密钥拒存" };
  try {
    await backend.set(storeKey, value);
    return { ok: true };
  } catch {
    return { ok: false, error: "密钥保存失败：请检查安全存储与权限" };
  }
};

export function createTeamImIpcHandlers({
  explicitSessionsRoot, teamInsightsOf, run, hasWorkspace, getImHost,
}: TeamImIpcDeps) {
  return {
    // v59 团队名单：读团队事件日志 → 投影成名单。团队档取当前用户档（成员不得宽于团队）。
    teamRoster: async () => {
      const s = await getSettings();
      // 团队档＝用户当前档（`settings.mode`）；成员档不得超过它。
      const roster = await readTeamRoster(teamLogPath(app.getPath("userData")), s.mode);
      return {
        members: roster.members.map((m) => ({
          id: m.id, name: m.name, role: m.role, tier: m.tier, capabilities: m.capabilities,
          memoryScope: m.memoryScope,
          ...(m.model === undefined ? {} : { model: m.model }),
          ...(m.thinking === undefined ? {} : { thinking: m.thinking }),
        })),
        insights: await teamInsightsOf(roster, s),
        clamped: roster.clamped,
        rejected: roster.rejected,
        records: roster.records,
      };
    },
    // v59 写一条成员档案：新增 / 改档 / 移除 / 恢复都是同一条通道。移除＝写墓碑，不删历史；
    // restore 优先于 remove，世代只由主进程生成。读名单与追加必须共用成员记忆生命周期锁。
    teamMemberSave: async (raw: unknown) => {
      const input = (raw ?? {}) as { id?: unknown; name?: unknown; role?: unknown; tier?: unknown; memoryScope?: unknown; remove?: unknown; restore?: unknown };
      const id = String(input.id ?? "");
      const path = teamLogPath(app.getPath("userData"));
      let roster: Awaited<ReturnType<typeof readTeamRoster>>;
      try {
        roster = await saveTeamMemberLifecycle({
          path,
          memoryHome: globalMemoryDir(),
          teamTier: (await getSettings()).mode,
          member: {
            id,
            ...(input.restore === true ? { restore: true } : {}),
            ...(input.remove === true ? { remove: true } : {}),
            fields: {
              ...(input.name === undefined ? {} : { name: String(input.name) }),
              ...(input.role === undefined ? {} : { role: String(input.role) }),
              ...(input.tier === undefined ? {} : { tier: String(input.tier) }),
              ...(input.memoryScope === undefined ? {} : { memoryScope: String(input.memoryScope) }),
            },
          },
        });
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      const s = await getSettings();
      return {
        ok: true,
        roster: {
          members: roster.members.map((m) => ({
            id: m.id, name: m.name, role: m.role, tier: m.tier, capabilities: m.capabilities,
            memoryScope: m.memoryScope,
            ...(m.model === undefined ? {} : { model: m.model }),
            ...(m.thinking === undefined ? {} : { thinking: m.thinking }),
          })),
          insights: await teamInsightsOf(roster, s),
          clamped: roster.clamped,
          rejected: roster.rejected,
          records: roster.records,
        },
      };
    },
    // v62 给成员派活：开一条归属该成员的会话（`session_meta.member`），任务书成为第一句。
    // 成员必须真在团队日志里（不认的字 id 一律拒）；**不自动开跑**——按不按发送由人决定。
    teamMemberDispatch: async (memberId: unknown, task: unknown, workspace: unknown) => {
      const root = await explicitSessionsRoot(typeof workspace === "string" ? workspace : undefined);
      if (root === undefined) return { ok: false, error: "没有可用的会话根" };
      const id = typeof memberId === "string" ? memberId : "";
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return { ok: false, error: "成员 id 不合法" };
      const settings = await getSettings();
      const roster = await readTeamRoster(teamLogPath(app.getPath("userData")), settings.mode);
      if (!roster.members.some((m) => m.id === id)) return { ok: false, error: "成员不在名单里（先建档案再派活）" };
      return await dispatchToMember({ sessionsRoot: root, memberId: id, task: typeof task === "string" ? task : "" });
    },
    // v64 建团队会话：一条带 `group=1` 标记的会话（共享流＝它自己的事件流）。
    teamGroupCreate: async (name: unknown, workspace: unknown) => {
      const root = await explicitSessionsRoot(typeof workspace === "string" ? workspace : undefined);
      if (root === undefined) return { ok: false, error: "没有可用的会话根" };
      return await createTeamGroup({ sessionsRoot: root, ...(typeof name === "string" && name.trim() !== "" ? { name } : {}) });
    },
    // v65 群的一轮：轮次落群会话补丁，下一位按名单轮转（成员从团队日志读，空名单拒）。
    teamGroupNext: async (sessionId: unknown, workspace: unknown, start: unknown) => {
      const root = await explicitSessionsRoot(typeof workspace === "string" ? workspace : undefined);
      if (root === undefined) return { ok: false, error: "没有可用的会话根" };
      const id = typeof sessionId === "string" ? sessionId : "";
      if (id === "") return { ok: false, error: "没有指定群会话" };
      const settings = await getSettings();
      const roster = await readTeamRoster(teamLogPath(app.getPath("userData")), settings.mode);
      const advanced = await advanceGroupRound({
        sessionsRoot: root, sessionId: id, memberIds: roster.members.map((m) => m.id),
        members: roster.members.map((m) => ({ id: m.id, name: m.name, chair: /主持/.test(m.role) })),
      });
      if (advanced.ok !== true || start !== true || advanced.speaker === undefined) return advanced;
      // 轮到谁，就把群里最后一句交给谁开跑（任务书＝群里最后一条 user_message；没有就不派）。
      const events = await readSessionEvents(root, id).catch(() => []);
      const task = groupTaskOf(events);
      if (task === null) return { ...advanced, error: "群里还没有一句话，没得派" };
      // v76：一轮里被 @ 到的人按**波次**顺序跑，每人开跑前重读共享流（后面的人看得见前面刚说的）。
      const groupWorkspace = workspaceOfSessionsRoot(root);
      if (groupWorkspace === null) return { ...advanced, error: "群会话根缺少工作区" };
      const wave = await runTeamGroupWave(
        {
          sessionsRoot: root,
          sessionId: id,
          workspace: groupWorkspace,
          members: roster.members,
          maxMode: settings.mode,
          speakers: advanced.speakers ?? [advanced.speaker],
          task,
        },
        {
          ...defaultStartDeps(run),
          grants: projectSecretGrants(await readTeamRecords(teamLogPath(app.getPath("userData")))),
          sessionsRootFor: explicitSessionsRoot,
          hasWorkspace,
        },
      );
      if (wave.failed !== undefined) return { ...advanced, error: wave.failed.error, wave: wave.ran };
      return { ...advanced, sessionId: wave.ran[0]?.sessionId, wave: wave.ran };
    },
    // v71 记忆面板：三层目录数一遍（只读、不建目录），交给核心纯投影折成行。
    teamMemoryPanel: async (workspace: unknown) => {
      try {
        const settings = await getSettings();
        const roster = await readTeamRoster(teamLogPath(app.getPath("userData")), settings.mode);
        const ws = typeof workspace === "string" && workspace !== "" ? workspace : (getLastWorkspace() ?? process.cwd());
        const home = globalMemoryDir();
        const view = await memoryPanelFor({
          projectDir: projectMemoryDir(ws),
          teamDir: home,
          memoryHome: home,
          members: roster.members.map(({ id, memoryGeneration }) => ({ id, ...(memoryGeneration ? { memoryGeneration } : {}) })),
        });
        return { ok: true, rows: view.rows, total: view.total, missingScopes: view.missingScopes };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    // v70 群聊共享流：读群会话自己的事件流（单一面），带轮与说话人，截断如实。
    teamGroupStream: async (sessionId: unknown, workspace: unknown, limit: unknown) => {
      const root = await explicitSessionsRoot(typeof workspace === "string" ? workspace : undefined);
      if (root === undefined) return { ok: false, error: "没有可用的会话根" };
      const id = typeof sessionId === "string" ? sessionId : "";
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return { ok: false, error: "会话 id 不合法" };
      try {
        const events = await readSessionEvents(root, id);
        const view = projectGroupStream(events, typeof limit === "number" && limit > 0 ? { limit } : {});
        return { ok: true, items: view.items, dropped: view.dropped, truncated: view.truncated };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    // v68 密钥申请：成员发起 pending（人审批走 teamSecretGrant，它会把申请置终态）。
    teamSecretRequest: async (rawMember: unknown, rawSecret: unknown) => {
      try {
        const memberId = String(rawMember ?? "");
        const secret = String(rawSecret ?? "");
        const settings = await getSettings();
        const roster = await readTeamRoster(teamLogPath(app.getPath("userData")), settings.mode);
        if (!roster.members.some((m) => m.id === memberId)) return { ok: false, error: "成员不在名单里" };
        await appendTeamPatch(teamLogPath(app.getPath("userData")), requestPatch(memberId, secret, "pending"));
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    // v67 成员密钥授权：读投影 / 写一条（默认拒、后写覆盖前写、历史只追加）。
    teamSecretGrants: async () => {
      try {
        const path = teamLogPath(app.getPath("userData"));
        const records = await readTeamRecords(path);
        const view = projectSecretGrants(records);
        return { ok: true, grants: view.grants, requests: view.requests, rejected: view.rejected };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    teamSecretGrant: async (rawMember: unknown, rawSecret: unknown, rawAllow: unknown) => {
      try {
        const memberId = String(rawMember ?? "");
        const secret = String(rawSecret ?? "");
        // 成员必须真在名单里（不给不存在的人授权；这条与派活同一口径）。
        const settings = await getSettings();
        const roster = await readTeamRoster(teamLogPath(app.getPath("userData")), settings.mode);
        if (!roster.members.some((m) => m.id === memberId)) return { ok: false, error: "成员不在名单里" };
        const path = teamLogPath(app.getPath("userData"));
        await appendTeamPatch(path, grantPatch(memberId, secret, rawAllow === true));
        // 审批顺带把申请置终态（有申请才写；没有就只是直接授权）。
        const records = await readTeamRecords(path);
        const pending = projectSecretGrants(records).requests.some((r) => r.memberId === memberId && r.secret === secret);
        if (pending) {
          await appendTeamPatch(path, requestPatch(memberId, secret, rawAllow === true ? "approved" : "denied"));
        }
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    // v60 一轮的发言秩序（发言权的第一个调用方）：名单从团队事件日志读，秩序由核心纯函数算。
    teamRoundPlan: async (raw: unknown) => {
      const input = (raw ?? {}) as {
        mode?: unknown; mentioned?: unknown; silent?: unknown; idleRounds?: unknown; idleLimit?: unknown;
      };
      const mode = input.mode === "chairFirst" ? "chairFirst" : "turnOrder";
      const asIds = (value: unknown): string[] =>
        Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
      try {
        const s = await getSettings();
        const roster = await readTeamRoster(teamLogPath(app.getPath("userData")), s.mode);
        // 「主持」＝角色里写明主持的成员（角色是自由文本，字符串判定放在这里而不是核心）。
        const members = roster.members.map((m) => ({ id: m.id, chair: /主持/.test(m.role) }));
        const plan = planRound({
          members,
          mode,
          mentioned: asIds(input.mentioned),
          silent: asIds(input.silent),
          ...(typeof input.idleRounds === "number" ? { idleRounds: input.idleRounds } : {}),
          ...(typeof input.idleLimit === "number" ? { idleLimit: input.idleLimit } : {}),
        });
        return {
          ok: true,
          plan: {
            ...plan,
            roster: roster.members.map((m) => ({ id: m.id, name: m.name, tier: m.tier })),
          },
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    imAdd: async (input: unknown) => {
      const imHost = getImHost();
      if (imHost === null) return { ok: false, error: "IM 宿主未就绪" };
      const raw = (input ?? {}) as { platform?: unknown; fields?: unknown; sessionId?: unknown; workspace?: unknown };
      if (typeof raw.workspace === "string" && raw.workspace !== "" && !hasWorkspace(raw.workspace)) {
        return { ok: false, error: "工作区未注册" };
      }
      const fields = typeof raw.fields === "object" && raw.fields !== null ? (raw.fields as Record<string, string>) : {};
      const result = await imHost.add({
        platform: String(raw.platform ?? ""),
        fields,
        ...(typeof raw.sessionId === "string" && raw.sessionId !== "" ? { sessionId: raw.sessionId } : {}),
        ...(typeof raw.workspace === "string" && raw.workspace !== "" ? { workspace: raw.workspace } : {}),
        putSecret: imPutSecret,
      });
      return result;
    },
    imUpdate: async (input: unknown) => {
      const imHost = getImHost();
      if (imHost === null) return { ok: false, error: "IM 宿主未就绪" };
      const raw = (input ?? {}) as { id?: unknown; sessionId?: unknown; enabled?: unknown; fields?: unknown };
      return await imHost.update({
        id: String(raw.id ?? ""),
        ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
        ...(raw.enabled !== undefined ? { enabled: raw.enabled === true } : {}),
        ...(typeof raw.fields === "object" && raw.fields !== null ? { fields: raw.fields as Record<string, string> } : {}),
        putSecret: imPutSecret,
      });
    },
    imRemove: async (id: unknown) => {
      const imHost = getImHost();
      if (imHost === null) return { ok: false, error: "IM 宿主未就绪" };
      const result = await imHost.remove(String(id ?? ""));
      // 密钥条目随连接删除（键名从移除前的记录里拿）。
      if (result.ok === true && result.secretKeys !== undefined) {
        const backend = providerKeyBackend();
        for (const storeKey of Object.values(result.secretKeys)) await backend?.delete(storeKey).catch(() => undefined);
      }
      return { ok: result.ok, ...(result.error === undefined ? {} : { error: result.error }) };
    },
    imPair: async (id: unknown, senderId: unknown, allow: unknown) => {
      const imHost = getImHost();
      if (imHost === null) return { ok: false, error: "IM 宿主未就绪" };
      return await imHost.pair(String(id ?? ""), String(senderId ?? ""), allow === true);
    },
    imUnpair: async (id: unknown, senderId: unknown) => {
      const imHost = getImHost();
      if (imHost === null) return { ok: false, error: "IM 宿主未就绪" };
      return await imHost.unpair(String(id ?? ""), String(senderId ?? ""));
    },
    imRetry: async (id: unknown) => {
      const imHost = getImHost();
      if (imHost === null) return { ok: false, error: "IM 宿主未就绪" };
      await imHost.retry(String(id ?? ""));
      return { ok: true };
    },
    // v81 扫码登录：出码与查状态（确认后宿主建连；密钥走 imPutSecret 落 safeStorage）。
    imLoginStart: async (platform: unknown) => {
      const imHost = getImHost();
      if (imHost === null) return { ok: false, error: "IM 宿主未就绪" };
      return await imHost.loginStart(String(platform ?? ""));
    },
    imLoginWait: async (input: unknown) => {
      const imHost = getImHost();
      if (imHost === null) return { ok: false, error: "IM 宿主未就绪" };
      const raw = (input ?? {}) as { platform?: unknown; loginId?: unknown };
      return await imHost.loginWait({
        platform: String(raw.platform ?? ""),
        loginId: String(raw.loginId ?? ""),
        putSecret: imPutSecret,
      });
    },
  };
}
