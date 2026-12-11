// 团队成员面板（ADR 0015 §四 第一件最小件的**界面**；设计规格 §5 的「成员区」第一刀）。
// 2026-12-02 迁到 ui/ 页面骨架：旧的分区/行适配层 → Section + Card，控件行换成 Row / InputRow / SelectRow。
//
// 面子的三条纪律：
//  ① 名单**不是**本地状态的真源：每次都问主进程现算的投影（`teamRoster`），写完之后也用回包重画；
//  ② 写入口只有一条（`teamMemberSave`）：新增、改档、移除都走它；移除是**墓碑**，历史不删；
//  ③ 拒绝要看得见：被拒的补丁与被裁剪的档位都在页面上点名，不糊成一句「保存失败」。
import { Fragment, useCallback, useEffect, useState } from "react";
import { UsersRound } from "lucide-react";
import type { TeamMemberInput, TeamRosterPayload, TeamRoundPlanPayload } from "../../../../../../src/main/ipc-protocol";
import { Button, Card, EmptyState, ErrorBanner, InputRow, Row, Section, SelectRow, Value } from "../ui";
import { STR } from "../../strings";
import { MODE_LABEL } from "../../permission-labels";
import { TEAM } from "./strings-team";
/** 记忆作用域的三个线值（v61 的线格式）。渲染层不 import 核心模块——那会把 node 依赖拉进
 *  浏览器包（实测：构建会因 vscode-languageserver-protocol 的 `./node` 导出直接失败）。
 *  形状由 `TeamRosterPayload.members[].memoryScope` 的类型钉住。 */
const MEMORY_SCOPES = ["team", "member", "project"] as const;
const MEMORY_LABEL: Record<(typeof MEMORY_SCOPES)[number], string> = {
  team: STR.team.memoryScopeTeam,
  member: STR.team.memoryScopeMember,
  project: STR.team.memoryScopeProject,
};
/** 权限档只列**可选**的四档（guided 已并入 auto，2026-11-03 裁决）。
 *  2026-11-16（R3 修）：此前直接渲染 AGENT_PERMISSION_MODES 的裸枚举值——用户看到的是
 *  `read-only / guided / auto / full-access`，同一件事在权限页却是中文。 */
// 2026-11-16（合流）：档位名单一事实源是 permission-labels 的 MODE_LABEL（qoder 线把 STR.permissions
// 的档位副本收编走了）；团队面不再读 strings 旧副本，改读同一份词表，菜单/确认框/设置面/团队面四处同读。
const TIER_OPTIONS = [
  { id: "read-only", label: MODE_LABEL["read-only"].label },
  { id: "default", label: MODE_LABEL.default.label },
  { id: "auto", label: MODE_LABEL.auto.label },
  { id: "full-access", label: MODE_LABEL["full-access"].label },
] as const;
/** 选择器只吃 { value, label } 这一种形状（SelectRow 的契约）；显式写成 string 档，
 *  免得 SelectRow 的泛型在「值的联合」与「state 的 string」之间二选一。 */
const TIER_SELECT: readonly { value: string; label: string }[] =
  TIER_OPTIONS.map((option) => ({ value: option.id, label: option.label }));
const MEMORY_SELECT: readonly { value: string; label: string }[] =
  MEMORY_SCOPES.map((scope) => ({ value: scope, label: MEMORY_LABEL[scope] }));
const ROUND_SELECT: readonly { value: string; label: string }[] = [
  { value: "chairFirst", label: STR.team.roundChairFirst },
  { value: "turnOrder", label: STR.team.roundTurnOrder },
];
const tierLabel = (id: string): string =>
  TIER_OPTIONS.find((o) => o.id === id)?.label ?? (id === "guided" ? MODE_LABEL.guided.label : id);

/** 新成员的 id：`m` + 36 进制时间戳。不拿名字当 id——名字可改，id 不能。 */
function newMemberId(): string {
  return `m${Date.now().toString(36)}`;
}

/** `initialRoster` / `initialPlan` 只给判卷用（SSR 不跑 effect，注入读数就能判渲染面）。 */
export function TeamSection(
  props: { initialRoster?: TeamRosterPayload; initialPlan?: TeamRoundPlanPayload; initialSegment?: number } = {},
): React.JSX.Element {
  const [roster, setRoster] = useState<TeamRosterPayload | null>(props.initialRoster ?? null);
  const [issue, setIssue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [tier, setTier] = useState<string>("read-only");
  const [plan, setPlan] = useState<TeamRoundPlanPayload | null>(props.initialPlan ?? null);
  const [segment, setSegment] = useState<number | null>(props.initialSegment ?? null);
  // 密钥授权（v67）：成员 × 密钥 的允许/拒绝；默认拒，列表只读投影来自团队日志。
  const [grants, setGrants] = useState<{ memberId: string; secret: string; allow: boolean }[]>([]);
  const [requests, setRequests] = useState<{ memberId: string; secret: string; state: string }[]>([]);
  const [secretMember, setSecretMember] = useState("");
  const [secretName, setSecretName] = useState("");
  const [roundMode, setRoundMode] = useState<"chairFirst" | "turnOrder">("chairFirst");

  const load = useCallback(async (): Promise<void> => {
    try {
      setRoster(await window.agent.teamRoster());
      setIssue(null);
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const loadGrants = useCallback(async (): Promise<void> => {
    try {
      const result = await window.agent.teamSecretGrants();
      if (result.ok === true && result.grants !== undefined) setGrants(result.grants);
      if (result.ok === true && result.requests !== undefined) setRequests(result.requests);
    } catch { /* 读不到就不显示，不打扰 */ }
  }, []);
  useEffect(() => { void loadGrants(); }, [loadGrants]);

  const askSecret = async (): Promise<void> => {
    const member = secretMember === "" ? (roster?.members[0]?.id ?? "") : secretMember;
    const secret = secretName.trim();
    if (member === "" || secret === "") { setIssue(STR.team.secretNeed); return; }
    try {
      const result = await window.agent.teamSecretRequest(member, secret);
      if (result.ok !== true) { setIssue(result.error ?? STR.team.writeFailed); return; }
      setSecretName("");
      setIssue(null);
      await loadGrants();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    }
  };

  const grant = async (allow: boolean): Promise<void> => {
    const member = secretMember === "" ? (roster?.members[0]?.id ?? "") : secretMember;
    const secret = secretName.trim();
    if (member === "" || secret === "") { setIssue(STR.team.secretNeed); return; }
    try {
      const result = await window.agent.teamSecretGrant(member, secret, allow);
      if (result.ok !== true) { setIssue(result.error ?? STR.team.writeFailed); return; }
      setSecretName("");
      setIssue(null);
      await loadGrants();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    }
  };

  const write = async (input: TeamMemberInput): Promise<void> => {
    setBusy(true);
    try {
      const result = await window.agent.teamMemberSave(input);
      if (result.ok !== true) { setIssue(result.error ?? STR.team.writeFailed); return; }
      if (result.roster !== undefined) setRoster(result.roster);
      setIssue(null);
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const add = async (): Promise<void> => {
    const trimmedName = name.trim();
    if (trimmedName === "") { setIssue(STR.team.nameRequired); return; }
    await write({ id: newMemberId(), name: trimmedName, role: role.trim() === "" ? STR.team.roleDefault : role.trim(), tier });
    setName("");
    setRole("");
    setTier("read-only");
  };

  const members = roster?.members ?? [];

  /** 发言权的调用点：把「谁这一轮说」交给主进程算（名单与秩序都不在渲染层实现）。 */
  const planRound = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await window.agent.teamRoundPlan({ mode: roundMode });
      if (result.ok !== true) { setIssue(result.error ?? STR.team.writeFailed); return; }
      if (result.plan !== undefined) setPlan(result.plan);
      setIssue(null);
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  /** 段的写入点：给当前会话开新段（序数由日志算，渲染层不猜）。 */
  const openSegment = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await window.agent.sessionSegmentOpen();
      if (result.ok !== true) { setIssue(result.error ?? STR.team.writeFailed); return; }
      if (typeof result.segment === "number") setSegment(result.segment);
      setIssue(null);
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const nameOf = (id: string): string => plan?.roster.find((r) => r.id === id)?.name ?? id;

  const memberSelect = [
    { value: "", label: STR.team.secretMemberDefault },
    ...members.map((m) => ({ value: m.id, label: m.name })),
  ];

  return (
    <>
      {/* 一个错误条管全页：一句人话 + 原始错误进「技术详情」（不再拼「状态：<原始错误>」）。 */}
      {issue !== null && (
        <ErrorBanner summary={TEAM.issueSummary} detail={issue} onRetry={() => { void load(); }} />
      )}

      {/* 2026-11-17（批6·审计第 7 条）：团队页原先 17 行挤在一张卡 → 新增 / 名单 / 本轮协作 / 密钥授权 四段。
          行与数据全部不动，只拆容器；段名避行标签（成员与名单 ⊅ 成员名单）。 */}
      <Section title={STR.team.add}>
        <Card>
          {/* 姓名与角色并排（2026-12-03 业主第 3 条）：两格都是短词，上下排会让这张卡变成一条竖井。
              占位符不再重复标签——输入框里写着和标题一样的字，读者要读两遍才知道该填什么。 */}
          <div className="team-add-pair">
            <InputRow label={STR.team.name} value={name} onChange={(next) => { setName(next); }} />
            <InputRow label={STR.team.role} value={role} onChange={(next) => { setRole(next); }} />
          </div>
          <SelectRow label={STR.team.tier} value={tier} options={TIER_SELECT} onChange={(next) => { setTier(next); }} />
          {/* 卡片底部右对齐主按钮（2026-12-03 第 1 条：每个卡片只有一个主按钮） */}
          <div className="team-add-foot">
            <Button tone="primary" disabled={busy} onClick={() => { void add(); }}>{STR.team.addAction}</Button>
          </div>
        </Card>
      </Section>

      <Section title={STR.team.rosterTitle}>
        <Card>
          {members.length === 0 ? (
            <EmptyState
              icon={<UsersRound size={18} aria-hidden="true" />}
              text={roster === null ? STR.team.loading : TEAM.empty}
            />
          ) : members.map((m) => (
            <Fragment key={m.id}>
              <Row
                label={m.name}
                desc={[m.role, m.model, m.thinking, m.id].filter((v): v is string => typeof v === "string" && v !== "").join(" · ")}
                control={(
                  <Button tone="danger" disabled={busy} onClick={() => { void write({ id: m.id, remove: true }); }}>
                    {STR.team.remove}
                  </Button>
                )}
              />
              <SelectRow
                label={STR.team.tier}
                value={m.tier}
                options={TIER_SELECT}
                disabled={busy}
                onChange={(next) => { void write({ id: m.id, tier: next }); }}
              />
              <SelectRow
                label={STR.team.memoryScope}
                value={m.memoryScope ?? "team"}
                options={MEMORY_SELECT}
                disabled={busy}
                onChange={(next) => { void write({ id: m.id, memoryScope: next }); }}
              />
            </Fragment>
          ))}

          {(roster?.clamped.length ?? 0) > 0 && (
            <Row
              label={STR.team.clamped}
              control={<Value>{roster!.clamped.map((c) => `${c.id} ${c.requested}→${c.applied}`).join("；")}</Value>}
            />
          )}

          {(roster?.rejected.length ?? 0) > 0 && (
            <Row
              label={STR.team.rejected}
              control={<Value>{roster!.rejected.map((r) => `#${String(r.at)} ${r.error}`).join("；")}</Value>}
            />
          )}
        </Card>
      </Section>

      <Section
        title={STR.team.coopTitle}
        action={<Button disabled={busy} onClick={() => { void planRound(); }}>{STR.team.roundAction}</Button>}
      >
        <Card>
          <SelectRow
            label={STR.team.roundMode}
            value={roundMode}
            options={ROUND_SELECT}
            onChange={(next) => { setRoundMode(next === "chairFirst" ? "chairFirst" : "turnOrder"); }}
          />

          {plan !== null && (
            <Row
              label={STR.team.roundPlan}
              control={<Value>
                {plan.paused
                  ? STR.team.roundPaused
                  : plan.batches.map((b) => `${String(b.order)}. ${b.speakers.map(nameOf).join("、")}`).join("　")}
              </Value>}
            />
          )}

          <Row
            label={STR.team.segmentTitle}
            control={
              <>
                <Value>{segment === null ? "—" : String(segment)}</Value>
                <Button disabled={busy} onClick={() => { void openSegment(); }}>{STR.team.segmentAction}</Button>
              </>
            }
          />

          {roster?.insights !== undefined && (
            <Row
              label={STR.team.permissions}
              control={<Value>
                {`团队档 ${tierLabel(roster.insights.permissions.teamTier)}`}
                {roster.insights.permissions.clamped.length > 0
                  ? ` · 裁剪 ${roster.insights.permissions.clamped.map((c) => `${nameOf(c.id)} ${tierLabel(c.requested)}→${tierLabel(c.applied)}`).join("；")}`
                  : ` · 无裁剪`}
              </Value>}
            />
          )}

          {roster?.insights !== undefined && (
            <Row
              label={STR.team.memory}
              control={<Value>
                {roster.insights.memory.scopes
                  .map((s) => `${MEMORY_LABEL[s.scope as (typeof MEMORY_SCOPES)[number]] ?? s.scope} ${String(s.members.length)}`)
                  .join(" · ")}
              </Value>}
            />
          )}

          {roster?.insights !== undefined && (
            <Row
              label={STR.team.usage}
              control={<Value>
                {roster.insights.usage.totalEvents === 0
                  ? STR.team.usageEmpty
                  : roster.insights.usage.byOwner
                    .map((u) => `${u.owner} ${String(u.inputTokens)}/${String(u.outputTokens)}`)
                    .join("　")}
              </Value>}
            />
          )}
        </Card>
      </Section>

      <Section title={STR.team.secretSectionTitle}>
        <Card>
          <SelectRow
            label={STR.team.secretMember}
            value={secretMember}
            options={memberSelect}
            onChange={(next) => { setSecretMember(next); }}
          />
          <InputRow
            label={TEAM.secretName}
            placeholder="例如供应商_API_KEY"
            value={secretName}
            onChange={(next) => { setSecretName(next); }}
          />
          <Row
            label={STR.team.secretTitle}
            control={
              <>
                <Button tone="primary" disabled={busy} onClick={() => { void grant(true); }}>{STR.team.secretAllow}</Button>
                <Button disabled={busy} onClick={() => { void grant(false); }}>{STR.team.secretDeny}</Button>
                <Button disabled={busy} onClick={() => { void askSecret(); }}>{STR.team.secretAsk}</Button>
              </>
            }
          />

          {requests.length > 0 && (
            <Row
              label={STR.team.secretRequests}
              control={<Value>{requests.map((r) => `${r.memberId} ${r.secret} ${r.state}`).join("；")}</Value>}
            />
          )}

          {grants.length > 0 && (
            <Row
              label={STR.team.secretGrants}
              control={<Value>
                {grants.map((g) => `${g.memberId} ${g.secret} ${g.allow ? STR.team.secretAllow : STR.team.secretDeny}`).join("；")}
              </Value>}
            />
          )}

          <Row
            label={STR.team.records}
            desc={STR.team.recordsDesc}
            control={<Value>{roster === null ? "—" : String(roster.records)}</Value>}
          />
        </Card>
      </Section>
    </>
  );
}

export { newMemberId };
