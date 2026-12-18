// Bot 独立页面（2026-12-18）：Bot/Team 原先挤在侧栏顶部（BotTeamSection），占掉三分之一
// 的会话列表高度、也和「会话上下文」抢注意力。现在是一张整页管理面：
//   · 每个 Bot 一张卡：句柄、角色、模型、记忆命名空间、预算、项目/工具权限（可逐项撤销）、暂停/恢复；
//   · Team 一张卡：lead、成员、预算、暂停/恢复；
//   · 每张 Bot 卡带「在对话中使用」——回到首页并把 @句柄 填进输入框（不自动发送）。
// 数据面仍是 listBotsTeams / setBotPaused / setTeamPaused / revokeBotProject / revokeBotTool 五个旧通道，
// 不新增 IPC。空态/错误态与斜杠命令同一条纪律：说清是什么、下一步能做什么。
import { useCallback, useEffect, useState } from "react";
import { Bot as BotIcon, MessageSquare, RefreshCw, Users } from "lucide-react";
import type { BotDefinition, TeamDefinition } from "../../../../../../src/main/ipc-protocol";
import "./bots-page.css";

interface BotTeamList {
  bots: BotDefinition[];
  teams: TeamDefinition[];
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function budgetLabel(usd: number): string {
  if (!Number.isFinite(usd)) return "—";
  return usd === 0 ? "不限" : `$${usd % 1 === 0 ? String(usd) : usd.toFixed(2)}`;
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
  const initial = (bot.name.trim().slice(0, 1) || bot.handle.slice(0, 1) || "B").toUpperCase();
  return (
    <article className="bot-card" data-bot-id={bot.id} data-paused={bot.paused}>
      <header className="bot-card-head">
        <span className="bot-card-avatar" aria-hidden="true">{initial}</span>
        <span className="bot-card-id">
          <span className="bot-card-name">{bot.name}</span>
          <span className="bot-card-handle">@{bot.handle}</span>
        </span>
        <span className="bot-card-state" data-paused={bot.paused}>
          {bot.paused ? "已暂停" : "可指派"}
        </span>
      </header>
      {bot.role !== "" && <p className="bot-card-role">{bot.role}</p>}
      <dl className="bot-card-facts">
        <div>
          <dt>模型</dt>
          <dd title={bot.model ?? undefined}>{bot.model ?? "跟随会话"}</dd>
        </div>
        <div>
          <dt>记忆</dt>
          <dd title={bot.memoryNamespace}>{bot.memoryNamespace}</dd>
        </div>
        <div>
          <dt>预算</dt>
          <dd>{budgetLabel(bot.budgetUsd)}</dd>
        </div>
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
                title={`撤销项目访问：${project}`}
                disabled={props.busy}
                onClick={() => { props.onRevokeProject(project); }}
              >
                <span>项目：{project}</span>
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
                title={`撤销工具权限：${tool}`}
                disabled={props.busy}
                onClick={() => { props.onRevokeTool(tool); }}
              >
                <span>工具：{tool}</span>
                <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <footer className="bot-card-actions">
        {props.onUse !== undefined && (
          <button type="button" className="bot-use" onClick={() => { props.onUse?.(bot.handle); }}>
            <MessageSquare size={13} aria-hidden="true" />
            在对话中使用
          </button>
        )}
        <button
          type="button"
          className="bot-toggle"
          disabled={props.busy}
          aria-label={bot.paused ? `恢复 ${bot.name}` : `暂停 ${bot.name}`}
          onClick={props.onToggle}
        >
          {bot.paused ? "恢复" : "暂停"}
        </button>
      </footer>
    </article>
  );
}

function TeamCard(props: {
  team: TeamDefinition;
  bots: readonly BotDefinition[];
  busy: boolean;
  onToggle: () => void;
}): React.JSX.Element {
  const team = props.team;
  const lead = props.bots.find((b) => b.id === team.leadBotId);
  const members = team.memberBotIds.length;
  return (
    <article className="bot-card team-card" data-team-id={team.id} data-paused={team.paused}>
      <header className="bot-card-head">
        <span className="bot-card-avatar team" aria-hidden="true"><Users size={16} /></span>
        <span className="bot-card-id">
          <span className="bot-card-name">{team.name}</span>
          <span className="bot-card-handle">{team.handle ? `@${team.handle}` : "Team"}</span>
        </span>
        <span className="bot-card-state" data-paused={team.paused}>
          {team.paused ? "已暂停" : "可指派"}
        </span>
      </header>
      <dl className="bot-card-facts">
        <div>
          <dt>Lead</dt>
          <dd title={lead?.name ?? team.leadBotId}>{lead?.name ?? team.leadBotId}</dd>
        </div>
        <div>
          <dt>成员</dt>
          <dd>{String(members)}</dd>
        </div>
        <div>
          <dt>预算</dt>
          <dd>{budgetLabel(team.budgetUsd)}</dd>
        </div>
      </dl>
      {team.memberBotIds.length > 0 && (
        <div className="bot-card-scope">
          <div className="bot-scope-head">成员</div>
          <div className="bot-scopes" aria-label={`${team.name} 成员`}>
            {team.memberBotIds.map((id) => (
              <span className="bot-scope bot-scope-static" key={id}>
                <span>{props.bots.find((b) => b.id === id)?.name ?? id}</span>
              </span>
            ))}
          </div>
        </div>
      )}
      <footer className="bot-card-actions">
        <button
          type="button"
          className="bot-toggle"
          disabled={props.busy}
          aria-label={team.paused ? `恢复 ${team.name}` : `暂停 ${team.name}`}
          onClick={props.onToggle}
        >
          {team.paused ? "恢复" : "暂停"}
        </button>
      </footer>
    </article>
  );
}

export function BotsPage(props: { onUseBot?: (handle: string) => void }): React.JSX.Element {
  const [data, setData] = useState<BotTeamList | null>(null);
  const [error, setError] = useState<string | null>(null);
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

  return (
    <div className="bots-page" aria-label="Bot">
      <header className="bots-page-head">
        <div className="bots-page-heading">
          <h1 className="bots-title">Bot</h1>
          <p className="bots-lede">
            把固定角色交给 Bot：它有自己的模型、记忆命名空间和权限范围。在对话输入框里以
            <code>@句柄</code> 开头，就能把这条任务直接指派给它。
          </p>
        </div>
        <button type="button" className="iconbtn" aria-label="刷新" title="刷新" onClick={load}>
          <RefreshCw size={15} aria-hidden="true" />
        </button>
      </header>

      {error !== null && (
        <div className="bots-error" role="alert">
          <span>Bot 注册表读取失败：{error}</span>
          <button type="button" className="mini-btn" onClick={load}>重试</button>
        </div>
      )}

      {loading && (
        <div className="bots-skeleton" aria-busy="true" aria-label="正在读取 Bot 列表">
          <div className="bots-skeleton-card" />
          <div className="bots-skeleton-card" />
        </div>
      )}

      {empty && (
        <div className="bots-empty">
          <span className="bots-empty-mark" aria-hidden="true"><BotIcon size={22} /></span>
          <h2>还没有 Bot</h2>
          <p>
            在 <code>~/.config/cairn/bots.json</code> 里登记（或从分享包导入）后，这里会出现它的卡片：
            角色、模型、权限范围与暂停开关都在同一页。
          </p>
        </div>
      )}

      {data !== null && data.bots.length > 0 && (
        <section className="bots-section" aria-label="Bots">
          <div className="bots-section-head">
            <h2>Bots</h2>
            <span className="bots-count">{data.bots.length}</span>
          </div>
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
        <section className="bots-section" aria-label="Teams">
          <div className="bots-section-head">
            <h2>Teams</h2>
            <span className="bots-count">{data.teams.length}</span>
          </div>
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
                />
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
