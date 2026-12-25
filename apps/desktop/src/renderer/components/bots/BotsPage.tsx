// 首屏保留身份和对话入口，展开详情后再管理权限、预算与暂停状态。
import { useCallback, useEffect, useState } from "react";
import { Bot as BotIcon, ChevronDown, Clock3, MessageSquare, Plus, Users } from "lucide-react";
import type { BotDefinition, TeamDefinition } from "../../../../../../src/main/ipc-protocol";
import { errorText } from "../../../../../../src/error-text";
import { PageFrame } from "../PageFrame";
import { BotCreateForm } from "./BotCreateForm";
import { botToolLabel } from "./bot-tool-labels";
import "./bots-page.css";

interface BotTeamList {
  bots: BotDefinition[];
  teams: TeamDefinition[];
}

function budgetLabel(usd: number): string {
  if (!Number.isFinite(usd)) return "—";
  return usd === 0 ? "不限" : `$${usd % 1 === 0 ? String(usd) : usd.toFixed(2)}`;
}

function AgentRow(props: {
  entry: BotDefinition | TeamDefinition;
  description: string;
  busy: boolean;
  onToggle: () => void;
  onChat?: (() => void) | undefined;
  children: React.ReactNode;
}): React.JSX.Element {
  const { entry, busy, onToggle, onChat } = props;
  const team = "leadBotId" in entry;
  return (
    <article className={team ? "bot-card team-card" : "bot-card"}
      data-bot-id={team ? undefined : entry.id} data-team-id={team ? entry.id : undefined}>
      <header className="bot-card-head">
        <span className="bot-card-avatar" aria-hidden="true">
          {team ? <Users size={18} /> : Array.from(entry.name.trim())[0]?.toUpperCase()}
        </span>
        <div className="bot-card-id">
          <div className="bot-card-title">
            <span className="bot-card-name" title={entry.name}>{entry.name}</span>
            {entry.handle && <span className="bot-card-handle" title={`@${entry.handle}`}>@{entry.handle}</span>}
          </div>
          {props.description && <p className="bot-card-role" title={props.description}>{props.description}</p>}
        </div>
        {entry.paused && <span className="bot-card-state">已暂停</span>}
        {onChat && (
          <button type="button" className="btn secondary bot-use" onClick={onChat}
            aria-label={team ? `发起 ${entry.name} 群聊` : `在对话中使用 ${entry.name}`}>
            <MessageSquare size={14} aria-hidden="true" />{team ? "开群聊" : "对话"}
          </button>
        )}
      </header>
      <details className="bot-details">
        <summary aria-label={`${entry.name} 的详情`} title="详情">
          <ChevronDown size={17} aria-hidden="true" />
        </summary>
        <div className="bot-details-body">
          {props.children}
          <button type="button" className="mini-btn bot-toggle" disabled={busy} onClick={onToggle}
            aria-label={entry.paused ? `恢复 ${entry.name}` : `暂停 ${entry.name}`}>
            {entry.paused ? "恢复" : "暂停"}{team ? "团队" : "智能体"}
          </button>
        </div>
      </details>
    </article>
  );
}

function BotCard(props: {
  bot: BotDefinition;
  busy: boolean;
  onToggle: () => void;
  onRevokeProject: (project: string) => void;
  onRevokeTool: (tool: string) => void;
  onUse?: (handle: string) => void;
}): React.JSX.Element {
  const bot = props.bot;
  return (
    <AgentRow entry={bot} description={bot.role} busy={props.busy} onToggle={props.onToggle}
      onChat={props.onUse && (() => { props.onUse?.(bot.handle); })}>
      <dl className="bot-card-facts">
        <div><dt>模型</dt><dd>{bot.model ?? "跟随会话"}</dd></div>
        <div><dt>记忆</dt><dd>单独保存</dd></div>
        <div><dt>预算</dt><dd>{budgetLabel(bot.budgetUsd)}</dd></div>
      </dl>
      <div className="bot-card-scope">
        <div className="bot-scope-head">项目范围</div>
        {bot.allowedProjects.length === 0 ? (
          <span className="bot-scope-none">未授予项目</span>
        ) : (
          <div className="bot-scopes" aria-label={`${bot.name} 项目范围`}>
            {bot.allowedProjects.map((project) => (
              <button
                type="button"
                className="bot-scope"
                key={`p:${project}`}
                title={`撤销项目访问：${project === "*" ? "所有项目" : project}`}
                aria-label={`撤销项目访问：${project === "*" ? "所有项目" : project}`}
                disabled={props.busy}
                onClick={() => { props.onRevokeProject(project); }}
              >
                <span>项目：{project === "*" ? "所有项目" : project}</span>
                <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="bot-card-scope">
        <div className="bot-scope-head">工具范围</div>
        {bot.allowedTools.length === 0 ? (
          <span className="bot-scope-none">未授予工具</span>
        ) : (
          <div className="bot-scopes" aria-label={`${bot.name} 工具范围`}>
            {bot.allowedTools.map((tool) => (
              <button
                type="button"
                className="bot-scope"
                key={`t:${tool}`}
                title={`撤销工具权限：${botToolLabel(tool)}`}
                aria-label={`撤销工具权限：${botToolLabel(tool)}`}
                disabled={props.busy}
                onClick={() => { props.onRevokeTool(tool); }}
              >
                <span>工具：{botToolLabel(tool)}</span>
                <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </AgentRow>
  );
}

function TeamCard(props: {
  team: TeamDefinition;
  bots: readonly BotDefinition[];
  busy: boolean;
  onToggle: () => void;
  onStartChat?: () => void;
}): React.JSX.Element {
  const team = props.team;
  const lead = props.bots.find((b) => b.id === team.leadBotId);
  const members = team.memberBotIds.map(id => props.bots.find(b => b.id === id)?.name ?? id);
  return (
    <AgentRow entry={team} description={`负责人 · ${lead?.name ?? team.leadBotId}`}
      busy={props.busy} onToggle={props.onToggle} onChat={props.onStartChat}>
      <dl className="bot-card-facts">
        <div><dt>成员</dt><dd>{members.length}</dd></div>
        <div><dt>预算</dt><dd>{budgetLabel(team.budgetUsd)}</dd></div>
      </dl>
      {members.length > 0 && (
        <div className="bot-card-scope">
          <span className="bot-scope-head">成员名单</span>
          <span>{members.join("、")}</span>
        </div>
      )}
    </AgentRow>
  );
}

export function BotsPage(props: {
  onUseBot?: (handle: string) => void;
  onOpenSchedules?: () => void;
}): React.JSX.Element {
  const [data, setData] = useState<BotTeamList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState<"bot" | "team" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    const api = typeof window === "undefined" ? undefined : window.agent;
    if (api === undefined || typeof api.listBotsTeams !== "function") {
      setData({ bots: [], teams: [] });
      return;
    }
    setError(null);
    void api.listBotsTeams().then((res) => {
      if (res !== null && typeof res === "object" && Array.isArray(res.bots) && Array.isArray(res.teams)) {
        setData({ bots: res.bots, teams: res.teams });
      }
    }).catch((err: unknown) => { setError(errorText(err)); });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const replaceBot = (bot: BotDefinition): void => {
    setData((d) => (d === null ? d : { ...d, bots: d.bots.map((b) => (b.id === bot.id ? bot : b)) }));
  };
  const replaceTeam = (team: TeamDefinition): void => {
    setData((d) => (d === null ? d : { ...d, teams: d.teams.map((t) => (t.id === team.id ? team : t)) }));
  };
  const run = (key: string, task: () => Promise<void>): void => {
    setBusy(key);
    setError(null);
    void task().catch((err: unknown) => { setError(errorText(err)); }).finally(() => { setBusy(null); });
  };

  const loading = data === null && error === null;
  const empty = data !== null && data.bots.length === 0 && data.teams.length === 0;

  const createBot = (
    <button type="button" className="btn primary bot-new" onClick={() => { setCreating("bot"); }}>
      <Plus size={16} aria-hidden="true" />创建智能体
    </button>
  );

  return (
    <div className="bots-page">
      <PageFrame
        title="我的智能体"
        onRefresh={load}
        actions={(
          <>
            {props.onOpenSchedules && (
              <button type="button" className="iconbtn" title="查看定时任务" aria-label="查看定时任务" onClick={props.onOpenSchedules}>
                <Clock3 size={16} aria-hidden="true" />
              </button>
            )}
            {data !== null && data.bots.length > 0 && (
              <button type="button" className="btn secondary team-new" onClick={() => { setCreating("team"); }}>
                <Users size={15} aria-hidden="true" />创建团队
              </button>
            )}
            {data !== null && !empty && createBot}
          </>
        )}
      >
        {error !== null && (
          <div className="bots-error" role="alert">
            <span>{error}</span>
            <button type="button" className="mini-btn" onClick={load}>重试</button>
          </div>
        )}

        {loading && (
          <div className="bots-skeleton" aria-busy="true" aria-label="正在加载智能体">
            <div className="bots-skeleton-card" />
            <div className="bots-skeleton-card" />
          </div>
        )}


        {empty && (
          <div className="bots-empty">
            <span className="bots-empty-mark" aria-hidden="true"><BotIcon size={34} strokeWidth={1.6} /></span>
            <h2>创建你的第一个智能体</h2>
            <p>为它设定角色和工具，在对话中输入 @ 就能指派任务。</p>
            {createBot}
          </div>
        )}

        {data !== null && data.bots.length > 0 && (
          <section className="bots-section" aria-label="智能体列表">
            <div className="bots-grid">
              {data.bots.map((bot) => {
                const key = `bot:${bot.id}`;
                return (
                  <BotCard
                    key={key}
                    bot={bot}
                    busy={busy !== null}
                    onToggle={() => {
                      run(key, async () => { replaceBot(await window.agent.setBotPaused(bot.id, !bot.paused)); });
                    }}
                    onRevokeProject={(project) => {
                      run(`${key}:project:${project}`, async () => {
                        replaceBot(await window.agent.revokeBotProject(bot.id, project));
                      });
                    }}
                    onRevokeTool={(tool) => {
                      run(`${key}:tool:${tool}`, async () => {
                        replaceBot(await window.agent.revokeBotTool(bot.id, tool));
                      });
                    }}
                    {...(props.onUseBot !== undefined ? { onUse: props.onUseBot } : {})}
                  />
                );
              })}
            </div>
          </section>
        )}

        {data !== null && data.teams.length > 0 && (
          <section className="bots-section" aria-label="团队列表">
            <h2>团队</h2>
            <div className="bots-grid">
              {data.teams.map((team) => {
                const key = `team:${team.id}`;
                return (
                  <TeamCard
                    key={key}
                    team={team}
                    bots={data.bots}
                    busy={busy !== null}
                    onToggle={() => {
                      run(key, async () => { replaceTeam(await window.agent.setTeamPaused(team.id, !team.paused)); });
                    }}
                    {...(props.onUseBot !== undefined && team.handle
                      ? { onStartChat: () => { props.onUseBot?.(team.handle ?? team.id); } }
                      : {})}
                  />
                );
              })}
            </div>
          </section>
        )}
      </PageFrame>
      {creating !== null && data !== null && (
        <BotCreateForm
          kind={creating}
          bots={data.bots}
          onClose={() => { setCreating(null); }}
          onCreated={() => { setCreating(null); load(); }}
        />
      )}
    </div>
  );
}
